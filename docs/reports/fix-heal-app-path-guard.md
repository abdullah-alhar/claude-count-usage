Branch state: `fix/heal-app-path-guard` (branched from `main` at `5c59e86`, where `feat/heal-simulate` is merged; working tree was clean at start; not pushed, not merged).

# Branch
`fix/heal-app-path-guard`

# Summary
Tightened `resolveHealOverrides()` in `desktop-injector.js` so `--heal --app-path` refuses to run unless an isolated `CCU_RUNTIME_DIR` is provided (or `--i-know-this-is-real` is explicitly passed). No payload/UI files, no `install.*`/`uninstall.*` scripts, and no non-`--app-path` paths were modified.

1. In `resolveHealOverrides()` (`desktop-injector.js`):
   - When `--app-path` is given and `CCU_RUNTIME_DIR` is missing or empty/whitespace, refuses with `ok: false` and a clear error message pointing to `CCU_RUNTIME_DIR` and `--i-know-this-is-real` (unless `allowReal` / `--i-know-this-is-real` is set).
   - When `--app-path` is given and `CCU_RUNTIME_DIR` resolves (direct, trailing slash, case-insensitive, or via `realpath`) to `~/Library/Application Support/ClaudeCountUsage`, refuses with `ok: false` and a clear error message naming `ClaudeCountUsage` and `--i-know-this-is-real` (unless `allowReal` / `--i-know-this-is-real` is set).
   - When `--app-path` is absent, behavior is unchanged (`enabled: false`, all env overrides ignored).
   - In the CLI (`--heal`), `overrides.ok === false` already prints `overrides.error` to stderr and exits `1`.
2. Confirmed by inspection that `scripts/heal-simulate.js` passes the guard: it creates `workDir` under `os.tmpdir()` and passes `CCU_RUNTIME_DIR` set to `path.join(workDir, 'runtime-normal')` and `path.join(workDir, 'runtime-rollback')` in both `runHealAgainstCopy()` calls.
3. Extended `tests/heal-simulate.test.js` with coverage for missing, empty/whitespace, direct real, trailing-slash/case-variant real, symlink-to-real `CCU_RUNTIME_DIR`, temp `CCU_RUNTIME_DIR`, and `--i-know-this-is-real` overriding both refusals.

# Files changed
- `desktop-injector.js`
- `tests/heal-simulate.test.js`
- `docs/reports/fix-heal-app-path-guard.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 12 test scripts passed:
  - `tests/heal-simulate.test.js`: 7/7 passed (includes new `resolveHealOverrides requires isolated CCU_RUNTIME_DIR when --app-path is set` test).
  - `tests/heal-check.test.js`: 16/16 passed.
  - `tests/security.test.js`: 13/13 passed.
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- `scripts/heal-simulate.js`, `install.*`, `uninstall.*`, and real `desktop-injector.js --heal` were NOT run (per task rules and AGENTS.md rule 4).
- Live OS/architecture matrices not tested: `macOS arm64`, `macOS x64`, `Windows x64`, `Windows ARM`.
- End-to-end CLI invocation of `node desktop-injector.js --heal --app-path ...` exiting `1` was not run live; only the pure `resolveHealOverrides()` function was exercised in unit tests.

# Risks
- **Subdirectory of real `ClaudeCountUsage`**: The guard checks exact equality against `~/Library/Application Support/ClaudeCountUsage` (after `path.resolve` and `realpath`), not nested subdirectories beneath it.
- **macOS-specific default path**: The real runtime directory check targets `~/Library/Application Support/ClaudeCountUsage` (matching the macOS-only simulation path); Windows `%APPDATA%\ClaudeCountUsage` is not checked because `--app-path` simulation is macOS-only.
- **Caller passing `--app-path` + `--i-know-this-is-real` without `CCU_RUNTIME_DIR`**: Intentionally allowed per spec, falling back to `updater.ccuRoot()`.

# Noticed but not touched
- `tests/heal-simulate.test.js` covers the pure `resolveHealOverrides()` function rather than spawning `desktop-injector.js --heal`; kept consistent with the existing pure-unit-test style in that file.
- `scripts/heal-simulate.js` line 159/189 passes `CCU_RUNTIME_DIR` inside `extraEnv`-overridable `env`, which is harmless because no caller passes an overriding `CCU_RUNTIME_DIR`.

# Suggested next step
- Review and push `fix/heal-app-path-guard` (do not merge until reviewed).
- On macOS, run `node scripts/heal-simulate.js` to execute the real copy-based simulation end-to-end and share the PASS/FAIL table.
