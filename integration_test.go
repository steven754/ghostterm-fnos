package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

func testGateway(t *testing.T) *gateway {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	g, e := newGateway(ctx, t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { cancel(); g.db.Close() })
	return g
}
func localRequest(g *gateway, uid, sub string, b []byte, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "https://nas.example"+prefix+sub, bytes.NewReader(b))
	r.Header.Set("Origin", "https://nas.example")
	r.Header.Set("X-Trim-Userid", uid)
	r.Header.Set("X-Trim-Isadmin", "true")
	r.Header.Set("X-GhostTerm", "1")
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	return w
}
func TestAuthorization(t *testing.T) {
	g := testGateway(t)
	for _, headers := range []map[string]string{{"Origin": "https://bad.example"}, {"Origin": "http://nas.example"}, {"X-Trim-Userid": "invalid"}, {"X-Trim-Isadmin": "false"}, {"X-GhostTerm": ""}, {"Sec-Fetch-Site": "cross-site"}, {"Origin": ""}} {
		if code := localRequest(g, "1000", "/api/ticket", nil, headers).Code; code != 403 {
			t.Fatalf("not denied: %d", code)
		}
	}
	r := httptest.NewRequest("GET", prefix, nil)
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Error("untrusted GET")
	}
	r.Header.Add("X-Trim-Userid", "1000")
	r.Header.Add("X-Trim-Isadmin", "true")
	r.Header.Add("X-Trim-Isadmin", "true")
	w = httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Error("duplicate header")
	}
	key, _ := g.issue("42", "https://a")
	if g.claim("43", "https://a", key) || g.claim("42", "https://b", key) || !g.claim("42", "https://a", key) || g.claim("42", "https://a", key) {
		t.Error("ticket binding or replay")
	}
	key, _ = g.issue("42", "https://a")
	g.tickets[key] = ticket{"42", "https://a", time.Now().Add(-time.Second)}
	if g.claim("42", "https://a", key) {
		t.Error("expired ticket")
	}
	for range 16 {
		if _, ok := g.issue("100", "https://nas"); !ok {
			t.Fatal("limit early")
		}
	}
	if _, ok := g.issue("100", "https://nas"); ok {
		t.Fatal("missing rate limit")
	}
}
func TestProfile(t *testing.T) {
	g := testGateway(t)
	h := Host{ID: "abc", Name: "example-host", Host: "127.0.0.1", User: "admin", Port: 22, Auth: "password"}
	p := saved{0, Profile{[]Host{h}, []Snippet{{"files", "ls -al"}}, "night", 14}}
	b, _ := json.Marshal(p)
	for _, want := range []int{200, 409} {
		if code := localRequest(g, "42", "/api/save", b, nil).Code; code != want {
			t.Fatalf("save: %d", code)
		}
	}
	for _, uid := range []string{"42", "43"} {
		r := localRequest(g, uid, "/api/profile", nil, nil)
		if strings.Contains(r.Body.String(), "example-host") != (uid == "42") {
			t.Fatal("profile isolation")
		}
	}
	if localRequest(g, "42", "/api/save", []byte(`{"password":"dummy"}`), nil).Code != 400 {
		t.Fatal("unknown field accepted")
	}
	for _, bad := range []string{"169.254.169.254", "fe80::1", "100.100.100.200", "bad host", "http://test", "x:22", "127.0.0.1/", "0.0.0.0", ""} {
		if validHost(bad) {
			t.Errorf("invalid target allowed %q", bad)
		}
	}
	h.Tmux = "bad; name"
	if h.valid() {
		t.Fatal("tmux name not restricted")
	}
}
func makeKey(t *testing.T) (ssh.Signer, ed25519.PrivateKey) {
	_, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	signer, e := ssh.NewSignerFromKey(priv)
	if e != nil {
		t.Fatal(e)
	}
	return signer, priv
}

// A loopback peer for tests only. Requests cannot run processes or reach real hosts.
type fixture struct {
	g       *gateway
	web     *httptest.Server
	key     string
	resized chan struct{}
	command chan string
}

// echoFixture provides deterministic responses only, without evaluating input
// or invoking the local shell. The UI test can check Enter vs paste behavior.
func echoFixture(c ssh.Channel, user string) {
	defer c.Close()
	host := "lab"
	if user == "demo-nas" {
		host = "nas"
	}
	prompt := "\x1b[32m" + user + "@" + host + "\x1b[0m:\x1b[34m~\x1b[0m $ "
	io.WriteString(c, "\x1b[1;36mGhostTerm\x1b[0m   ·   SSH test workspace\r\n\r\n"+prompt)
	var line []byte
	buf := make([]byte, 4096)
	for {
		n, err := c.Read(buf)
		if err != nil {
			return
		}
		var out bytes.Buffer
		for _, b := range buf[:n] {
			if b != '\r' {
				out.WriteByte(b)
				if len(line) < 256 {
					line = append(line, b)
				}
				continue
			}
			out.WriteString("\r\n")
			switch string(line) {
			case "echo hello":
				out.WriteString("hello\r\n")
			case "df -h":
				out.WriteString("\x1b[36mFilesystem  Size  Used  Avail  Use%  Mount\x1b[0m\r\n/dev/vda1    80G   18G    62G   23%  /\r\n/dev/vdb1   512G   96G   416G   19%  /data\r\n")
			case "ls -lh":
				out.WriteString("total 12K\r\ndrwxr-xr-x  4 demo  staff   128  \x1b[34mprojects/\x1b[0m\r\ndrwxr-xr-x  6 demo  staff   192  \x1b[34mshared/\x1b[0m\r\n-rw-r--r--  1 demo  staff     9  readme.txt\r\n")
			case "pwd":
				out.WriteString("/home/" + user + "\r\n")
			}
			line = line[:0]
			out.WriteString(prompt)
		}
		if _, err := c.Write(out.Bytes()); err != nil {
			return
		}
	}
}

func fakePeer(t *testing.T) *fixture {
	t.Helper()
	g := testGateway(t)
	host, _ := makeKey(t)
	user, priv := makeKey(t)
	enc, e := ssh.MarshalPrivateKeyWithPassphrase(priv, "test", []byte("fixture-only"))
	if e != nil {
		t.Fatal(e)
	}
	f := &fixture{g: g, key: string(pem.EncodeToMemory(enc)), resized: make(chan struct{}, 2), command: make(chan string, 2)}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
			if string(p) == "demo-only" {
				return nil, nil
			}
			return nil, errors.New("refused")
		},
		PublicKeyCallback: func(_ ssh.ConnMetadata, p ssh.PublicKey) (*ssh.Permissions, error) {
			if bytes.Equal(user.PublicKey().Marshal(), p.Marshal()) {
				return nil, nil
			}
			return nil, errors.New("refused")
		},
	}
	cfg.AddHostKey(host)
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { l.Close() })
	g.connect = func(ctx context.Context, _ Host) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp4", l.Addr().String())
	}
	vfs := sftp.InMemHandler()
	go func() {
		for {
			raw, e := l.Accept()
			if e != nil {
				return
			}
			go func() {
				defer raw.Close()
				srv, chans, reqs, e := ssh.NewServerConn(raw, cfg)
				if e != nil {
					return
				}
				defer srv.Close()
				go ssh.DiscardRequests(reqs)
				for ch := range chans {
					if ch.ChannelType() != "session" {
						ch.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					c, req, e := ch.Accept()
					if e != nil {
						continue
					}
					go func() {
						for item := range req {
							switch item.Type {
							case "pty-req":
								item.Reply(true, nil)
							case "window-change":
								select {
								case f.resized <- struct{}{}:
								default:
								}
							case "shell", "exec":
								if item.Type == "exec" {
									var request struct{ Command string }
									if ssh.Unmarshal(item.Payload, &request) != nil {
										item.Reply(false, nil)
										continue
									}
									f.command <- request.Command
								}
								item.Reply(true, nil)
								go echoFixture(c, srv.User())
							case "subsystem":
								item.Reply(true, nil)
								s := sftp.NewRequestServer(c, vfs)
								s.Serve()
								s.Close()
								return
							default:
								item.Reply(false, nil)
							}
						}
					}()
				}
			}()
		}
	}()
	f.web = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("X-Trim-Userid", "42")
		r.Header.Set("X-Trim-Isadmin", "true")
		g.ServeHTTP(w, r)
	}))
	t.Cleanup(f.web.Close)
	return f
}
func (f *fixture) open(t *testing.T, auth string) wire {
	t.Helper()
	return f.openHost(t, Host{Host: "127.0.0.1", Port: 22, User: "demo", Auth: auth})
}

func (f *fixture) openHost(t *testing.T, h Host) wire {
	ctx, stop := context.WithTimeout(context.Background(), 12*time.Second)
	t.Cleanup(stop)
	c, _, e := websocket.Dial(ctx, "ws"+strings.TrimPrefix(f.web.URL, "http")+prefix+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {f.web.URL}}})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { c.CloseNow() })
	w := wire{ctx, c}
	key, _ := f.g.issue("42", f.web.URL)
	if e = w.send(message{Type: "connect", Ticket: key, Host: h, Cols: 90, Rows: 32}); e != nil {
		t.Fatal(e)
	}
	return w
}
func next(t *testing.T, w wire, want string) map[string]string {
	t.Helper()
	for {
		typ, b, e := w.c.Read(w.ctx)
		if e != nil {
			t.Fatal(e)
		}
		if typ == websocket.MessageBinary {
			continue
		}
		var v map[string]string
		if json.Unmarshal(b, &v) != nil || v["type"] != want {
			t.Fatalf("expected %s, received %s", want, b)
		}
		return v
	}
}
func TestRealSSH(t *testing.T) {
	f := fakePeer(t)
	w := f.open(t, "password")
	fp := next(t, w, "verify")["fingerprint"]
	if !strings.HasPrefix(fp, "SHA256:") {
		t.Fatal("no fingerprint")
	}
	w.send(message{Type: "trust", Fingerprint: fp})
	next(t, w, "authenticate")
	w.send(message{Type: "auth", Secret: "demo-only"})
	sid := next(t, w, "ready")["session"]
	w.send(message{Type: "resize", Cols: 110, Rows: 48})
	select {
	case <-f.resized:
	case <-time.After(time.Second):
		t.Fatal("missing resize")
	}
	const data = "中文 \x1b[A\t"
	w.Write([]byte(data))
	var out string
	for !strings.Contains(out, data) {
		_, b, e := w.c.Read(w.ctx)
		if e != nil {
			t.Fatal(e)
		}
		out += string(b)
	}
	transfer := func(uid, action, p, body string, code int) string {
		t.Helper()
		hdr := map[string]string{"X-GhostTerm-Session": sid, "X-GhostTerm-Path": p, "X-GhostTerm-Size": strconv.Itoa(len(body))}
		r := localRequest(f.g, uid, "/api/"+action, []byte(body), hdr)
		if r.Code != code {
			t.Fatalf("%s %d: %s", action, r.Code, r.Body.String())
		}
		return r.Body.String()
	}
	transfer("43", "ls", ".", "", 403)
	transfer("42", "ls", ".", "", 200)
	transfer("42", "upload", "/demo.txt", "hello", 200)
	transfer("42", "upload", "/empty.txt", "", 200)
	transfer("42", "download", "/empty.txt", "", 200)
	transfer("42", "upload", "/a/../hidden", "x", 400)
	transfer("42", "download", "/demo%00.txt", "", 400)
	transfer("42", "upload", "/nested%2F..%2Ffile", "x", 400)
	transfer("42", "upload", "/read%20me.txt", "中文", 200)
	if transfer("42", "download", "/read%20me.txt", "", 200) != "中文" {
		t.Fatal("UTF-8 mismatch")
	}
	transfer("42", "upload", "/demo.txt", "override", 409)
	if !strings.Contains(transfer("42", "ls", "/", "", 200), "demo.txt") || transfer("42", "download", "/demo.txt", "", 200) != "hello" {
		t.Fatal("SFTP mismatch")
	}
	w.c.CloseNow()
	w = f.open(t, "key")
	next(t, w, "authenticate")
	w.send(message{Type: "auth", Secret: f.key, Phrase: "fixture-only"})
	next(t, w, "ready")
	w.c.CloseNow()
	w = f.open(t, "password")
	next(t, w, "authenticate")
	w.send(message{Type: "auth", Secret: "invalid-test-value"})
	next(t, w, "error")
	w.c.CloseNow()
	got := localRequest(f.g, "42", "/api/profile", nil, nil).Body.String()
	if !strings.Contains(got, fp) || strings.Contains(got, "demo-only") || strings.Contains(got, "PRIVATE KEY") {
		t.Fatal("sensitive profile data or missing pin")
	}
	f.g.db.Exec("UPDATE pins SET fingerprint='replaced' WHERE uid='42'")
	w = f.open(t, "password")
	if !strings.Contains(next(t, w, "error")["message"], "已变化") {
		t.Fatal("changed host was not denied")
	}
	w.c.CloseNow()
}
func TestDeclinedKey(t *testing.T) {
	f := fakePeer(t)
	w := f.open(t, "password")
	next(t, w, "verify")
	w.send(message{Type: "trust", Fingerprint: "different"})
	next(t, w, "error")
	var n int
	f.g.db.QueryRow("SELECT count(*) FROM pins").Scan(&n)
	if n != 0 {
		t.Fatal("saved unconfirmed key")
	}
}
func TestSessionLimits(t *testing.T) {
	g := testGateway(t)
	for i := range 8 {
		k, ok := g.issue("1", "https://nas.example")
		if !ok || !g.claim("1", "https://nas.example", k) {
			t.Fatalf("denied connection %d", i+1)
		}
	}
	if _, ok := g.issue("1", "https://nas.example"); ok {
		t.Fatal("exceeded session quota")
	}
	if _, ok := g.issue("2", "https://nas.example"); !ok {
		t.Fatal("quota shared between users")
	}
}

func TestTmux(t *testing.T) {
	f := fakePeer(t)
	h := Host{Host: "lab.example.org", User: "demo", Port: 2222, Auth: "password", Tmux: "build_01"}
	w := f.openHost(t, h)
	verify := next(t, w, "verify")
	if verify["address"] != "lab.example.org:2222" {
		t.Fatal("incorrect host binding")
	}
	w.send(message{Type: "trust", Fingerprint: verify["fingerprint"]})
	next(t, w, "authenticate")
	w.send(message{Type: "auth", Secret: "demo-only"})
	next(t, w, "ready")
	select {
	case command := <-f.command:
		if command != "tmux new-session -A -s build_01" {
			t.Fatal("unexpected tmux request")
		}
	case <-time.After(time.Second):
		t.Fatal("missing tmux request")
	}
	w.c.CloseNow()
	h.Tmux = "two words"
	w = f.openHost(t, h)
	next(t, w, "error")
	w.c.CloseNow()
}

func TestUIFixture(t *testing.T) {
	if os.Getenv("GHOSTTERM_UI_FIXTURE") != "yes" {
		t.Skip("manual browser integration test")
	}
	f := fakePeer(t)
	fmt.Printf("UI_FIXTURE=%s%s\n", f.web.URL, prefix)
	for range 600 {
		if _, err := os.Stat(os.Getenv("GHOSTTERM_UI_STOP")); err == nil {
			return
		}
		time.Sleep(time.Second)
	}
}
