# Report: feat/self-heal-detect

## Branch
`feat/self-heal-detect` (branched from `main` at `559350d`, after merging `fix/length-stats-anchor`; initial `git status` was clean on `main`). Not pushed, not merged.

## Step 0: How patching and backups work today
- **macOS (`installMacDesktop` in `desktop-injector.js`):** Finds `/Applications/Claude.app` (or `~/Applications/Claude.app`), copies or downloads an official build into a temp staging dir, runs `patchAsar()` on `Contents/Resources/app.asar`, updates `ElectronAsarIntegrity` in `Contents/Info.plist`, patches the embedded integrity fingerprint in `Electron Framework` (`patchElectronIntegrityDigest`), re-signs native code (`signMacNative`), closes running Claude, swaps the bundle atomically, installs user runtime/extension into `~/Library/Application Support/ClaudeCountUsage`, clears the service worker cache, runs a 12s `launchSelfTest()` (rolling back on failure), and cleans up ShipIt cache + obsolete LaunchAgents.
- **Windows (`cmdInstall` / `cmdPatch` in `desktop-injector.js`):** Closes running Claude, calls `locateClaude()` (checks portable `%USERPROFILE%\AppData\Local\ClaudeDesktopInjector\Claude`, `%LOCALAPPDATA%\Programs\Claude`, `%APPDATA%\Claude`, `%LOCALAPPDATA%\Claude`, and `C:\Program Files\WindowsApps` MSIX), copies MSIX to portable if protected or downloads official MSIX, runs `patchAsar()`, installs user runtime/extension into `%APPDATA%\ClaudeCountUsage`, clears service worker cache, updates the ASAR integrity hash & fuses inside `Claude.exe` (`updateWindowsExeIntegrity`), and creates Start Menu/Desktop shortcuts.
- **Original ASAR backup (`asarBackupPath()`):** On macOS it is stored outside the signed bundle at `~/Library/Application Support/ClaudeCountUsage/backup/app.asar.original`. On Windows it is stored beside the archive at `<asarPath>.bak`.

## Summary
Added installer-side self-heal detection, newest-install resolution, lockfile/logging runner, scheduler builders, `.ccu-marker.json` stamping inside `app.asar`, and the `node desktop-injector.js --heal [--dry-run] [--asar <path>]` CLI command (plus opt-in `--with-heal` on `install`/`patch`, default OFF, and scheduler cleanup on `unpatch`/`delete`). No payload or UI files were touched.

- **`heal/check.js` (`4ba0f49`):** Pure CommonJS module exporting `MARKER_FILENAME` (`.ccu-marker.json`), `TOOL_NAME` (`claude-count-usage`), `readExpectedPayloadVersion()`, `buildMarkerPayload()`, `readAsarHeaderMinimal()`, `checkPatch()`, `compareSemver()`, and `resolveClaudeInstall()`.
  - `checkPatch({ asarPath, expectedPayloadVersion, fsImpl })` returns `{ state, details }` (`missing` | `unpatched` | `stale` | `patched` | `error`) by reading only the 16-byte ASAR pickle prefix, header JSON, and the single `.ccu-marker.json` byte range — never extracting or reading the whole archive.
  - `resolveClaudeInstall(platform, deps)` picks the highest numeric `app-<semver>` folder on Windows (e.g., `1.10.0` beats `1.9.10` beats `1.9.0`, ignoring folders without `resources/app.asar`) using `path.win32`, and checks `/Applications/Claude.app` then `~/Applications/Claude.app` on macOS. Fully injectable for disk-free unit tests.
- **`heal/scheduler.js` (`4ba0f49`):** Pure builders and opt-in register/unregister helpers:
  - `buildLaunchAgentPlist()` generates valid escaped plist XML with `RunAtLoad=true`, `StartInterval=1800`, `ThrottleInterval=60`, `WatchPaths=["/Applications"]`, and stdout/stderr directed to `heal.log`.
  - `buildSchtasksCommands()` returns quoted argument arrays for logon and 30-minute tasks using distinct task names (`<taskName>-Logon` and `<taskName>-Interval`) so `/Create /F` does not overwrite the first trigger, quoting paths with spaces and preserving `process.execPath`.
  - `registerHealScheduler()` and `unregisterHealScheduler()` are only invoked when `--with-heal` is explicitly passed or during `unpatch` / confirmed `delete`.
- **`heal/runner.js` (`4ba0f49`):** `createHealLogger()` (rotates `ClaudeCountUsage/logs/heal.log` to `heal.log.1` at 200KB), `acquireHealLock()` (lockfile `ClaudeCountUsage/heal.lock`, stale after 10 minutes), `deriveAppPathFromAsar()`, and `runHeal()` with fully injectable `locate`, `isClaudeRunning`, `installFn`, `now`, `fs`, `logger`, and `stdout`.
  - Exit codes: `0` (already patched, healed, locked, or dry-run on non-error state), `75` (deferred — Claude is running), `1` (missing, error, or install/verify failure).
- **`desktop-injector.js` (`db5632b`):**
  - `patchAsar()` writes `.ccu-marker.json` (`{ payloadVersion, patchedAt, claudeVersion, tool: "claude-count-usage" }`, no hash inside) into the archive header **before** header serialization and integrity hash computation. Existing `alreadyPatched` short-circuit now also checks that the marker matches `payloadVersion`.
  - Added `--heal [--dry-run] [--asar <path>]` CLI command (reusing `desktop-injector.js` as the single entry point rather than adding a separate binary).
  - Added `--with-heal` flag (default OFF) to `install` and `patch`, copying `desktop-injector.js`, `wrapper-runtime.js`, `ccu-update.js`, and `heal/` into `ClaudeCountUsage/runtime/` before registering the scheduler so the scheduled job still runs after the temp installer folder is deleted.
  - Wired `unregisterHealScheduler()` into `cmdUnpatch()` and `cmdDelete()` (only after user confirmation in `cmdDelete()`), leaving all other uninstall behavior unchanged.
  - Forwarded `--with-heal` through `runMacInstaller()` on macOS.
- **`tests/heal-check.test.js` (`8821a28`):** 8 tests registered in `package.json` `scripts.test`.

## Files changed
- `heal/check.js` (`4ba0f49`) — new pure ASAR marker checker and newest-install resolver.
- `heal/scheduler.js` (`4ba0f49`) — new pure LaunchAgent plist / Windows `schtasks` builders and register/unregister helpers.
- `heal/runner.js` (`4ba0f49`) — new lockfile, rotating logger, and heal decision runner.
- `desktop-injector.js` (`db5632b`) — `.ccu-marker.json` stamping in `patchAsar()`, `--heal` command, opt-in `--with-heal`, and scheduler cleanup in `cmdUnpatch`/`cmdDelete`.
- `tests/heal-check.test.js` (`8821a28`) — 8 unit tests.
- `package.json` (`8821a28`) — register `tests/heal-check.test.js` in `scripts.test`.
- `docs/reports/feat-self-heal-detect.md` — this report.

## How verified
- `node --check` on all 53 `.js` files (excluding `node_modules/` and `.git/`): **53 passed, 0 failed**.
- `npm test` (all 11 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 12 passed, 0 failed
  - `tests/layout-diagnostics.test.js`: 12 passed, 0 failed
  - `tests/title-anchor.test.js`: 9 passed, 0 failed
  - `tests/heal-check.test.js`: 8 passed, 0 failed (all 5 `checkPatch` states, spy verifying header+marker-only reads `< 4KB` on a `> 2MB` fixture ASAR, `patchAsar` marker inside integrity-covered header changing SHA-256 with no hash in marker, full `runHeal` decision table + stale lock + dry-run, Windows numeric semver resolver + macOS path resolver, LaunchAgent plist XML & escaping, `schtasks` space quoting, 200KB log rotation)
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks were **not run** because no UI or payload files changed (installer-side only).

## Not verified
- Live execution on **macOS** (both Apple Silicon `arm64` and Intel `x64`): LaunchAgent `launchctl load`/`unload`, `WatchPaths`, and real `--heal` patching were not run per Safety rule 4.
- Live execution on **Windows** (`x64` and `arm64`): `schtasks /Create` / `/Delete`, quoting behavior with real paths containing spaces, and Squirrel `app-*` auto-update detection were not tested on a Windows machine.
- `install.*`, `uninstall.*`, `desktop-injector.js --heal`, and `--with-heal` were never run against the real machine.

## Risks
- In `desktop-injector.js`, `--heal` currently calls `cmdInstall(healExtDir, { withHeal: false, quiet: true })` with `CCU_SKIP_VERSION_CHECK=1`. On macOS this runs `launchSelfTest()` (12s) and writes to `~/ccu-install.log`, which is safe when Claude is not running, though if `ccu-update.js` updated only the user folder without updating the asar marker (which is expected for normal updates), `healExtDir`'s `manifest.json` version would differ from the old marker version and cause a one-time heal on the next run when Claude is closed.
- `scripts/build-package.js` does not yet include the `heal/` directory inside `ccu-installer.zip`; release packaging will need to add `heal` before shipping `--heal` / `--with-heal` via downloaded installers.
- On macOS, `runHeal` checks `isClaudeRunning()` (`pgrep -x Claude`); on Windows, `isClaudeRunning()` in `desktop-injector.js` currently returns `false` (pre-existing gap — noted below).

## Noticed but not touched
- `scripts/build-package.js:72-73` packages only `extension/`, `runtime/`, and `desktop-injector.js` into `ccu-installer.zip`; `heal/` will need to be included there in a packaging follow-up before releasing `--heal`.
- `isClaudeRunning()` in `desktop-injector.js:664-669` only checks macOS (`pgrep -x Claude`) and always returns `false` on Windows; a Windows `tasklist` check will be needed before enabling `--with-heal` broadly on Windows.
- `install.command` and `install.bat` were not modified in this branch (per scope); `--with-heal` is exposed via `desktop-injector.js`.

## Steps for the user
*(Do these only after checking the branch locally; the first two are read-only dry runs.)*
1. **Dry-run against your real patched Mac install** (after installing a build from this branch, expect `state: patched`; before installing from this branch it will report `state: unpatched` because older installs predate `.ccu-marker.json`):
   ```bash
   node desktop-injector.js --heal --dry-run
   ```
2. **Dry-run against a copy of the original unpatched ASAR backup** (expect `state: unpatched`):
   ```bash
   cp "$HOME/Library/Application Support/ClaudeCountUsage/backup/app.asar.original" /tmp/ccu-orig-check.asar
   node desktop-injector.js --heal --dry-run --asar /tmp/ccu-orig-check.asar
   rm /tmp/ccu-orig-check.asar
   ```
3. **Enable `--with-heal` (opt-in) and later remove it:**
   - Enable on macOS / Windows:
     ```bash
     node desktop-injector.js patch . --with-heal
     ```
   - Remove on macOS:
     ```bash
     launchctl unload "$HOME/Library/LaunchAgents/com.claude-count-usage.heal.plist"
     rm -f "$HOME/Library/LaunchAgents/com.claude-count-usage.heal.plist"
     ```
   - Remove on Windows:
     ```cmd
     schtasks /Delete /F /TN ClaudeCountUsage-Heal-Logon
     schtasks /Delete /F /TN ClaudeCountUsage-Heal-Interval
     ```
   *(Running `node desktop-injector.js unpatch` or confirming `delete` also removes the scheduler entry automatically.)*

## Suggested next step
Review and merge `feat/self-heal-detect` after trying the dry-run commands above. Before shipping `--with-heal` in a release ZIP, add a small follow-up commit/branch to (1) include `heal/` in `scripts/build-package.js` and (2) implement Windows `isClaudeRunning()` using `tasklist` (plus resolve the Windows x64 ASAR integrity issue in `fix/win-x64-asar-integrity`).
