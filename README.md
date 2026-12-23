# Claude Count Usage

Unofficial project. Not made by, endorsed by, or connected to Anthropic. This tool modifies the Claude Desktop app. Use at your own risk.

**Claude Count Usage** is a minimal, open-source **Claude usage tracker** — a patch for the Claude Desktop app that surfaces the two stats people actually want to see: how much of your session and weekly usage you've used, and what the current reply cost. No promos, no donate buttons, no bloat.

Created by [Abdullah Alhar](https://github.com/abdullah-alhar).

![Claude Count Usage demo](assets/demo.gif)

---

## Contents

- [What it does](#what-it-does)
- [Installation](#installation)
- [Features](#features)
- [How it works](#how-it-works)
- [Privacy](#privacy)
- [Static Go CLI](#static-go-cli-ccu)
- [License](#license)

---

## What it does

**Usage counter** — Session and weekly bars show usage and time until reset. Point at a bar, the Peak badge or a button to see what it means, including estimated tokens and reset times. Open the gear to place the counter in the sidebar, header, or message box, and use the refresh button for a new reading.

**Top-bar token stats** — appended below the existing chat heading (the heading itself isn't touched):

```
Length*: 33,868 tokens  |  Cost: 210 credits  |  Cached for: 60m
```

---

## Installation

The standard installers below require Node.js. The [Go CLI](#static-go-cli-ccu) is an optional command-line alternative. The native preview can also schedule repair without Node.js.

### Claude Desktop (Mac)

Install [Node.js](https://nodejs.org) if needed, then paste this into Terminal:

```bash
/bin/bash -c 'f=$(mktemp "${TMPDIR:-/tmp}/ccu-install.XXXXXX") || exit; cleanup() { rm -f -- "$f"; }; trap cleanup EXIT; curl -fsSL https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/install.command -o "$f" && /bin/bash "$f"'
```

The installer fetches the extension from GitHub and restarts Claude Desktop after installation.

For an existing Claude Desktop installation, the release ZIP also includes a graphical **Install.app**.

Run **uninstall.command** to remove the tracker on macOS. The uninstaller lists the patched app and ClaudeCountUsage folder and asks you to type `yes`. It then downloads and verifies the official Claude Desktop build and puts it in place of the patched app. Chats, settings, and login data are preserved. It needs an internet connection; if the download fails, nothing changes.

### Claude Desktop (Windows)

Install [Node.js](https://nodejs.org) if needed, then paste this into PowerShell:

```powershell
& { $f = Join-Path $env:TEMP ('ccu-install-' + [guid]::NewGuid() + '.bat'); try { Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -Uri 'https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/install.bat' -OutFile $f; & $f } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue } }
```

The installer fetches the extension from GitHub and restarts Claude Desktop after installation.

For an existing Claude Desktop installation, extract the release ZIP and open its graphical **Install.exe**.

Run **uninstall.bat** on Windows. It shows the folders to remove, requires `yes`, and preserves Claude user data. It installs the verified official Claude Desktop before removing the patched copy. It needs an internet connection; if the download fails, nothing changes.


### Updating

The tracker checks for releases every 12 hours. To check sooner, open **Settings → Check for updates**. **Update now** shows download and installation progress in Claude, asks you to confirm the version, verifies the package’s SHA-256 and Ed25519 signature, and restarts Claude. If the update fails, settings shows the reason and offers a retry. **Download installer manually** opens the separate installer download.

The tracker lives in your own user folder (`~/Library/Application Support/ClaudeCountUsage` on macOS, `%APPDATA%\ClaudeCountUsage` on Windows), so updates never touch the signed Claude.app bundle and never ask for an admin password.

The desktop manifests for 1.0.0, 1.2, 1.3, 1.4, 1.5 through 1.5.4, and 1.6.0 predate the in-app update bridge. For those versions, download the matching installer ZIP from the [latest release](https://github.com/abdullah-alhar/claude-count-usage/releases/latest), extract it, and open **Install.app** on macOS or **Install.exe** on Windows. The standard graphical installer requires Node.js and reopens Claude when setup finishes.

Versions 1.7.0 and 1.7.1 have the bridge. Try **Check for updates now** in settings. If those builds show only a download link, the same graphical installer can upgrade the installed tracker to a version that reads the checksum directly from GitHub’s release API.

Version 1.8.0 checks Claude Desktop's official release before patching, installs or repairs an outdated Desktop first, and refreshes the fingerprint Electron uses to validate `app.asar`. Only the code that loads the modified archive is re-signed, so Claude's updater and its frameworks keep Anthropic's signatures and "Relaunch to update" completes normally.

**When Claude Desktop itself updates**, the update replaces the patched app with the official one, so the usage bars disappear after the restart that installs it. Run the installer again to bring them back. The tracker shows a notification when a Claude update has been downloaded.

**Claude closing by itself in the middle of a task (Mac, v1.4)?** Older installers removed Claude's updater helper (ShipIt). From v1.4 on, Claude got far enough into installing its own update to need that helper, and crashed instead. Since v1.5 the helper is left in place. If yours was already removed, the installer reinstalls the latest official Claude Desktop once to restore it; your chats and settings are kept.

**Black screen for 30+ seconds when opening Claude (Mac)?** macOS is asking whether Claude may use **"Claude Safe Storage"** in your keychain, and the prompt is often hidden behind Claude's window. Find the prompt, enter your Mac password and click **Always Allow**. Since v1.4 this is needed once; earlier versions asked again after every install.

**Slow start or black screen on Windows?** Since v1.4 every launch writes a timing log to `%LOCALAPPDATA%\Claude\logs\ccu-startup.log` (if it isn't there, check `%APPDATA%\Claude\logs`). Please attach that file and `main.log` from the same folder when you report it. The log shows where the time went: before the app started at all, before the window opened, or while claude.ai loaded. Note that patching changes `claude.exe`, so it is no longer signed by Anthropic, and antivirus software may scan it more thoroughly than the official build.

---

### Read-only diagnostics on macOS

From the repository folder, run the following command to print one report.

```sh
node desktop-injector.js doctor
```

Check the Claude version, patch marker, ASAR header hash against Info.plist, code signature, quarantine attributes and self-heal registration. The report includes the latest Claude crash filename and up to 50 lines of heal.log. It does not open crash reports, change Claude or register a job. An unavailable check means the command could not verify that item. Review log lines for private details before sharing.

## Static Go CLI (`ccu`)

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

### Building the preview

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
| macOS arm64 / amd64 | Supported | Installer/patch/heal safety gates still apply; do not run live against your real Claude.app during development |
| Windows amd64 / arm64 | Builds and unit tests only | **Untested on real Windows hardware.** `ccu doctor`, `ccu status` and heal status print this warning. `ccu enable-heal` / `--enable-heal-only` refuse on Windows unless `--i-know-this-is-untested` is passed. |

On Windows, the Go launchers and Windows-specific paths (`rename` retry, UTF-16LE extension IDs, `schtasks` registration) have not been exercised on a real Windows machine. macOS and Windows heal operations keep the existing safety rules: heal never downloads, closes or opens Claude, or patches while Claude may be running; when in doubt it defers with exit code 75. For a newly patched macOS bundle, the interactive installer checks that Claude stays alive for 12 seconds without fatal startup errors. The installer stops the probe and attempts rollback on failure. Scheduled repair performs static checks and never runs this probe.

## Building an update

`scripts/build-package.js` builds `ccu-extension.zip`, `scripts/build-migration-installers.sh` builds the two graphical installer ZIPs, and `scripts/make-manifest.js` writes `latest.json` for existing updaters. `bash scripts/build-go-release.sh` refreshes the payload and builds all four CLI downloads and their checksums.

1. Run `npm run set-version -- X.Y.Z` with the next stable version. Run `npm run build` and `go run ./cmd/genpayload . payload/files`. Commit the three version files and the regenerated payload together.
2. Check the pull request tests. Publishing runs on `main` or a matching protected version tag. Published versions and downgrades are skipped.
3. **This repository requires an admin to create version tags.** After merge, an admin should push the matching `vX.Y.Z` tag at the tested merge commit. The tag push triggers CI and publication. The built-in Actions token cannot create a missing tag under the current rules.
4. The release job needs the `release` environment, `CCU_RELEASE_PRIVATE_KEY` and contents write permission. It verifies the signed update and uploaded asset digests before publishing as latest. To resume a draft, rerun the matching tag workflow. A tag pointing to another commit stops publication.

CI uses synthetic macOS app bundles to test archive patching, integrity, ad-hoc signing, static heal verification and restoration. Before relying on live installs, validate installation, launch, update, LaunchAgent repair and uninstall on disposable Intel and Apple Silicon Macs with Claude Desktop.

## Features

| Feature | Status |
|---|---|
| Session (5h) usage bar | ✅ |
| Weekly usage bar | ✅ |
| Top-bar token / cost / cache stats | ✅ |
| Blue / orange / red severity colors (70% / 90%) | ✅ |
| Background refresh while idle (every 2 min) | ✅ |
| Update check against GitHub releases | ✅ |

---

## How it works

The tracker reads Claude's own API traffic locally — your usage data is never sent to an external server.

```
Claude API
    │
    ▼
injections/sse-watcher.js        Patches window.fetch (MAIN world),
                                  reads SSE events from the /completion endpoint
    │
    ▼
content-components/*.js          Injected into claude.ai, tokenizes replies
                                  locally with o200k (message text never leaves the page)
    │
    ▼
background.js                    Service worker — fetches /usage for session/weekly
                                  percentages, caches locally, pushes updates to open tabs
    │
    ▼
UI injected into the page        Sidebar bars + top-bar stats
```

On Claude Desktop, there's no plugin API to hook into, so the installer patches the app directly: it unpacks Electron's `app.asar`, injects the same tracker code, repacks it, fixes the macOS integrity hash, and re-signs the app so Gatekeeper doesn't block it.

---

## Privacy

None of your usage or conversation data leaves your device.

- Message text is never stored or transmitted — only a token count (an integer) is computed
- Tokenization happens locally using the o200k tokenizer
- No analytics, no telemetry
- The tracker checks GitHub for updates. Installers may also contact Anthropic to download Claude Desktop.

See [PRIVACY.md](PRIVACY.md) for full details.

---

## License

MIT © 2026 [Abdullah Alhar](https://github.com/abdullah-alhar) — see [LICENSE](LICENSE.md) for details.

Go CLI releases include the project, [Go](https://go.dev/LICENSE), esbuild and x/sys licenses in `ccu-licenses.txt`. Keep these notices with redistributed binaries.

Found a bug or have an idea? [Open an issue](https://github.com/abdullah-alhar/claude-count-usage/issues) — contributions welcome.

## Building the installers yourself

Run [scripts/build-cli-launchers.sh](scripts/build-cli-launchers.sh) from a macOS checkout to build the CLI launchers. Use [scripts/build-migration-installers.sh](scripts/build-migration-installers.sh) for the migration installers. Download published binaries from GitHub Releases.
