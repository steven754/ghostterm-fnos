#!/usr/bin/env bash
# Unsigned local builds by default; set FNPACK_KEY/FNPACK_CRT for signed release packages.
set -euo pipefail
cd "$(dirname "$0")/.."
pack=$(command -v "${FNPACK:-fnpack}") || { echo "Set FNPACK to the fnpack executable" >&2; exit 1; }
[[ $pack = /* ]] || pack="$PWD/$pack"
output="$PWD/dist"
version=$(sed -n 's/^version=//p' fnos/ghostterm/manifest)
[[ "$version" = "$(node -p 'require("./package.json").version')" ]] || { echo 'Version mismatch'; exit 1; }
for action in fnos/ghostterm/cmd/*; do bash -n "$action"; done
export COPYFILE_DISABLE=1
mkdir -p "$output"
npm run build
node scripts/icons.mjs
stage=$(mktemp -d "$output/stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
for arch in amd64 arm64; do
    if [[ $arch = amd64 ]]; then platform=x86; else platform=arm; fi
    work="$stage/$arch"
    pkg="$work/ghostterm"
    mkdir "$work"
    cp -R fnos/ghostterm "$pkg"
    sed "s/^platform=.*/platform=$platform/" fnos/ghostterm/manifest > "$pkg/manifest"
    GOOS=linux GOARCH="$arch" CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w" -o "$pkg/app/ghostterm" .
    if [[ -n "${FNPACK_KEY:-}" && -n "${FNPACK_CRT:-}" ]]; then
        (cd "$work" && "$pack" build --key "$FNPACK_KEY" --cert "$FNPACK_CRT" -d ghostterm)
        suffix="signed"
    else
        (cd "$work" && "$pack" build --nosign -d ghostterm)
        suffix="local"
    fi
    python3 scripts/check-package.py "$work/"*.fpk "$platform"
    if [[ "$suffix" = signed ]]; then
        name="ghostterm-$version-$platform-signed.fpk"
    else
        name="ghostterm-$version-$arch-local.fpk"
    fi
    mv "$work/"*.fpk "$output/$name"
done
if [[ -n "${FNPACK_KEY:-}" && -n "${FNPACK_CRT:-}" ]]; then
    (cd "$output" && shasum -a 256 "ghostterm-$version-x86-signed.fpk" "ghostterm-$version-arm-signed.fpk" > SHA256SUMS)
else
    (cd "$output" && shasum -a 256 "ghostterm-$version-amd64-local.fpk" "ghostterm-$version-arm64-local.fpk" > SHA256SUMS)
fi
