# Go CLI (`ccu`) and native installers

The native preview includes a graphical installer and a standalone `ccu` command. Neither needs an installed copy of Go, Node.js or npm. The widget and in-app updates still use JavaScript in Claude Desktop’s embedded runtime.

| Test machine | Archive |
|---|---|
| Mac with Apple Silicon | `ccu-native-darwin-arm64.zip` |
| Intel Mac | `ccu-native-darwin-amd64.zip` |
| Windows x64 | `ccu-native-windows-amd64.zip` |
| Windows ARM64 | `ccu-native-windows-arm64.zip` |

Compare the archive SHA-256 with `ccu-native-checksums.txt` from the same build. Extract the ZIP and keep `ccu-licenses.txt` with the binaries. The Mac app is ad-hoc signed. The Windows build has no publisher signature. A checksum verifies file consistency only.

On a disposable machine with an existing editable Claude Desktop installation, open `Install.app` or `Install.exe`. Confirming setup closes Claude, applies the patch and reopens it. Cancel exits before modifying Claude. The Windows preview cannot patch a protected WindowsApps installation directly.

The CLI supports `install`, `patch`, `unpatch`, `check`, `locate`, `doctor`, `delete`, `update`, `--heal`, `status`, `enable-heal` and `disable-heal`. Preview scheduled repair with `./ccu install --with-heal --print-only`. After installation, `./ccu enable-heal` copies the executable to the user’s heal-agent folder, checks it with `--heal --dry-run`, then registers it. Existing Node agents remain unchanged until re-registration. Re-enable repair after upgrading the CLI to refresh the scheduled copy. In-app updates leave the CLI and scheduled executable alone.

For releases built with the Go workflow, download `ccu-darwin-arm64` (Apple Silicon), `ccu-darwin-amd64` (Intel Mac), `ccu-windows-amd64.exe` or `ccu-windows-arm64.exe` from [Releases](https://github.com/abdullah-alhar/claude-count-usage/releases). Compare its SHA-256 with `ccu-checksums.txt`. On macOS, give the downloaded file execute permission with `chmod +x`. The CLI is a separate download. In-app updates replace the tracker and runtime only.

## Build it

Build tools still require Node.js for generating shared extension sources. The Go updater uses esbuild’s Go API to parse the two runtime scripts before installation. It never runs their code during validation.

```sh
npm run build
go run ./cmd/genpayload . payload/files
go build -o ccu ./cmd/ccu
npm run test:go
# On macOS, create all four preview ZIPs and their checksums in dist/
bash scripts/build-native-installers.sh
```

Cross-compile targets: `GOOS=darwin GOARCH=arm64`, `GOOS=darwin GOARCH=amd64`, `GOOS=windows GOARCH=amd64`, `GOOS=windows GOARCH=arm64`.

| Platform | Build | Real-hardware testing |
|---|---|---|
| macOS arm64 / amd64 | Supported | Not yet confirmed on real installs. Do not run it on the Claude.app you use |
| Windows amd64 / arm64 | Builds and unit tests only | **Untested on real Windows hardware.** `ccu doctor`, `ccu status` and heal status print this warning. `ccu enable-heal` / `--enable-heal-only` refuse on Windows unless `--i-know-this-is-untested` is passed. |

On Windows, the Go launchers and Windows-specific paths (`rename` retry, UTF-16LE extension IDs, `schtasks` registration) have not been exercised on a real Windows machine. macOS and Windows heal operations keep the existing safety rules: heal never downloads, closes or opens Claude, or patches while Claude may be running; when in doubt it defers with exit code 75. For a newly patched macOS bundle, the interactive installer checks that Claude stays alive for 12 seconds without fatal startup errors. The installer stops the probe and attempts rollback on failure. Scheduled repair performs static checks and never runs this probe.

## Differences from the Node.js installer

- Scheduled repair does a static check only. The launch test runs only in the interactive Mac installer.
- Repair set up by the Node.js installer keeps using Node.js until you run `ccu enable-heal`.

## Tests

`npm run test:go` runs everything. `tests/go-parity` compares Go and Node.js output byte for byte on made-up archives, so it needs Node.js. It never touches a real Claude app.
