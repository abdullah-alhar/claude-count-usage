## Claude Count Usage
is a minimal, open-source **Claude usage tracker** — a patch for the Claude Desktop app that surfaces the two stats people actually want to see: how much of your session and weekly usage you've used, and what the current reply cost. No promos, no donate buttons, no bloat.

Created by [Abdullah Alhar](https://github.com/abdullah-alhar).

![Claude Count Usage demo](assets/demo.gif)

---

## Contents

- [What it does](#what-it-does)
- [Installation](#installation)
- [Updating](#updating)
- [Problems and fixes](#problems-and-fixes)
- [Features](#features)
- [How it works](#how-it-works)
- [Privacy](#privacy)
- [For developers](#for-developers)
- [License](#license)

---

## What it does

**Usage counter** — Session and weekly bars show usage and time until reset. Point at a bar, the Peak badge or a button to see what it means, including your plan, what is left and reset times. Open the gear to place the counter in the sidebar, header, or message box, and use the refresh button for a new reading.

**Top-bar token stats** — appended below the existing chat heading (the heading itself isn't touched):

```
Length*: 33,868 tokens  |  Cost: 210 credits  |  Cached for: 60m
```

---

## Installation

You need [Claude Desktop](https://claude.ai/download) first. The installer changes the Claude Desktop app on your computer, which removes Anthropic's signature from it. Cowork does not work in the changed app.

### Claude Desktop (Mac)

Works on Intel and Apple Silicon. You do not need Node.js or Terminal.

1. Download [**Claude-Count-Usage-Mac.zip**](https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/Claude-Count-Usage-Mac.zip) and open it.
2. Open **Install.app**. The first time, macOS says it cannot verify the app. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
4. Click **Install**. Claude closes and opens again with your usage in the sidebar.

macOS shows that warning because the app is not registered with Apple, which needs a paid developer account.

<details>
<summary>Install with Terminal instead (needs Node.js)</summary>

```bash
/bin/bash -c 'f=$(mktemp "${TMPDIR:-/tmp}/ccu-install.XXXXXX") || exit; cleanup() { rm -f -- "$f"; }; trap cleanup EXIT; curl -fsSL https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/install.command -o "$f" && /bin/bash "$f"'
```

If you download **install.command** by clicking it, macOS says you "do not have appropriate access privileges", because browsers remove the permission to run it. Use the command above.

</details>

Run **uninstall.command** to remove the tracker on macOS. The uninstaller lists the patched app and ClaudeCountUsage folder and asks you to type `yes`. It then downloads and verifies the official Claude Desktop build and puts it in place of the patched app. Chats, settings, and login data are preserved. It needs an internet connection; if the download fails, nothing changes.

### Claude Desktop (Windows, beta)

There is also a new installer that does not need Node.js: [**Claude-Count-Usage-Windows.zip**](https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/Claude-Count-Usage-Windows.zip). Extract it and open **Install.exe**. It has not been tested on a real Windows PC yet.

To use the older installer, install [Node.js](https://nodejs.org) if needed, then paste this into PowerShell:

```powershell
& { $f = Join-Path $env:TEMP ('ccu-install-' + [guid]::NewGuid() + '.bat'); try { Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -Uri 'https://github.com/abdullah-alhar/claude-count-usage/releases/latest/download/install.bat' -OutFile $f; & $f } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue } }
```

The installer fetches the extension from GitHub and restarts Claude Desktop after installation.

For an existing Claude Desktop installation, extract the release ZIP and open its graphical **Install.exe**.

Run **uninstall.bat** on Windows. It shows the folders to remove, requires `yes`, and preserves Claude user data. It installs the verified official Claude Desktop before removing the patched copy. It needs an internet connection; if the download fails, nothing changes.


### Updating

The Claude Desktop tracker updates itself. It checks GitHub every 12 hours, downloads a new version in the background, verifies its SHA-256 and Ed25519 signature, and installs it when you quit Claude. A notification tells you when one is ready. To turn this off, open **Settings → More options → Install updates automatically**.

To update sooner, open **Settings → More options → Check now**. **Update now** shows download and installation progress in Claude, asks you to confirm the version, verifies the package’s SHA-256 and Ed25519 signature, and restarts Claude. If the update fails, settings shows the reason and offers a retry. **Download installer manually** opens the separate installer download.

The tracker lives in your own user folder (`~/Library/Application Support/ClaudeCountUsage` on macOS, `%APPDATA%\ClaudeCountUsage` on Windows), so updates never touch the signed Claude.app bundle and never ask for an admin password.

Versions before 1.7.0 cannot update themselves. Download the installer ZIP from the [latest release](https://github.com/abdullah-alhar/claude-count-usage/releases/latest) and open **Install.app** on macOS or **Install.exe** on Windows. If 1.7.0 or 1.7.1 shows only a download link, do the same.

**When Claude Desktop itself updates**, the update replaces the patched app with the official one, so the usage bars disappear after the restart that installs it. Run the installer again to bring them back. The tracker shows a notification when a Claude update has been downloaded.

### Problems and fixes

**Claude closing by itself in the middle of a task (Mac, v1.4)?** Older installers removed Claude's updater helper (ShipIt). From v1.4 on, Claude got far enough into installing its own update to need that helper, and crashed instead. Since v1.5 the helper is left in place. If yours was already removed, the installer reinstalls the latest official Claude Desktop once to restore it; your chats and settings are kept.

**Black screen for 30+ seconds when opening Claude (Mac)?** macOS is asking whether Claude may use **"Claude Safe Storage"** in your keychain, and the prompt is often hidden behind Claude's window. Find the prompt, enter your Mac password and click **Always Allow**. Since v1.4 this is needed once; earlier versions asked again after every install.

**Slow start or black screen on Windows?** Since v1.4 every launch writes a timing log to `%LOCALAPPDATA%\Claude\logs\ccu-startup.log` (if it isn't there, check `%APPDATA%\Claude\logs`). Please attach that file and `main.log` from the same folder when you report it. The log shows where the time went: before the app started at all, before the window opened, or while claude.ai loaded. Note that patching changes `claude.exe`, so it is no longer signed by Anthropic, and antivirus software may scan it more thoroughly than the official build.

**Need a full check on Mac?** This prints a report and changes nothing. Run it from the repository folder.

```sh
node desktop-injector.js doctor
```

It covers the Claude version, patch, file hashes, signature and scheduled repair, with the name of the latest crash report and up to 50 log lines. Check the lines for private details before sharing.

---

## Features

- Session (5 hours) and weekly bars, with time left
- Hover cards with your plan, what is left, reset times and what each part means
- Peak hours badge, shown in your own time
- Yellow at 70% and red at 90%
- Sidebar, header or message box, in light and dark mode
- Token, cost and cache numbers above the chat
- Refresh every 2 minutes and after each reply
- Automatic updates that you can turn off

Limits are shown in percent only, because that is all Claude reports.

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

## For developers

- To install the version in a cloned or downloaded project folder on a Mac, double-click its `install.command`
- [Docs index](docs/README.md), [roadmap](docs/ROADMAP.md) and [how to release](docs/RELEASING.md)
- `npm test` runs the JavaScript tests and `npm run test:go` the Go tests
- After changing shipped files, run `go run ./cmd/genpayload . payload/files`
- Contributors and AI agents follow [AGENTS.md](AGENTS.md)

---

## License

MIT © 2026 [Abdullah Alhar](https://github.com/abdullah-alhar) — see [LICENSE](LICENSE.md) for details.

Go CLI releases include the project, [Go](https://go.dev/LICENSE), esbuild and x/sys licenses in `ccu-licenses.txt`. Keep these notices with redistributed binaries.

Found a bug or have an idea? [Open an issue](https://github.com/abdullah-alhar/claude-count-usage/issues) — contributions welcome.
