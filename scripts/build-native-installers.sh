#!/bin/bash
# Build opt-in installers on macOS. Leave the default migration ZIPs intact.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir -p dist
dist="$PWD/dist"
bash scripts/build-go-release.sh
export CGO_ENABLED=0
for os in darwin windows; do
  for arch in arm64 amd64; do
    export GOOS="$os" GOARCH="$arch"
    name="ccu-native-$os-$arch"
    dir="$work/$name"
    mkdir -p "$dir"
    cp "$dist/ccu-licenses.txt" "$dir/"
    if [[ "$os" == darwin ]]; then
      app="$dir/Install.app"
      mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
      cp icon.icns "$app/Contents/Resources/app.icns"
      cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Installer</string>
  <key>CFBundleIconFile</key><string>app.icns</string>
  <key>CFBundleIdentifier</key><string>com.abdullahalhar.claudecountusage.nativeinstaller</string>
  <key>CFBundleName</key><string>Claude Count Usage Installer</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
      go build -trimpath -tags ccu_gui -o "$app/Contents/MacOS/Installer" ./cmd/ccu
      codesign --force --sign - "$app"
      codesign --verify --strict "$app"
      cp "$dist/ccu-$os-$arch" "$dir/ccu"
    else
      go build -trimpath -tags ccu_gui -ldflags '-H windowsgui' -o "$dir/Install.exe" ./cmd/ccu
      cp "$dist/ccu-$os-$arch.exe" "$dir/ccu.exe"
    fi
    (cd "$dir" && zip -qr "$work/$name.zip" .)
    unzip -tq "$work/$name.zip"
    mv "$work/$name.zip" "$dist/"
  done
done
(cd "$dist" && shasum -a 256 ccu-native-{darwin,windows}-{arm64,amd64}.zip > ccu-native-checksums.txt)
