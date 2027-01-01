"""Collect licenses of packages linked into the Linux releases."""
import os
from pathlib import Path
import subprocess


def go(*args, arch="amd64"):
    env = dict(os.environ, GOOS="linux", GOARCH=arch, CGO_ENABLED="0")
    return subprocess.check_output(["go", *args], text=True, env=env).strip()


modules = set()
for arch in ("amd64", "arm64"):
    modules.update(go("list", "-deps", "-f",
                      "{{if .Module}}{{if not .Module.Main}}{{.Module.Path}} {{.Module.Version}}|{{.Module.Dir}}{{end}}{{end}}",
                      ".", arch=arch).splitlines())

parts = ["Go standard library", (Path(go("env", "GOROOT")) / "LICENSE").read_text()]
for module in sorted(modules):
    if not module:
        continue
    name, directory = module.split("|", 1)
    notices = [p for p in sorted(Path(directory).iterdir())
               if p.is_file() and p.name.upper().startswith(("LICENSE", "NOTICE", "COPYING"))]
    if not notices:
        raise ValueError(f"No license found for {name}")
    for notice in notices:
        parts.extend([f"{name} / {notice.name}", notice.read_text()])

Path("licenses/Go-dependencies.txt").write_text(
    "\n\n".join("\n".join(line.rstrip() for line in text.splitlines()).rstrip()
                for text in parts) + "\n"
)
