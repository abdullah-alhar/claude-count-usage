Branch state: `feat/self-heal-detect` (clean working tree at start of follow-up task; base at `origin/feat/self-heal-detect` `740abc1`; not pushed, not merged; `--with-heal` remains default OFF).

# Branch
`feat/self-heal-detect`

Commits added in this follow-up (5 implementation commits + this report commit):
- `12cc5f7` `fix: add win32 isClaudeRunning and never close Claude in healMode`
- `1a8583f` `fix: track PATCH_VERSION instead of payloadVersion in ASAR marker`
- `8cd2fd9` `feat: add macOS static heal verification and osascript notify`
- `958b268` `feat: prefer squirrel over portable in Windows heal resolver and log kind`
- `d65e74c` `feat: include heal directory in ccu-installer.zip package entries`

# Summary
Completed all five follow-up hardening items on the installer/self-heal side without touching payload/UI files or `install.*`/`uninstall.*`:

1. **Windows `isClaudeRunning` and non-destructive `healMode`**:
   - Implemented `win32` `isClaudeRunning` parsing `tasklist /FI "IMAGENAME eq Claude.exe" /FO CSV /NH` with injectable `run` (`"Claude.exe"` → `true`, `INFO: No tasks` → `false`, errors → `false`).
   - Added `ClaudeRunningError` (`exitCode = 75`) and `healMode` guards in `safeReplaceAsar`, `patchAsar`, `updateWindowsExeIntegrity`, `installMacDesktop`, `cmdInstall`, and `--heal`. In `healMode`, Claude is never killed or closed; if Claude is running at start or immediately before swap/write, heal aborts cleanly with exit `75` and leaves the install untouched.
   - `runHeal` catches `err.exitCode === 75` and returns `{ exitCode: 75, action: 'deferred', ... }`.
2. **Marker tracks `PATCH_VERSION` instead of `payloadVersion`**:
   - Added exported `PATCH_VERSION = '1'` in `heal/check.js` (bump only when `patchAsar`, `wrapper-runtime.js`, or integrity/signing logic changes).
   - Marker now stores `{ patchVersion, payloadVersion (informational), patchedAt, claudeVersion, tool }`.
   - `checkPatch` takes `expectedPatchVersion` and compares `patchVersion` only; legacy markers missing `patchVersion` report `state: 'stale'`.
   - `patchAsar`'s `alreadyPatched` short-circuit and `--heal` wiring now use `PATCH_VERSION` rather than `manifest.json`'s version.
3. **macOS static heal verification and safe notifications**:
   - Added injectable `notify(title, message, { platform, run })` in `heal/runner.js`: invokes `osascript -e 'display notification ... with title ...'` with escaped strings on `darwin` and is a no-op on non-darwin (e.g., `win32`).
   - Added `verifyMacHealStatic` and `finalizeMacHealInstall` in `desktop-injector.js` (called by `installMacDesktop` when `healMode` is true and `!alreadyPatched`). Skips `launchSelfTest()` and verifies: (a) `checkPatch` returns `patched`, (b) `Info.plist` `ElectronAsarIntegrity` matches `computeAsarHeaderHash(asarPath)`, and (c) `codesign --verify --deep --strict` exits `0`.
   - On any verification failure, rolls back `appPath` → `failed.app` and `previous` → `appPath`, logs the reason, sends the generic failure notification (no file paths or error details), and throws with `exitCode = 1`. On success, cleans up leftovers and sends the generic restored notification. Interactive `launchSelfTest()` behavior is unchanged.
4. **Windows resolver coverage and install-kind logging**:
   - Updated `resolveClaudeInstall('win32')` to prefer Squirrel `app-<semver>` installs over portable/unversioned copies across all search roots.
   - Added `classifyInstallKind` and `resolveInstallForHeal` in `heal/runner.js`. `runHeal` tries `resolveClaudeInstall` first, falls back to `locateClaude`, logs strategy and kind (`squirrel | portable | msix | other`), and emits a single log line for `portable` and `msix` noting that the install does not auto-update so heal only repairs an unpatched state.
   - Wired `fallbackLocate: locateClaude` in `desktop-injector.js`'s `--heal` entrypoint.
5. **Packaging `heal/` into `ccu-installer.zip`**:
   - Extracted `buildInstallerEntries(rootDir, extensionDir, runtimeDir)` in `scripts/build-package.js`, guarded `main()` behind `require.main === module`, and included `walk(path.join(rootDir, 'heal'), 'heal')` in `ccu-installer.zip` under `payload/heal/...`.

# Files changed
- `desktop-injector.js`
- `heal/check.js`
- `heal/runner.js`
- `scripts/build-package.js`
- `tests/heal-check.test.js`
- `docs/reports/feat-self-heal-detect-2.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 11 test scripts passed (including `tests/heal-check.test.js` 14/14 and `tests/security.test.js` 13/13):
  - `checkPatch` states including `payloadVersion` mismatch with matching `patchVersion` → `patched`, `patchVersion` mismatch → `stale`, legacy marker without `patchVersion` → `stale`.
  - `isClaudeRunning` win32 `tasklist` CSV parsing with injectable exec.
  - `healMode` never kills Claude and aborts with exit `75` if running at start or before swap/write.
  - `notify` escapes quotes/backslashes/newlines for `osascript` on `darwin` and is a no-op on `win32`.
  - `finalizeMacHealInstall` rolls back once, throws `exitCode === 1`, and sends a path-free/error-free notification for each of the 3 static check failures; passes with no rollback and success notification when all 3 pass.
  - Windows resolver prefers Squirrel over portable, falls back to `locateClaude`, logs strategy + kind + non-auto-update note for `portable`/`msix`, and exits `1` with no install call when neither exists.
  - `buildInstallerEntries` includes `desktop-injector.js`, `heal/check.js`, `heal/runner.js`, and `heal/scheduler.js` without writing a zip.
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- Live execution of `install.*`, `uninstall.*`, `desktop-injector.js install/patch/--heal` (without `--dry-run`), or registering any LaunchAgent / Scheduled Task was not run against the real machine (per AGENTS.md rule 4).
- Live OS/architecture matrices never run end-to-end:
  - `macOS arm64`
  - `macOS x64`
  - `Windows x64`
  - `Windows ARM`
- Real `osascript` desktop notification rendering on macOS was not exercised live (tested with injectable `run`).
- Real `codesign --verify --deep --strict` and `PlistBuddy` calls inside `installMacDesktop(..., { healMode: true })` were not exercised against a real signed Claude bundle.
- Full `scripts/build-package.js` zip emission was not run (only `buildInstallerEntries` was verified without producing a zip).

# Risks
- **macOS static-only heal verification**: Skipping `launchSelfTest()` in `healMode` avoids popping Claude open in the background, but means a runtime-only launch issue that still passes marker, `Info.plist` hash, and `codesign --verify --deep --strict` checks would not be caught until the user launches Claude.
- **Notification visibility**: `osascript` notifications may be suppressed depending on the user's macOS Notification Center settings for Terminal/Node/Script Editor, and failures are intentionally swallowed so they never break heal exit codes.
- **Windows `tasklist` localization/format**: `isClaudeRunning` matches `"claude.exe"` case-insensitively and handles `INFO: No tasks`; non-English tasklist errors that return non-zero exit status currently return `false` (conservative fallback avoids wedging heal, though a running Claude could be missed if `tasklist` fails outright).
- **Installer bundle expectations**: `scripts/build-package.js` now puts `payload/heal/...` inside `ccu-installer.zip`; any external script that unzips `ccu-installer.zip` must preserve the `heal/` subdirectory alongside `desktop-injector.js` (and `installHealAgentFiles` already copies `heal/`).

# Noticed but not touched
- `tests/heal-check.test.js` runs under Node's built-in test runner while older suites use custom assertions; kept the existing style in each file.
- `runHeal` currently logs `install.asarPath` in `heal.log` (intended per spec — file paths stay in `heal.log`, never in notifications).
- `desktop-injector.js` `cmdInstall` still creates/uses the existing `install.command`/`install.bat` flow; `--with-heal` remains opt-in (default OFF).
- `scripts/build-package.js` writes `ccu-extension.zip` without `heal/` (only `ccu-installer.zip` gets `heal/`), matching the existing split where extension updates contain payload + runtime files only.

# Suggested next step
- Review and push `feat/self-heal-detect` (do not merge until reviewed).
- On a test machine or disposable copy of Claude Desktop, manually verify `node desktop-injector.js --heal --dry-run` on `macOS arm64` / `macOS x64` and `Windows x64` / `Windows ARM`, and run `node scripts/build-package.js` when preparing a release to confirm `dist/ccu-installer.zip` contains `payload/heal/{check,runner,scheduler}.js`.
- Consider adding a dedicated `--heal-status` or doctor command in a separate branch to inspect `heal.log`, lock status, and scheduler registration without touching the app.
