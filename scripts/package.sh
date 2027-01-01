#!/usr/bin/env bash
# Local debug builds only. Signing is an independent, explicit release step.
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
    (cd "$work" && "$pack" build --nosign -d ghostterm)
    python3 scripts/check-package.py "$work/"*.fpk "$platform"
    name="ghostterm-$version-$arch-local.fpk"
    mv "$work/"*.fpk "$output/$name"
done
(cd "$output" && shasum -a 256 "ghostterm-$version-amd64-local.fpk" "ghostterm-$version-arm64-local.fpk" > SHA256SUMS)
