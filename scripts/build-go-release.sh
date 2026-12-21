#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

node scripts/build-dataclasses.js
go run ./cmd/genpayload . payload/files
mkdir -p dist
{
  cat LICENSE.md
  printf '\nGo runtime and standard library\n\n'
  cat "$(go env GOROOT)/LICENSE"
  printf '\nesbuild\n'
  cat "$(go list -f '{{.Module.Dir}}' github.com/evanw/esbuild/pkg/api)/LICENSE.md"
  printf '\ngolang.org/x/sys\n'
  cat "$(go list -f '{{.Module.Dir}}' golang.org/x/sys/unix)/LICENSE"
} > dist/ccu-licenses.txt
assets=()
for os in darwin windows; do
  for arch in arm64 amd64; do
    name="ccu-$os-$arch"
    if [[ "$os" == windows ]]; then name="$name.exe"; fi
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -buildvcs=false -o "dist/$name" ./cmd/ccu
    assets+=("$name")
  done
done
cd dist
shasum -a 256 "${assets[@]}" > ccu-checksums.txt
