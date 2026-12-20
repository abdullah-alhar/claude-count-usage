Branch state: `feat/self-heal-detect` (clean working tree at start, up to date with `origin/feat/self-heal-detect` at `ba1251b`; not pushed, not merged; `--with-heal` remains default OFF).

# Branch
`feat/self-heal-detect`

# Summary
Made Windows `isClaudeRunning` fail closed when `healMode` is true, without changing behavior for interactive install, uninstall, or any other non-heal caller:

1. In `desktop-injector.js`, updated `isClaudeRunning({ platform = os.platform(), run = spawnSync, healMode = false, logger = null } = {})`:
   - On `win32`, when `healMode` is true:
     - Returns `true` and logs a static reason (no user paths, no thrown error text) when `tasklist` throws, returns no result / `result.error`, exits non-zero, or returns output that is neither a `"Claude.exe"` row nor the `"INFO: No tasks"` line.
     - Checks `"claude.exe"` before `/INFO:\s*No tasks/i` so a matching process row always returns `true`.
     - Returns `false` only when `tasklist` exits `0` with no error and output matches `/INFO:\s*No tasks/i`.
   - When `healMode` is false (default), behavior is unchanged (`false` on throw, non-zero exit, missing result/`result.error`, or unrecognized output; `true` on `"Claude.exe"` row; `false` on `"INFO: No tasks"`).
   - Kept `run` injectable.
2. Passed `{ healMode: true }` at every `healMode` check site in `desktop-injector.js` (`safeReplaceAsar`, `patchAsar`, `updateWindowsExeIntegrity`, `installMacDesktop`, `cmdInstall`) and wired the `--heal` entrypoint to pass `logger: healLogger` and `healIsClaudeRunning` (with `healLogger = null` during `--dry-run` so dry-run writes nothing to `heal.log`).
3. In `heal/runner.js`, passed `{ healMode: true, logger: writeLog }` into `isClaudeRunning(...)` so any Windows `tasklist` failure reason is written directly to `heal.log` (and ignored by callbacks that take no options).
4. Added unit tests in `tests/heal-check.test.js` covering every requested `win32` `isClaudeRunning` fail-closed case, non-heal compatibility, and full `runHeal` deferral with exit `75` and reason logging to `heal.log`.

# Files changed
- `desktop-injector.js`
- `heal/runner.js`
- `tests/heal-check.test.js`
- `docs/reports/feat-self-heal-detect-3.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 11 test scripts passed, including `tests/heal-check.test.js` (15/15) and `tests/security.test.js` (13/13):
  - `tasklist` throws → `true` (logs reason, no paths/error text).
  - `tasklist` exits non-zero → `true` (logs reason, no paths/error text).
  - unrecognised output → `true` (logs reason, no paths/error text).
  - `"INFO: No tasks"` → `false` (no warning logged).
  - output with a `"Claude.exe"` row → `true` (no warning logged).
  - `runHeal` with a failing `tasklist` → exit `75` (`deferred`), `installFn` not called, no writes to `app.asar`, reason logged in `heal.log` (`tasklist exited with status 1`).
  - non-heal mode with failing `tasklist` (throws, non-zero, unrecognised) → `false` (unchanged).
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- Live execution of `install.*`, `uninstall.*`, `desktop-injector.js install/patch/--heal` (without `--dry-run`), or registering any LaunchAgent / Scheduled Task was not run against the real machine (per AGENTS.md rule 4).
- Live OS/architecture matrices never run end-to-end:
  - `macOS arm64`
  - `macOS x64`
  - `Windows x64`
  - `Windows ARM`
- Real Windows `tasklist.exe` output (including non-English Windows locales or restricted environments) was not exercised live; only injectable `run` mocks were tested.

# Risks
- **Non-English Windows locales**: Because `healMode` now fails closed unless output clearly contains `"INFO: No tasks"`, a non-English `tasklist.exe` output when Claude is not running will safely defer healing (exit `75`) rather than risking patching a running app. This is intentional per fail-closed requirements, though it may prevent automatic healing on localized Windows installs until locale-independent process detection (e.g., PowerShell/CIM) is added if needed.
- **Repeated deferrals when `tasklist` fails**: If `tasklist` consistently fails on a machine, heal will keep exiting `75` and logging warnings to `heal.log` (capped by existing ~200KB log rotation) without patching.

# Noticed but not touched
- On `darwin`, `isClaudeRunning` checks `pgrep -x Claude` and does not currently handle a thrown `run` or distinguish `pgrep` exit code `> 1` (error) from `1` (no match); left untouched because the task specifically scoped fail-closed behavior to Windows `isClaudeRunning`.
- `desktop-injector.js` `--heal` entrypoint constructs `healLogger` directly so `desktop-injector.js` can forward it into `cmdInstall`'s `isClaudeRunning`; left `runHeal`'s existing logger fallback intact for callers that omit `logger`.

# Suggested next step
- Review and push `feat/self-heal-detect` (do not merge until reviewed).
- On Windows (`x64` / `ARM`) and macOS (`arm64` / `x64`), run `node desktop-injector.js --heal --dry-run` against a test install to confirm exit behavior and `tasklist` output format.
- If non-English Windows support becomes needed, consider a follow-up task using a locale-independent process check in `isClaudeRunning`.
