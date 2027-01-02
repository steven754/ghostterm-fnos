"""Read-only inspection of a local fnpack archive and the nested app tarball."""
import io
import json
from pathlib import Path
import struct
import sys
import tarfile

if not __debug__:
    raise RuntimeError("Archive assertions require Python without -O")

file, platform = sys.argv[1:]
base = Path("fnos/ghostterm")


def read(archive, member):
    assert archive.getmember(member).isfile(), member
    return archive.extractfile(member).read()


def check_entries(archive, allowed):
    paths = set()
    for entry in archive:
        if entry.isdir():
            continue
        assert entry.isfile() and entry.name in allowed, entry.name
        assert entry.name not in paths, entry.name
        paths.add(entry.name)


with tarfile.open(file) as fpk:
    commands = {"cmd/main"} | {"cmd/" + stage + "_" + action
                               for stage in ("install", "config", "upgrade", "uninstall")
                               for action in ("init", "callback")}
    check_entries(fpk, commands | {"manifest", "ICON.PNG", "ICON_256.PNG", "app.tgz",
                                   "config/resource", "config/privilege", "wizard/uninstall",
                                   "META-INF/checksums.json", "META-INF/developer.crt",
                                   "META-INF/signature.json"})
    for item in commands:
        assert fpk.getmember(item).mode & 0o111, item
        assert read(fpk, item) == (base / item).read_bytes()
    manifest = dict(tuple(part.strip() for part in line.split("=", 1)) for line in read(fpk, "manifest").decode().splitlines() if "=" in line)
    assert manifest["platform"] == platform
    assert manifest["appname"] == "ghostterm"
    assert manifest["version"] == json.loads(Path("package.json").read_text())["version"]
    assert manifest["maintainer_url"] == "https://github.com/steven754/ghostterm-fnos"
    assert manifest["desktop_applaunchname"] == "ghostterm.main"
    assert manifest["checkport"] == "false" and "service_port" not in manifest
    assert json.loads(read(fpk, "config/privilege")) == {
        "defaults": {"run-as": "package"}, "username": "ghostterm", "groupname": "ghostterm"}
    assert json.loads(read(fpk, "config/resource")) == {}
    icons = {64: read(fpk, "ICON.PNG"), 256: read(fpk, "ICON_256.PNG")}
    payload = io.BytesIO(read(fpk, "app.tgz"))

with tarfile.open(fileobj=payload) as app:
    check_entries(app, {"ui/config", "ghostterm", "config/privilege", "config/resource",
                        "ui/images/ghostterm_64.png", "ui/images/ghostterm_256.png"})
    config = json.loads(read(app, "ui/config"))[".url"]["ghostterm.main"]
    assert config["url"] == config["gatewayPrefix"] == "/app/ghostterm"
    assert config["gatewaySocket"] == "app.sock" and config["allUsers"] is False
    assert config["control"]["accessPerm"] == "readonly"
    assert config["type"] == "iframe" and "port" not in config
    for size, png in icons.items():
        assert png[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II", png[16:24]) == (size, size)
        assert png == read(app, "ui/" + config["icon"].format(size))
    binary = read(app, "ghostterm")
    assert app.getmember("ghostterm").mode & 0o111
    assert binary[:6] == b"\x7fELF\x02\x01" and int.from_bytes(binary[18:20], "little") == {"arm": 183, "x86": 62}[platform]
    for name in ("index.html", "app.js", "app.css", "mono.woff2", "logo.svg", "licenses.txt"):
        assert Path("web/build", name).read_bytes() in binary, name
    for marker in (b"GHOSTTERM_UI_FIXTURE", b"fixture-only", b"demo-only", b"/Users/"):
        assert marker not in binary, marker

print("PASS", platform, "ELF, embedded UI, icons, licenses, lifecycle, privileges and gateway")
