Branch state: `feat/heal-simulate` (branched from `main` at `0799c3c`, where `feat/self-heal-detect` is merged; working tree was clean at start; not pushed, not merged; `--with-heal` remains default OFF).

# Branch
`feat/heal-simulate`

Commits on this branch (4 implementation commits + this report commit):
- `0b2689f` `feat: add --app-path and CCU_RUNTIME_DIR overrides for heal mode`
- `d197abc` `feat: add scripts/heal-simulate.js for safe macOS heal simulation`
- `4e1687d` `test: add heal-simulate unit tests and register in npm test`
- `167db22` `fix: fail closed on macOS pgrep errors in healMode`

# Summary
Added safe, redirectable heal simulation infrastructure for macOS copies of `Claude.app` plus fail-closed `pgrep` handling in macOS `healMode`. No payload/UI files and no `install.*`/`uninstall.*` scripts were modified.

## Step 0 audit — side effects outside the app bundle in `installMacDesktop` / `finalizeMacHealInstall`
1. **App path**: `MAC_APP_PATHS` (`/Applications/Claude.app`, `~/Applications/Claude.app`). Redirectable via `--app-path <path>`.
2. **Staging directory**: `fs.mkdtempSync(path.join(path.dirname(appPath), '.claude-count-install-'))`. Automatically sits next to the target app (same volume, preserving atomic `renameSync`).
3. **Runtime/data folder (`updater.ccuRoot()`)**:
   - `asarBackupPath()` → `~/Library/Application Support/ClaudeCountUsage/backup/app.asar.original`
   - `installUserRuntime()` → `extension/`, `runtime/`, `tmp/`, `state.json`, `version.json`
   - `runHeal` → `heal.lock`, `logs/heal.log`
   All redirected to `CCU_RUNTIME_DIR` when `--app-path` and `CCU_RUNTIME_DIR` are both set.
4. **Service Worker cache**: `clearServiceWorkerCache()` deletes real Claude Desktop Service Worker caches via `updater.clearServiceWorkerCache()`. Skipped in `--app-path` mode.
5. **macOS leftovers / LaunchAgents**: `cleanupMacLeftovers(appPath)` clears `~/Library/Caches/com.anthropic.claudefordesktop.ShipIt` and unloads/removes obsolete LaunchAgent plists in `~/Library/LaunchAgents/`. Skipped in `--app-path` mode.
6. **Notifications**: `notify(title, message)` invokes `osascript -e 'display notification ...'`. Replaced in `--app-path` mode with a no-op that logs `[notify suppressed] <title>: <message>` to `heal.log` and stdout.
7. **`saveCrashEvidence()`**: Writes `~/ccu-install-crash.log` only in non-heal interactive `launchSelfTest()` failures. Never called in `healMode`.

## Changes implemented
1. **Redirectable heal targets (`desktop-injector.js`)**:
   - Added pure exported `resolveHealOverrides({ appPath, allowReal, env, homedir, realpath })`.
   - `--app-path <path>` overrides the target bundle for `--heal`. Hard-refuses (exit `1`, clear error message) if the resolved or `realpath` target matches `/Applications/Claude.app` or `~/Applications/Claude.app` (case-insensitive) unless `--i-know-this-is-real` is also supplied.
   - `CCU_RUNTIME_DIR`, `CCU_ASSUME_NOT_RUNNING`, and `CCU_FORCE_VERIFY_FAIL` are all ignored unless `--app-path` is present.
   - Updated `asarBackupPath(asarPath, runtimeDir)` and `installUserRuntime(extensionDir, { root })` to honor the redirected runtime folder only when passed.
   - In `--app-path` mode: skips `clearServiceWorkerCache()`, skips `cleanupMacLeftovers()` (ShipIt cache + LaunchAgents), suppresses `notify()` (logs only), and honors `CCU_ASSUME_NOT_RUNNING=1` and `CCU_FORCE_VERIFY_FAIL` (`codesign`, `marker`, or `plist-integrity`).
2. **macOS simulation script (`scripts/heal-simulate.js`)**:
   - Exits `0` with a clear message on non-macOS platforms.
   - Implements Steps 1–7: snapshot & copy real `/Applications/Claude.app` (`cp -R -p`), simulate update from `app.asar.original` (or `--original <path>`), run `node desktop-injector.js --heal --app-path <copy>` with `CCU_RUNTIME_DIR` and `CCU_ASSUME_NOT_RUNNING=1`, verify marker/Info.plist hash/`codesign --verify --deep --strict`/no launched process, run rollback scenario on a fresh copy with `CCU_FORCE_VERIFY_FAIL=codesign`, verify real `/Applications/Claude.app` is unchanged, print PASS/FAIL table, and clean up temp dir unless `--keep` is passed.
3. **Pure unit tests (`tests/heal-simulate.test.js`)**:
   - Registered in `package.json`'s `npm test` script.
   - Covers real path refusal (including trailing slash, case variation, `~/Applications/Claude.app`, and symlink), `--i-know-this-is-real` override, temp path allowance, env vars ignored when `--app-path` is absent, `CCU_ASSUME_NOT_RUNNING` strict `'1'` check, `asarBackupPath` redirection, and `parseArgs`.
4. **macOS `isClaudeRunning` fail-closed (`desktop-injector.js`, `tests/heal-check.test.js`)**:
   - In `healMode` on `darwin`: `pgrep` throw, missing/error result, or exit code other than `0`/`1` (e.g., `> 1`) logs a static reason (no paths, no error text) and returns `true`; exit `1` returns `false`; exit `0` returns `true`.
   - Non-heal behavior is unchanged (returns `status === 0`, propagates throws).

# Files changed
- `desktop-injector.js`
- `scripts/heal-simulate.js`
- `tests/heal-simulate.test.js`
- `tests/heal-check.test.js`
- `package.json`
- `docs/reports/feat-heal-simulate.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 12 test scripts passed:
  - `tests/heal-check.test.js`: 16/16 passed (including new darwin `pgrep` fail-closed test).
  - `tests/heal-simulate.test.js`: 6/6 passed.
  - `tests/security.test.js`: 13/13 passed.
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- `scripts/heal-simulate.js` was NOT run against the real `/Applications/Claude.app` (per task rules).
- `install.*`, `uninstall.*`, and real `desktop-injector.js --heal` were NOT run against the real machine (per AGENTS.md rule 4).
- Real macOS `codesign --verify --deep --strict`, `PlistBuddy`, `/bin/cp -R -p`, `/usr/bin/ditto`, and atomic bundle swap in `healMode` have not been executed yet; awaiting user run of `scripts/heal-simulate.js`.
- Windows `x64` / `ARM` and macOS `arm64` / `x64` live behavior were not run.

# Findings needing a design decision
1. **Electron Framework fingerprint re-patching in the simulation**:
   - `patchElectronIntegrityDigestUnchecked()` supports two encodings:
     - **`sentinel` mode** (`INTEGRITY_SENTINEL` present in Electron Framework): overwrites the 32-byte digest slot unconditionally, so re-patching a copy whose Framework was already patched behaves identically to patching a fresh official Framework.
     - **`embedded` mode** (older builds without sentinel): searches the Framework binary for the `oldHash` (captured from `Info.plist` before rewriting) and `oldTableDigest`. Because Step 2 of `heal-simulate.js` only replaces `Contents/Resources/app.asar` and `Info.plist` — NOT the Electron Framework binary — a simulated update on an `embedded`-mode build leaves the previously patched hash inside Electron Framework. Step 3 would then search for the original `oldHash`, miss (`mode: 'none'`), and log `"No embedded integrity fingerprint in this Claude build"` without rewriting the binary. (On `sentinel`-mode builds, the simulation is completely accurate.)
   - **Decision needed**: Confirm whether the installed Claude build uses `sentinel` mode or `embedded` mode. If `embedded` mode must be simulated accurately, `heal-simulate.js` would need either an unpatched official copy of Claude.app as input or a separate official Framework backup.
2. **`--app-path` invoked without `CCU_RUNTIME_DIR`**:
   - Right now, `CCU_RUNTIME_DIR` is optional when `--app-path` is set. `scripts/heal-simulate.js` always sets `CCU_RUNTIME_DIR` to a temp dir, so simulation runs are fully isolated. If a user manually runs `node desktop-injector.js --heal --app-path /tmp/copy/Claude.app` without setting `CCU_RUNTIME_DIR`, `installUserRuntime()`, `asarBackupPath()`, `heal.lock`, and `heal.log` still point to the real `~/Library/Application Support/ClaudeCountUsage`.
   - **Decision needed**: Should `--app-path` require `CCU_RUNTIME_DIR` (or auto-create a temp runtime dir) when `--i-know-this-is-real` is not set? Left as-is per the task spec.

# Steps for the user
Run the simulation on macOS (it copies `/Applications/Claude.app` into a temp directory and never modifies the real app):

```bash
node scripts/heal-simulate.js
```

Optional flags:
- `--original <path>`: override the backup path (default: `~/Library/Application Support/ClaudeCountUsage/backup/app.asar.original`)
- `--keep`: keep the temp work directory after printing the summary (path is printed at the end)

Expected summary table:
```text
=== Heal Simulation Summary ===
Step                               | Result | Details
-----------------------------------------------------------------
1. Copy & snapshot real app        | PASS   | realHeader=..., realPlist=...
2. Simulate update on copy         | PASS   | state=unpatched, origHeader=...
3. Run heal on copy                | PASS   | exit=0
4. Verify healed copy              | PASS   | marker=patched, plistMatchesHeader=true, codesign=0, launched=false
5. Rollback on verify failure      | PASS   | exit=1, restored=true, marker=unpatched, notifyLogged=true
6. Real app unchanged              | PASS   | header & Info.plist hashes match Step 1
```

Estimated time and disk space:
- **Time**: roughly **1–3 minutes** depending on SSD speed and CPU (two full bundle copies, two ASAR rewrites via `ditto` + chunked copy, ad-hoc re-signing, and `codesign --verify --deep --strict`).
- **Disk space**: roughly **3x the size of `/Applications/Claude.app`** at peak (approx. **1.5–2.5 GB** free in `$TMPDIR`: `normal/Claude.app` + `rollback/Claude.app` + the transient staging copy created beside the active copy during Step 3/5). Without `--keep`, the entire temp directory is deleted on exit.

# Risks
- If `/tmp` (`os.tmpdir()`) is on a different APFS volume than expected or low on space, copying two `Claude.app` bundles plus staging could fail with `ENOSPC`.
- `codesign` ad-hoc re-signing on a copy can take noticeably longer on slower machines or when Gatekeeper/XProtect inspects newly written bundles.
- On `embedded`-mode Electron builds (see Findings above), Step 3 may report no embedded fingerprint match on an already-patched copy even though a real official update would carry the official Framework.

# Noticed but not touched
- `desktop-injector.js` `cmdInstall` for `win32` does not have an `--app-path` override (out of scope; simulation is macOS-only).
- `heal/runner.js` `runHeal` still accepts `locate` and `fallbackLocate` independently; left untouched to avoid unrelated refactors.

# Suggested next step
- Run `node scripts/heal-simulate.js` locally on macOS and paste the summary table (and any stderr if a step fails, plus whether the log printed `"Updated the asar integrity fingerprint in Electron Framework."` for sentinel mode or `"No embedded integrity fingerprint"` for embedded mode).
- Review and push `feat/heal-simulate` (do not merge until reviewed and the simulation output is verified).
