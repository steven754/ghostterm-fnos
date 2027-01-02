package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

type Host struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Group    string `json:"group"`
	Favorite bool   `json:"favorite"`
	Auth     string `json:"auth"`
	Tmux     string `json:"tmux"`
	Note     string `json:"note"`
}
type Snippet struct {
	Name string `json:"name"`
	Text string `json:"text"`
}
type Profile struct {
	Hosts    []Host    `json:"hosts"`
	Snippets []Snippet `json:"snippets"`
	Theme    string    `json:"theme"`
	Font     int       `json:"font"`
}
type saved struct {
	Version int     `json:"version"`
	Profile Profile `json:"profile"`
}

var (
	label  = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
	simple = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_-]{0,47}$`)
)

func clean(s string, n int) bool {
	return len(s) <= n && !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
}
func validHost(host string) bool {
	if ip, e := netip.ParseAddr(host); e == nil {
		return ip.Zone() == "" && permitted(ip)
	}
	if len(host) > 253 {
		return false
	}
	for _, v := range strings.Split(host, ".") {
		if !label.MatchString(v) {
			return false
		}
	}
	return true
}
func permitted(a netip.Addr) bool {
	a = a.Unmap()
	return a.IsValid() && (a.IsGlobalUnicast() || a.IsLoopback()) &&
		!a.IsLinkLocalUnicast() && !a.IsMulticast() && !a.IsUnspecified() &&
		a.String() != "100.100.100.200"
}
func (h Host) address() string {
	return net.JoinHostPort(strings.ToLower(h.Host), strconv.Itoa(h.Port))
}
func (h Host) valid() bool {
	return validHost(h.Host) && h.Port > 0 && h.Port < 65536 &&
		h.User != "" && clean(h.User, 128) && !strings.ContainsAny(h.User, " \t") &&
		h.Auth == "password" && (h.Tmux == "" || simple.MatchString(h.Tmux)) &&
		clean(h.Name, 150) && clean(h.Group, 90) && clean(h.Note, 600)
}
func (p Profile) valid() bool {
	if p.Theme != "night" && p.Theme != "dawn" && p.Theme != "ocean" ||
		p.Font < 11 || p.Font > 24 || len(p.Hosts) > 200 || len(p.Snippets) > 100 ||
		p.Hosts == nil || p.Snippets == nil {
		return false
	}
	seen := map[string]bool{}
	for _, h := range p.Hosts {
		if !h.valid() || !simple.MatchString(h.ID) || seen[h.ID] || strings.TrimSpace(h.Name) == "" {
			return false
		}
		seen[h.ID] = true
	}
	for _, s := range p.Snippets {
		if strings.TrimSpace(s.Name) == "" || strings.TrimSpace(s.Text) == "" || !clean(s.Name, 120) || !clean(s.Text, 2048) {
			return false
		}
	}
	return true
}
func (g *gateway) profile(w http.ResponseWriter, r *http.Request, uid string) {
	prefs := saved{0, Profile{[]Host{}, []Snippet{}, "night", 14}}
	var data string
	e := g.db.QueryRowContext(r.Context(), "SELECT version,data FROM profiles WHERE uid=?", uid).Scan(&prefs.Version, &data)
	if e == nil {
		e = json.Unmarshal([]byte(data), &prefs.Profile)
		for i := range prefs.Profile.Hosts {
			prefs.Profile.Hosts[i].Auth = "password"
		}
	}
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		fail(w, 500, "无法读取设置")
		return
	}
	rows, e := g.db.QueryContext(r.Context(), "SELECT address,fingerprint FROM pins WHERE uid=?", uid)
	if e != nil {
		fail(w, 500, "无法读取主机指纹")
		return
	}
	defer rows.Close()
	pins := map[string]string{}
	for rows.Next() {
		var addr, fp string
		if rows.Scan(&addr, &fp) != nil {
			fail(w, 500, "无法读取主机指纹")
			return
		}
		pins[addr] = fp
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取主机指纹")
		return
	}
	respond(w, map[string]any{"profile": prefs.Profile, "version": prefs.Version, "pins": pins})
}
func (g *gateway) save(w http.ResponseWriter, r *http.Request, uid string) {
	var req saved
	if !decode(w, r, &req) {
		return
	}
	for i := range req.Profile.Hosts {
		req.Profile.Hosts[i].Auth = "password"
	}
	if !req.Profile.valid() || req.Version < 0 {
		fail(w, 400, "请检查名称、主机、端口和命令格式")
		return
	}
	b, _ := json.Marshal(req.Profile)
	var result sql.Result
	var e error
	if req.Version == 0 {
		result, e = g.db.Exec("INSERT OR IGNORE INTO profiles(uid,version,data) VALUES(?,1,?)", uid, string(b))
	} else {
		result, e = g.db.Exec("UPDATE profiles SET version=version+1,data=? WHERE uid=? AND version=?", string(b), uid, req.Version)
	}
	if e != nil {
		fail(w, 500, "设置保存失败")
		return
	}
	if n, _ := result.RowsAffected(); n != 1 {
		fail(w, 409, "其他窗口已更新设置，请刷新后重试")
		return
	}
	respond(w, map[string]int{"version": req.Version + 1})
}
func (g *gateway) forget(w http.ResponseWriter, r *http.Request, uid string) {
	var p struct {
		Address     string `json:"address"`
		Fingerprint string `json:"fingerprint"`
	}
	if !decode(w, r, &p) {
		return
	}
	res, e := g.db.Exec("DELETE FROM pins WHERE uid=? AND address=? AND fingerprint=?", uid, p.Address, p.Fingerprint)
	if e != nil {
		fail(w, 500, "移除失败")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		fail(w, 409, "主机指纹已更改，请刷新")
		return
	}
	respond(w, true)
}
