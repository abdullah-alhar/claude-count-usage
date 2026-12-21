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

**Usage counter** — Session and weekly bars show usage and time until reset. Open the gear to place the counter in the sidebar, header, or chatbox. Use the chevron for local reset times and the refresh button for a new reading.

**Top-bar token stats** — appended below the existing chat heading (the heading itself isn't touched):

```
Length*: 33,868 tokens  |  Cost: 210 credits  |  Cached for: 60m
```

---

## Installation

### Claude Desktop (Mac)

Install [Node.js](https://nodejs.org) if needed, then paste this into Terminal:

```bash
/bin/bash -c 'f=$(mktemp "${TMPDIR:-/tmp}/ccu-install.XXXXXX") || exit; cleanup() { rm -f -- "$f"; }; trap cleanup EXIT; curl -fsSL https://github.com/abdullah-alhar/claude-count-usage/releases/download/v2.0.1/install.command -o "$f" && /bin/bash "$f"'
```

The installer fetches the extension from GitHub and restarts Claude Desktop after installation.

For an existing Claude Desktop installation, the release ZIP also includes a graphical **Install.app**.

Run **uninstall.command** to remove the tracker on macOS. The uninstaller lists the patched app and ClaudeCountUsage folder and asks you to type `yes`. Chats, settings, and login data are preserved. A second prompt offers to install a verified official Claude Desktop build.

### Claude Desktop (Windows)

Install [Node.js](https://nodejs.org) if needed, then paste this into PowerShell:

```powershell
& { $f = Join-Path $env:TEMP ('ccu-install-' + [guid]::NewGuid() + '.bat'); try { Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -Uri 'https://github.com/abdullah-alhar/claude-count-usage/releases/download/v2.0.1/install.bat' -OutFile $f; & $f } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue } }
```

The installer fetches the extension from GitHub and restarts Claude Desktop after installation.

For an existing Claude Desktop installation, extract the release ZIP and open its graphical **Install.exe**.

Run **uninstall.bat** on Windows. It shows the folders to remove, requires `yes`, preserves Claude user data, and offers a verified official reinstall after removing the patched app.


### Updating

The tracker checks for releases every 12 hours. To check sooner, open **Settings → Check for updates**. **Update now** shows download and installation progress in Claude, asks you to confirm the version, verifies the package’s SHA-256 and Ed25519 signature, and restarts Claude. If the update fails, settings shows the reason and offers a retry. **Download installer manually** opens the separate installer download.

The tracker lives in your own user folder (`~/Library/Application Support/ClaudeCountUsage` on macOS, `%APPDATA%\ClaudeCountUsage` on Windows), so updates never touch the signed Claude.app bundle and never ask for an admin password.

The desktop manifests for 1.0.0, 1.2, 1.3, 1.4, 1.5 through 1.5.4, and 1.6.0 predate the in-app update bridge. For those versions, download the matching installer ZIP from the [latest release](https://github.com/abdullah-alhar/claude-count-usage/releases/latest), extract it, and open **Install.app** on macOS or **Install.exe** on Windows. The graphical installer requires Node.js and reopens Claude when setup finishes.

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

The installer, healer, doctor and updater are also available as one stdlib-only static Go binary at `./cmd/ccu`. It embeds the same extension, heal, updater and wrapper payload files as the Node installer and supports the same command names (`install`, `patch`, `unpatch`, `check`, `locate`, `doctor`, `delete`, `update`, `--heal`, `--heal-status`, `status`, `enable-heal`, `disable-heal`, `--enable-heal-only`, `--disable-heal`). Node.js remains required for the registered self-heal agent and installer scripts unless `CCU_NODE_PATH` points to a Node executable.

For releases built with the Go workflow, download `ccu-darwin-arm64` (Apple Silicon), `ccu-darwin-amd64` (Intel Mac), `ccu-windows-amd64.exe` or `ccu-windows-arm64.exe` from [Releases](https://github.com/abdullah-alhar/claude-count-usage/releases). Compare its SHA-256 with `ccu-checksums.txt`. On macOS, give the downloaded file execute permission with `chmod +x`. The CLI is a separate download. In-app updates replace the tracker and runtime only.

To build from source, regenerate the embedded payload first. These steps replace the generated files under `payload/files`.

```sh
npm run build
go run ./cmd/genpayload . payload/files
go build -o ccu ./cmd/ccu
npm run test:go
```

Cross-compile targets: `GOOS=darwin GOARCH=arm64`, `GOOS=darwin GOARCH=amd64`, `GOOS=windows GOARCH=amd64`, `GOOS=windows GOARCH=arm64`.

| Platform | Build | Real-hardware testing |
|---|---|---|
| macOS arm64 / amd64 | Supported | Installer/patch/heal safety gates still apply; do not run live against your real Claude.app during development |
| Windows amd64 / arm64 | Builds and unit tests only | **Untested on real Windows hardware.** `ccu doctor`, `ccu status` and heal status print this warning. `ccu enable-heal` / `--enable-heal-only` refuse on Windows unless `--i-know-this-is-untested` is passed. |

On Windows, the Go launchers and Windows-specific paths (`rename` retry, UTF-16LE extension IDs, `schtasks` registration) have not been exercised on a real Windows machine. macOS and Windows heal operations keep the existing safety rules: heal never downloads, closes or opens Claude, or patches while Claude may be running; when in doubt it defers with exit code 75. The Go `LaunchSelfTest` path intentionally skips launching Claude and returns a passing skipped result rather than launching the user's app; this differs from the Node self-test and needs a design decision before relying on it for live Windows/macOS installs.

## Building an update

`scripts/build-package.js` builds `ccu-extension.zip`, `scripts/build-migration-installers.sh` builds the two graphical installer ZIPs, and `scripts/make-manifest.js` writes `latest.json` for existing updaters. `bash scripts/build-go-release.sh` refreshes the payload and builds all four CLI downloads and their checksums.

Run `npm run set-version -- 2.0.2` (substitute the next stable version) and include all three version files in the change. When it reaches `main`, Release runs CI, checks published releases, and creates a missing `vX.Y.Z` tag at the tested commit for a newer version. A matching protected tag push or manual Release run on `main` can retry a failed build. Existing tags must point to the tested commit. Published versions and downgrades are skipped. A matching draft can be retried. The workflow signs the update, checks the uploaded asset digests and publishes it as latest for the existing update checker.

Protect `main` and allow it in the GitHub `release` environment. The workflow needs `CCU_RELEASE_PRIVATE_KEY`, contents write permission for publication and permission to create version tags under repository rules. If tag creation is restricted, an authorized maintainer can push the matching protected tag. Environment review requirements still apply.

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
- The only request outside claude.ai is the optional update check to GitHub's public releases API

See [PRIVACY.md](PRIVACY.md) for full details.

---

## License

MIT © 2026 [Abdullah Alhar](https://github.com/abdullah-alhar) — see [LICENSE](LICENSE.md) for details.

Found a bug or have an idea? [Open an issue](https://github.com/abdullah-alhar/claude-count-usage/issues) — contributions welcome.

## Building the installers yourself

Run [scripts/build-cli-launchers.sh](scripts/build-cli-launchers.sh) from a macOS checkout to build the CLI launchers. Use [scripts/build-migration-installers.sh](scripts/build-migration-installers.sh) for the migration installers. Download published binaries from GitHub Releases.
