package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/crypto/ssh"
)

type connection struct {
	uid    string
	client *ssh.Client
	busy   atomic.Bool
	last   atomic.Int64
}
type message struct {
	Type        string `json:"type"`
	Ticket      string `json:"ticket"`
	Host        Host   `json:"host"`
	Fingerprint string `json:"fingerprint"`
	Secret      string `json:"secret"`
	Phrase      string `json:"phrase"`
	Cols        int    `json:"cols"`
	Rows        int    `json:"rows"`
}
type wire struct {
	ctx context.Context
	c   *websocket.Conn
}

func (w wire) read(d time.Duration) (message, error) {
	ctx, done := context.WithTimeout(w.ctx, d)
	defer done()
	typ, b, e := w.c.Read(ctx)
	var m message
	if e != nil || typ != websocket.MessageText || json.Unmarshal(b, &m) != nil {
		return m, errors.New("invalid control frame")
	}
	return m, nil
}
func (w wire) send(v any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(w.ctx, 10*time.Second)
	defer cancel()
	return w.c.Write(ctx, websocket.MessageText, b)
}
func (w wire) fail(msg string) { _ = w.send(map[string]string{"type": "error", "message": msg}) }
func (w wire) Write(b []byte) (int, error) {
	count := 0
	for len(b) > 0 {
		n := min(len(b), 32768)
		ctx, cancel := context.WithTimeout(w.ctx, 20*time.Second)
		e := w.c.Write(ctx, websocket.MessageBinary, b[:n])
		cancel()
		if e != nil {
			return count, e
		}
		b = b[n:]
		count += n
	}
	return count, nil
}
func dims(m message) bool { return m.Cols >= 2 && m.Cols <= 1000 && m.Rows >= 1 && m.Rows <= 500 }
func dial(ctx context.Context, h Host) (net.Conn, error) {
	ctx, stop := context.WithTimeout(ctx, 10*time.Second)
	defer stop()
	ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", h.Host)
	if e != nil {
		return nil, e
	}
	for _, ip := range ips {
		if !permitted(ip) || ip.Zone() != "" {
			continue
		}
		addr := netip.AddrPortFrom(ip.Unmap(), uint16(h.Port))
		c, e := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp", addr.String())
		if e == nil {
			return c, nil
		}
	}
	return nil, errors.New("no permitted address reachable")
}
func (g *gateway) verifyHost(w wire, uid, addr string, key ssh.PublicKey) error {
	fp := ssh.FingerprintSHA256(key)
	var old string
	e := g.db.QueryRow("SELECT fingerprint FROM pins WHERE uid=? AND address=?", uid, addr).Scan(&old)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return errors.New("无法查询指纹，连接已阻止")
	}
	if e == nil && fp != old {
		return fmt.Errorf("主机指纹已变化，连接已阻止。当前为 %s。请向管理员核实后再到设置管理旧指纹。", fp)
	}
	if e == nil {
		return nil
	}
	if w.send(map[string]string{"type": "verify", "address": addr, "algorithm": key.Type(), "fingerprint": fp}) != nil {
		return errors.New("指纹确认中断")
	}
	m, e := w.read(90 * time.Second)
	if e != nil || m.Type != "trust" || m.Fingerprint != fp {
		return errors.New("未确认服务器指纹")
	}
	_, e = g.db.Exec("INSERT OR IGNORE INTO pins(uid,address,fingerprint) VALUES(?,?,?)", uid, addr, fp)
	if e != nil || g.db.QueryRow("SELECT fingerprint FROM pins WHERE uid=? AND address=?", uid, addr).Scan(&old) != nil || old != fp {
		return errors.New("无法保存或重新验证指纹")
	}
	return nil
}

// The SSH transport verifies the server key before it asks the UI for credentials.
func (g *gateway) login(w wire, uid string, h Host, raw net.Conn) (*ssh.Client, string) {
	var refusal string
	var verified, asked bool
	var pinned string
	credential := func() (message, error) {
		if !verified || asked {
			return message{}, errors.New("authorization refused")
		}
		asked = true
		if e := w.send(map[string]string{"type": "authenticate"}); e != nil {
			return message{}, e
		}
		m, e := w.read(2 * time.Minute)
		if e != nil || m.Type != "auth" || m.Secret == "" || len(m.Secret) > 64<<10 || len(m.Phrase) > 4096 {
			refusal = "登录已取消或认证超时"
			return message{}, errors.New("login aborted")
		}
		return m, nil
	}
	var auth ssh.AuthMethod
	if h.Auth == "key" {
		auth = ssh.PublicKeysCallback(func() ([]ssh.Signer, error) {
			m, e := credential()
			if e != nil {
				return nil, e
			}
			private := []byte(m.Secret)
			defer clear(private)
			var signer ssh.Signer
			if m.Phrase == "" {
				signer, e = ssh.ParsePrivateKey(private)
			} else {
				signer, e = ssh.ParsePrivateKeyWithPassphrase(private, []byte(m.Phrase))
			}
			if e != nil {
				refusal = "私钥格式或口令有误"
				return nil, e
			}
			return []ssh.Signer{signer}, nil
		})
	} else {
		auth = ssh.PasswordCallback(func() (string, error) { m, e := credential(); return m.Secret, e })
	}
	cfg := &ssh.ClientConfig{User: h.User, Auth: []ssh.AuthMethod{auth}, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		if verified {
			if pinned == ssh.FingerprintSHA256(key) {
				return nil
			}
			return errors.New("unexpected key exchange")
		}
		e := g.verifyHost(w, uid, h.address(), key)
		if e != nil {
			refusal = e.Error()
			return e
		}
		pinned = ssh.FingerprintSHA256(key)
		verified = true
		return raw.SetDeadline(time.Now().Add(135 * time.Second))
	}}
	_ = raw.SetDeadline(time.Now().Add(105 * time.Second))
	c, ch, req, e := ssh.NewClientConn(raw, h.address(), cfg)
	if e != nil {
		if refusal != "" {
			return nil, refusal
		}
		if verified {
			return nil, "SSH 认证失败，请核对用户名、凭据和服务器允许的登录方式"
		}
		return nil, "SSH 握手失败，请检查端口和服务器算法支持"
	}
	if !asked {
		c.Close()
		return nil, "服务器未要求 SSH 认证，已拒绝免密会话"
	}
	_ = raw.SetDeadline(time.Now().Add(15 * time.Second))
	return ssh.NewClient(c, ch, req), ""
}
func (g *gateway) terminal(res http.ResponseWriter, r *http.Request, uid string) {
	c, e := websocket.Accept(res, r, nil)
	if e != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(128 << 10)
	ctx, cancel := context.WithCancel(g.ctx)
	defer cancel()
	w := wire{ctx, c}
	m, e := w.read(8 * time.Second)
	if e != nil || m.Type != "connect" || !g.claim(uid, r.Header.Get("Origin"), m.Ticket) {
		w.fail("连接凭证已过期，请重新连接")
		return
	}
	sid := id()
	defer func() { g.mu.Lock(); delete(g.sessions, sid); g.limits[uid].active--; g.mu.Unlock() }()
	if !m.Host.valid() || !dims(m) {
		w.fail("主机、用户名、终端尺寸或 tmux 名称无效")
		return
	}
	raw, e := g.connect(ctx, m.Host)
	if e != nil {
		w.fail("无法连接，请确认 NAS 能访问目标地址且 SSH 服务已开启")
		return
	}
	defer raw.Close()
	onStop := context.AfterFunc(ctx, func() { raw.Close() })
	defer onStop()
	client, msg := g.login(w, uid, m.Host, raw)
	if client == nil {
		w.fail(msg)
		return
	}
	defer client.Close()
	sess, e := client.NewSession()
	if e != nil {
		w.fail("服务器拒绝新会话")
		return
	}
	defer sess.Close()
	in, e := sess.StdinPipe()
	if e != nil {
		w.fail("终端输入不可用")
		return
	}
	sess.Stdout = w
	sess.Stderr = w
	if sess.RequestPty("xterm-256color", m.Rows, m.Cols, ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 38400, ssh.TTY_OP_OSPEED: 38400}) != nil {
		w.fail("服务器未允许分配终端")
		return
	}
	if m.Host.Tmux != "" {
		// This parameter was constrained to alphanumeric, dash and underscore by Host.valid.
		e = sess.Start("tmux new-session -A -s " + m.Host.Tmux)
	} else {
		e = sess.Shell()
	}
	if e != nil {
		w.fail("无法启动 SSH 终端")
		return
	}
	_ = raw.SetDeadline(time.Time{})
	live := &connection{uid: uid, client: client}
	live.last.Store(time.Now().Unix())
	g.mu.Lock()
	g.sessions[sid] = live
	g.mu.Unlock()
	if w.send(map[string]string{"type": "ready", "session": sid}) != nil {
		return
	}
	go func() {
		err := sess.Wait()
		text := "远程会话已结束"
		if err != nil && m.Host.Tmux != "" {
			text = "tmux 会话已结束，请确认目标已安装 tmux"
		}
		_ = w.send(map[string]string{"type": "exit", "message": text})
		cancel()
	}()
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				if now.Unix()-live.last.Load() > 1800 && !live.busy.Load() {
					w.fail("空闲 30 分钟，连接已关闭")
					cancel()
					return
				}
				wait, stop := context.WithTimeout(ctx, 10*time.Second)
				e := c.Ping(wait)
				stop()
				if e != nil {
					cancel()
					return
				}
			}
		}
	}()
	for {
		typ, b, e := c.Read(ctx)
		if e != nil {
			return
		}
		switch typ {
		case websocket.MessageBinary:
			live.last.Store(time.Now().Unix())
			if _, e := in.Write(b); e != nil {
				return
			}
		case websocket.MessageText:
			var resize message
			if json.Unmarshal(b, &resize) != nil || resize.Type != "resize" || !dims(resize) {
				return
			}
			if sess.WindowChange(resize.Rows, resize.Cols) != nil {
				return
			}
		}
	}
}
