package main

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

const maxTransfer = 128 << 20

type entry struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Kind     string `json:"kind"`
	Modified int64  `json:"modified"`
}

func filename(n string) bool {
	return n != "" && n != "." && n != ".." && clean(n, 255) && !strings.ContainsAny(n, "/\\")
}
func (g *gateway) files(w http.ResponseWriter, r *http.Request, uid, action string) {
	g.mu.Lock()
	live := g.sessions[r.Header.Get("X-GhostTerm-Session")]
	g.mu.Unlock()
	if live == nil || live.uid != uid {
		fail(w, 403, "会话不可用")
		return
	}
	if !live.busy.CompareAndSwap(false, true) {
		fail(w, 409, "请等待当前传输结束")
		return
	}
	defer live.busy.Store(false)
	live.last.Store(time.Now().Unix())
	p, e := url.PathUnescape(r.Header.Get("X-GhostTerm-Path"))
	if e != nil || !clean(p, 4096) || (p != "." && (!path.IsAbs(p) || path.Clean(p) != p)) {
		fail(w, 400, "无效的远程路径")
		return
	}
	// A browser cancellation should not kill the interactive shell. Give
	// blocked SSH operations a separate hard timeout as a last resort.
	deadline := time.Now().Add(5 * time.Minute)
	control := http.NewResponseController(w)
	_ = control.SetReadDeadline(deadline)
	_ = control.SetWriteDeadline(deadline)
	defer control.SetReadDeadline(time.Time{})
	defer control.SetWriteDeadline(time.Time{})
	ctx, cancel := context.WithDeadline(r.Context(), deadline)
	defer cancel()
	watchdog := time.AfterFunc(time.Until(deadline), func() { live.client.Close() })
	defer watchdog.Stop()
	if ctx.Err() != nil {
		return
	}
	fs, e := sftp.NewClient(live.client)
	if e != nil {
		fail(w, 502, "服务器未启用 SFTP 子系统")
		return
	}
	defer fs.Close()
	switch action {
	case "/api/ls":
		dir, e := fs.RealPath(p)
		if e != nil || !path.IsAbs(dir) || !clean(dir, 4096) {
			fail(w, 400, "无法打开目录")
			return
		}
		list, e := fs.ReadDirContext(ctx, dir)
		if e != nil {
			fail(w, 403, "无法列出远程目录")
			return
		}
		entries := []entry{}
		truncated := false
		for _, x := range list {
			if !filename(x.Name()) {
				continue
			}
			if len(entries) >= 3000 {
				truncated = true
				break
			}
			kind := "other"
			if x.IsDir() {
				kind = "dir"
			} else if x.Mode().IsRegular() {
				kind = "file"
			}
			entries = append(entries, entry{x.Name(), x.Size(), kind, x.ModTime().Unix()})
		}
		respond(w, map[string]any{"path": dir, "files": entries, "truncated": truncated})
	case "/api/download":
		if !filename(path.Base(p)) {
			fail(w, 400, "无效的文件名")
			return
		}
		info, e := fs.Lstat(p)
		if e != nil || !info.Mode().IsRegular() {
			fail(w, 400, "只允许下载普通文件")
			return
		}
		if info.Size() > maxTransfer || info.Size() < 0 {
			fail(w, 413, "单个文件最大 128 MiB")
			return
		}
		f, e := fs.Open(p)
		if e != nil {
			fail(w, 403, "无法读取文件")
			return
		}
		defer f.Close()
		w.Header().Set("Content-Disposition", "attachment; filename=download")
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
		if _, e = io.CopyN(w, f, info.Size()); e != nil {
			panic(http.ErrAbortHandler)
		}
	case "/api/upload":
		if !filename(path.Base(p)) || p == "." {
			fail(w, 400, "文件名无效")
			return
		}
		size, e := strconv.ParseInt(r.Header.Get("X-GhostTerm-Size"), 10, 64)
		if e != nil || size < 0 || size > maxTransfer || r.ContentLength >= 0 && size != r.ContentLength {
			fail(w, 413, "大小不符或文件超过 128 MiB")
			return
		}
		// Exclusive creation also refuses existing symlinks. Never replace remote data.
		f, e := fs.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
		if e != nil {
			fail(w, 409, "文件已存在或目录不可写，未覆盖文件")
			return
		}
		written, err := io.CopyN(f, r.Body, size)
		// Check for an extra byte without ever writing it to the remote file.
		var extra [1]byte
		if err == nil {
			_, end := io.ReadFull(r.Body, extra[:])
			if end != io.EOF {
				err = io.ErrUnexpectedEOF
			}
		}
		if e = f.Close(); e != nil || err != nil || written != size {
			fail(w, 502, "传输中断，请检查远程文件是否完整")
			return
		}
		respond(w, true)
	}
}
