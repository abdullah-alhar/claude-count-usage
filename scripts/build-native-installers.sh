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

pack() {
  (cd "$work/$1" && zip -qr "$work/$1.zip" .)
  unzip -tq "$work/$1.zip"
  mv "$work/$1.zip" "$dist/"
}

# One Mac app for Intel and Apple Silicon.
name=Claude-Count-Usage-Mac
app="$work/$name/Install.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$dist/ccu-licenses.txt" "$work/$name/"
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
for arch in arm64 amd64; do
  GOOS=darwin GOARCH="$arch" go build -trimpath -tags ccu_gui -o "$work/Installer-$arch" ./cmd/ccu
done
lipo -create "$work/Installer-arm64" "$work/Installer-amd64" -output "$app/Contents/MacOS/Installer"
codesign --force --sign - "$app"
codesign --verify --strict --all-architectures "$app"
pack "$name"

for arch in amd64 arm64; do
  name=Claude-Count-Usage-Windows
  if [[ "$arch" == arm64 ]]; then name="$name-ARM"; fi
  mkdir -p "$work/$name"
  cp "$dist/ccu-licenses.txt" "$work/$name/"
  GOOS=windows GOARCH="$arch" go build -trimpath -tags ccu_gui -ldflags '-H windowsgui' -o "$work/$name/Install.exe" ./cmd/ccu
  pack "$name"
done
(cd "$dist" && shasum -a 256 Claude-Count-Usage-{Mac,Windows,Windows-ARM}.zip > ccu-native-checksums.txt)
