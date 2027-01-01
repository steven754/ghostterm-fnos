// GhostTerm serves only the fnOS Unix gateway. It never spawns a host shell.
package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	_ "modernc.org/sqlite"
)

const prefix = "/app/ghostterm"

//go:embed all:web/build
var assets embed.FS

type ticket struct {
	uid, origin string
	until       time.Time
}
type quota struct {
	window        time.Time
	count, active int
}
type gateway struct {
	connect  func(context.Context, Host) (net.Conn, error)
	db       *sql.DB
	ctx      context.Context
	mu       sync.Mutex
	tickets  map[string]ticket
	limits   map[string]*quota
	sessions map[string]*connection
}

func newGateway(ctx context.Context, dir string) (*gateway, error) {
	db, e := sql.Open("sqlite", filepath.Join(dir, "ghostterm.db"))
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	_, e = db.Exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS pins(uid TEXT NOT NULL, address TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(uid,address));`)
	if e != nil {
		db.Close()
		return nil, e
	}
	return &gateway{connect: dial, db: db, ctx: ctx, tickets: map[string]ticket{}, limits: map[string]*quota{}, sessions: map[string]*connection{}}, nil
}

func serve() error {
	if os.Geteuid() == 0 {
		return errors.New("use the dedicated fnOS package account")
	}
	base, dir := os.Getenv("TRIM_APPDEST"), os.Getenv("TRIM_PKGVAR")
	if !filepath.IsAbs(base) || !filepath.IsAbs(dir) {
		return errors.New("fnOS package environment missing")
	}
	if _, e := assets.ReadFile("web/build/index.html"); e != nil {
		return errors.New("missing frontend assets")
	}
	syscall.Umask(0077)
	socket := filepath.Join(base, "app.sock")
	if info, e := os.Lstat(socket); e == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return errors.New("unexpected socket path")
		}
		if c, e := net.DialTimeout("unix", socket, time.Second); e == nil {
			c.Close()
			return errors.New("already running")
		} else if !errors.Is(e, syscall.ECONNREFUSED) {
			return e
		}
		if e = os.Remove(socket); e != nil {
			return e
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	g, e := newGateway(ctx, dir)
	if e != nil {
		return e
	}
	defer g.db.Close()
	l, e := net.Listen("unix", socket)
	if e != nil {
		return e
	}
	defer l.Close()
	if e = os.Chmod(socket, 0660); e != nil {
		return e
	}
	server := http.Server{Handler: g, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 65 * time.Second, MaxHeaderBytes: 32 << 10}
	go func() { <-ctx.Done(); _ = server.Close() }()
	e = server.Serve(l)
	if errors.Is(e, http.ErrServerClosed) {
		return nil
	}
	return e
}
func main() {
	if e := serve(); e != nil {
		log.Fatal(e)
	}
}

func id() string { var b [24]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, n int, msg string) { http.Error(w, msg, n) }
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		fail(w, 400, "请求格式无效")
		return false
	}
	return true
}
func sameOrigin(r *http.Request) bool {
	if len(r.Header.Values("Origin")) != 1 {
		return false
	}
	u, e := url.Parse(r.Header.Get("Origin"))
	if e != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || !strings.EqualFold(u.Host, r.Host) {
		return false
	}
	// Only a local test fixture can use HTTP. Never transport an SSH secret over LAN HTTP.
	ip, _ := netip.ParseAddr(u.Hostname())
	return u.Scheme == "https" || u.Scheme == "http" && (ip.IsLoopback() || u.Hostname() == "localhost")
}
func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' data: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'")
	uid := r.Header.Get("X-Trim-Userid")
	_, e := strconv.ParseUint(uid, 10, 63)
	if e != nil || len(r.Header.Values("X-Trim-Userid")) != 1 || len(r.Header.Values("X-Trim-Isadmin")) != 1 || r.Header.Get("X-Trim-Isadmin") != "true" {
		fail(w, 403, "需要飞牛管理员权限")
		return
	}
	name, ok := strings.CutPrefix(r.URL.Path, prefix)
	if !ok || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		fail(w, 403, "请从飞牛桌面打开")
		return
	}
	switch name {
	case "", "/", "/index.html", "/app.css", "/app.js", "/logo.svg", "/mono.woff2", "/licenses.txt":
		if r.Method != "GET" && r.Method != "HEAD" {
			fail(w, 405, "仅允许读取")
			return
		}
		if name == "" || name == "/" {
			name = "/index.html"
		}
		b, err := assets.ReadFile("web/build" + name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h.Set("Content-Type", map[string]string{".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}[filepath.Ext(name)])
		h.Set("Content-Length", strconv.Itoa(len(b)))
		if r.Method == "GET" {
			w.Write(b)
		}
		return
	}
	// The desktop can add launch parameters to the iframe URL. Never
	// accept query strings (including credentials) on private endpoints.
	if r.URL.RawQuery != "" {
		fail(w, 400, "接口不接受查询参数")
		return
	}
	if name == "/ws" {
		if r.Method != "GET" || !sameOrigin(r) {
			fail(w, 403, "请使用同源 HTTPS")
			return
		}
		g.terminal(w, r, uid)
		return
	}
	if r.Method != "POST" || r.Header.Get("X-GhostTerm") != "1" || !sameOrigin(r) {
		fail(w, 403, "请通过飞牛 HTTPS 地址打开应用")
		return
	}
	switch name {
	case "/api/ticket":
		t, ok := g.issue(uid, r.Header.Get("Origin"))
		if !ok {
			fail(w, 429, "连接过于频繁，请稍后再试")
			return
		}
		respond(w, map[string]string{"ticket": t})
	case "/api/profile":
		g.profile(w, r, uid)
	case "/api/save":
		g.save(w, r, uid)
	case "/api/forget":
		g.forget(w, r, uid)
	case "/api/ls", "/api/upload", "/api/download":
		g.files(w, r, uid, name)
	default:
		http.NotFound(w, r)
	}
}
func (g *gateway) issue(uid, origin string) (string, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	for key, t := range g.tickets {
		if !now.Before(t.until) {
			delete(g.tickets, key)
		}
	}
	q := g.limits[uid]
	if q == nil {
		q = &quota{}
		g.limits[uid] = q
	}
	if now.Sub(q.window) > time.Minute {
		q.window = now
		q.count = 0
	}
	if q.count >= 16 || q.active >= 8 || len(g.tickets) > 256 {
		return "", false
	}
	q.count++
	k := id()
	g.tickets[k] = ticket{uid, origin, now.Add(30 * time.Second)}
	return k, true
}
func (g *gateway) claim(uid, origin, key string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	q := g.limits[uid]
	t, ok := g.tickets[key]
	if !ok || t.uid != uid || t.origin != origin || !time.Now().Before(t.until) || q == nil || q.active >= 8 {
		return false
	}
	delete(g.tickets, key)
	q.active++
	return true
}
