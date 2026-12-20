Branch state: `feat/heal-status` (branched from `main` at `71d4473`, where `feat/unify-thresholds` is merged; working tree was clean at start; not pushed, not merged; `--with-heal` remains default OFF).

# Branch
`feat/heal-status`

# Summary
Added read-only self-heal diagnostics (`node desktop-injector.js --heal-status`), a side-effect-free registration preview (`--with-heal --print-only`), absolute-path validation for generated LaunchAgent plists, and unit tests including `plutil -lint` on macOS. No payload/UI files and no `install.*`/`uninstall.*` scripts were modified.

## Step 0 audit — how `--with-heal`, registration, and uninstall work today
1. **CLI parsing** (`desktop-injector.js`): `const withHeal = allArgs.includes('--with-heal');` (default `false`). Passed to `cmdInstall` / `cmdPatch` (and forwarded by `runMacInstaller` to the `--mac-install-worker` subprocess on macOS).
2. **Where heal files are copied** (`installHealAgentFiles`, `desktop-injector.js`): copies into `~/Library/Application Support/ClaudeCountUsage/runtime/`:
   - `desktop-injector.js`
   - `wrapper-runtime.js`, `ccu-update.js` (if present)
   - `heal/` directory recursively (`check.js`, `runner.js`, `scheduler.js`, and now `status.js`)
3. **Node path recorded** (`enableHealScheduler`): `process.execPath` (the absolute path to the `node` binary running the installer).
4. **macOS registration** (`registerHealScheduler`, `heal/scheduler.js`):
   - Plist path: `~/Library/LaunchAgents/com.claude-count-usage.heal.plist`
   - Writes XML plist with `Label = com.claude-count-usage.heal`, `ProgramArguments = [process.execPath, ~/Library/Application Support/ClaudeCountUsage/runtime/desktop-injector.js, --heal]`, `RunAtLoad = true`, `StartInterval = 1800`, `ThrottleInterval = 60`, `WatchPaths = ["/Applications"]`, `StandardOutPath` and `StandardErrorPath` → `~/Library/Application Support/ClaudeCountUsage/logs/heal.log`.
   - Commands run: `launchctl unload <plistPath>` (errors ignored), then `launchctl load <plistPath>`. (Legacy `load`/`unload` rather than `bootstrap`/`bootout`; see Findings.)
5. **What LaunchAgent runs (`--heal`)**: Runs `node desktop-injector.js --heal`, which calls `cmdInstall(healExtDir, { withHeal: false, quiet: true, healMode: true, isClaudeRunning: healIsClaudeRunning })`. In `healMode`:
   - `closeRunningClaude()` is **never** called (aborts with exit `75` if Claude is running at start or before swap/write, and fails closed on `pgrep` errors).
   - `launchSelfTest()` is **never** called (uses static `verifyMacHealStatic` + `finalizeMacHealInstall`), so it never opens a Claude window.
6. **What uninstall removes**:
   - `cmdUnpatch()` calls `unregisterHealScheduler()` (`launchctl unload <plistPath>` + `rmSync(plistPath)`) and deletes `~/Library/Application Support/ClaudeCountUsage`.
   - `cmdDelete()` (run by `uninstall.command`) calls `unregisterHealScheduler()` and deletes `[appPath, ~/Library/Application Support/ClaudeCountUsage]` after the user types `yes`.
   - There is no standalone `--disable-heal` CLI flag; disabling heal alone uses `launchctl unload` + `rm` on the plist (exact command below).

## Changes implemented
1. **`heal/status.js`** (new module, conditional CommonJS export):
   - Pure XML parser `parsePlistXml()`, `extractPatchVersion()` (regex read, never `require()`s untrusted files), `parseLastExitCode()`.
   - `collectHealStatus()` and `formatHealStatus()` with every side effect injectable (`fsImpl`, `execImpl`, `platform`, `homedir`, `env`, `root`, `uid`, `now`, `locate`, `isClaudeRunning`). Reports patch state (`checkPatch`), install path, Claude running yes/no, LaunchAgent plist existence, `launchctl print gui/<uid>/<label>` loaded yes/no (read-only), `RunAtLoad`/`StartInterval`/`WatchPaths`, node path existence & executability, installed heal files & `PATCH_VERSION` match, lock presence/age/stale, last 20 lines of `heal.log`, and last exit code. On non-macOS, omits LaunchAgent details.
   - `validateLaunchAgentPaths()` enforcing absolute `nodePath`, absolute `scriptPath`, and `scriptPath` inside `ClaudeCountUsage/runtime` (never relative, never inside a repo checkout).
   - `buildHealRegistrationPlan()` and `formatHealRegistrationPreview()` for `--with-heal --print-only`.
2. **`desktop-injector.js`**:
   - Added `--heal-status` CLI branch (read-only, prints status, exits `0`).
   - Added `--print-only` flag handled **before** `runMacInstaller` and before any `cmdInstall`/`cmdPatch` work so no combination can register, write files, or spawn a worker when `--print-only` is present.
   - Updated `enableHealScheduler()` to accept injectable options, support `printOnly: true`, and validate paths with `validateLaunchAgentPaths()` before live registration.
   - Updated CLI usage output and exports.
3. **`tests/heal-status.test.js`** (registered in `package.json`):
   - Nothing registered; registered and healthy; missing node path + stale lock + outdated `PATCH_VERSION`; non-macOS output; `--with-heal --print-only` (zero exec calls, no files written); `validateLaunchAgentPaths` edge cases; `parsePlistXml` / `extractPatchVersion` round-trip; `plutil -lint` on generated plist (darwin only, skipped otherwise).

# Files changed
- `heal/status.js`
- `desktop-injector.js`
- `tests/heal-status.test.js`
- `package.json`
- `docs/reports/feat-heal-status.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 14 test scripts passed, including:
  - `tests/heal-status.test.js`: 8/8 passed (including `plutil -lint` on darwin).
  - `tests/heal-check.test.js`: 16/16 passed.
  - `tests/heal-simulate.test.js`: 7/7 passed.
  - `tests/security.test.js`: 13/13 passed.
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- `--with-heal` (including `--with-heal --print-only`), `install.*`, `uninstall.*`, real `desktop-injector.js --heal`, `--heal-status`, and `launchctl` were NOT run against the real machine (per task rules and AGENTS.md rule 4).
- Live OS/architecture matrices not run: `macOS arm64`, `macOS x64`, `Windows x64`, `Windows ARM`.
- Live `launchctl print gui/<uid>/com.claude-count-usage.heal` output format on current macOS versions was not tested against a real loaded agent.

# Findings needing a design decision
1. **`launchctl load/unload` vs `bootstrap/bootout`**: `heal/scheduler.js` currently uses legacy `launchctl unload`/`load`. On modern macOS those still work in most user sessions, though `launchctl bootstrap gui/<uid> <plist>` / `bootout gui/<uid> <plist>` are the current APIs. Kept unchanged to avoid changing existing registration behavior without approval.
2. **Standalone disable command**: Today, disabling only the LaunchAgent (without unpatching Claude or deleting `ClaudeCountUsage`) requires running `launchctl unload` + `rm` manually; there is no `--disable-heal` flag in `desktop-injector.js`.
3. **Standalone enable command**: Today, `--with-heal` is only wired into `install` and `patch` (which re-check/patch Claude.app as well). There is no `--enable-heal-only` flag that registers the LaunchAgent without running `install`/`patch`.

# Risks
- **Node upgrades moving `process.execPath`**: Versioned Node paths (e.g., Homebrew Cellar paths with patch versions) can disappear on `brew upgrade node`; `--heal-status` now flags missing/non-executable node paths explicitly.
- **`lastExitCode` heuristic fallback**: If `heal.log` has lines from older runs without an explicit `exit=<code>`, `parseLastExitCode()` infers `0`/`1`/`75` from the runner's standard messages (`Heal succeeded`, `Already patched`, `Deferred heal`, `Heal failed`). Explicit `exit=<code>` always takes precedence.
- **No `heal.log` rotation when launchd redirects stdout/stderr**: `StandardOutPath`/`StandardErrorPath` point directly to `heal.log`, so unexpected uncaught stdout/stderr from launchd appends outside `createHealLogger`'s ~200KB rotation (it only rotates on the next `createHealLogger` write).

# Noticed but not touched
- `heal/scheduler.js` still uses `launchctl load`/`unload` (noted above).
- `desktop-injector.js` `installHealAgentFiles()` copies the entire `heal/` directory, which now automatically includes `heal/status.js` as well (and `scripts/build-package.js` walks all of `heal/` automatically).
- `heal/status.js` does not include Windows Task Scheduler (`schtasks /Query`) status yet since the task focuses on macOS LaunchAgent and instructs printing only what applies on non-macOS.

# Steps for the user
1. **Check current status (read-only, expects `not registered`)**:
   ```bash
   node desktop-injector.js --heal-status
   ```
   Confirm `Plist: not registered` and `Loaded in launchctl: no`.

2. **Preview registration (writes nothing, runs no `launchctl`)**:
   ```bash
   node desktop-injector.js install --with-heal --print-only
   ```
   Check in the output:
   - `Node path:` is an absolute path to your `node` binary (ideally a stable symlink like `/opt/homebrew/bin/node` or `/usr/local/bin/node`).
   - `Script path:` points to `~/Library/Application Support/ClaudeCountUsage/runtime/desktop-injector.js` (NOT your repo checkout).
   - `Files that would be copied:` lists `desktop-injector.js`, `wrapper-runtime.js`, `ccu-update.js`, and `heal/{check,runner,scheduler,status}.js`.
   - `Plist XML that would be written:` has `RunAtLoad=true`, `StartInterval=1800`, `WatchPaths=["/Applications"]`, and both stdout/stderr pointed at `logs/heal.log`.

3. **Enable heal on macOS** (runs the installer with opt-in `--with-heal`):
   ```bash
   node desktop-injector.js install --with-heal
   ```
   (Or `node desktop-injector.js patch --with-heal` if patching an already-installed Claude.app.)

4. **Disable heal only on macOS** (keeps Claude patched and keeps `ClaudeCountUsage` intact):
   ```bash
   launchctl unload ~/Library/LaunchAgents/com.claude-count-usage.heal.plist && rm -f ~/Library/LaunchAgents/com.claude-count-usage.heal.plist
   ```
   (Full removal via `node desktop-injector.js unpatch` or `uninstall.command` also unloads and removes the plist.)

5. **Safe way to confirm the LaunchAgent works without a real Claude update**:
   - After enabling, run `node desktop-injector.js --heal-status` and confirm `Loaded in launchctl: yes`, `Node path: ... (exists=yes, executable=yes)`, and `PATCH_VERSION: ... match=yes`.
   - Trigger a harmless run with `launchctl start com.claude-count-usage.heal` (when Claude is already patched, heal logs `Already patched` and exits `0` without touching the app or opening any window).
   - Re-run `node desktop-injector.js --heal-status` and confirm `Last exit code: 0` and a fresh `Already patched` timestamp in the last lines of `heal.log`.

# Suggested next step
- Review and push `feat/heal-status` (do not merge until reviewed).
- Run steps 1 and 2 above on macOS and paste the output before enabling `--with-heal`.
