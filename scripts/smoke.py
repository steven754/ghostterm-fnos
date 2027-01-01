"""Exercise the real binary, using only a disposable local Unix socket."""
import http.client
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import tempfile
import time


class GatewayClient(http.client.HTTPConnection):
    def __init__(self, sock):
        super().__init__("nas.example", timeout=3)
        self.sock_path = str(sock)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(3)
        self.sock.connect(self.sock_path)


def smoke(exe, root):
    sock = root / "app.sock"
    data = root / "data"
    data.mkdir(mode=0o700)
    env = dict(os.environ, TRIM_APPDEST=str(root), TRIM_PKGVAR=str(data))
    proc = subprocess.Popen([exe], env=env)
    try:
        for _ in range(200):
            if sock.is_socket():
                break
            if proc.poll() is not None:
                raise RuntimeError("service stopped at startup")
            time.sleep(0.025)
        assert sock.is_socket()
        assert stat.S_IMODE(sock.stat().st_mode) == 0o660
        assert stat.S_IMODE((data / "ghostterm.db").stat().st_mode) & 0o077 == 0
        client = GatewayClient(sock)

        def request(method, path, headers, want):
            client.request(method, "/app/ghostterm" + path, headers=headers)
            response = client.getresponse()
            body = response.read()
            assert response.status == want, (path, response.status)
            assert response.headers["Cache-Control"] == "no-store"
            return body

        auth = {"X-Trim-Userid": "42", "X-Trim-Isadmin": "true"}
        request("GET", "", {}, 403)
        request("GET", "", {**auth, "X-Trim-Isadmin": "false"}, 403)
        for name in ("index.html", "app.css", "app.js", "mono.woff2", "logo.svg", "licenses.txt"):
            path = "?lang=zh-CN" if name == "index.html" else "/" + name
            assert request("GET", path, auth, 200) == Path("web/build", name).read_bytes()
        request("POST", "/api/profile", auth, 403)
        full = {**auth, "Origin": "https://nas.example", "X-GhostTerm": "1"}
        assert json.loads(request("POST", "/api/profile", full, 200))["profile"]["hosts"] == []
        request("POST", "/api/profile?test=1", full, 400)
        request("POST", "/api/profile", {**full, "Origin": "https://elsewhere.example"}, 403)
        request("POST", "/api/profile", {**full, "Origin": "http://nas.example"}, 403)
        client.close()
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise
    assert proc.returncode == 0 and not sock.exists()
    print("PASS Unix socket, service startup and shutdown, embedded UI, access control and permissions")


if __name__ == "__main__":
    if not __debug__ or os.geteuid() == 0:
        raise SystemExit("Use Python without -O as a non-root user")
    with tempfile.TemporaryDirectory(prefix="gt-", dir="/tmp") as directory:
        root = Path(directory)
        exe = root / "ghostterm"
        subprocess.run(["go", "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-o", exe, "."], check=True)
        smoke(exe, root)
