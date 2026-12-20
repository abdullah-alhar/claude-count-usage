Branch state: `fix/heal-runtime-guard-subdirs` (branched from `main` at `88d7800`, where `feat/ui-severity-colors` is merged; working tree was clean at start; not pushed, not merged).

# Branch
`fix/heal-runtime-guard-subdirs`

# Summary
Hardened `resolveHealOverrides()` in `desktop-injector.js` to refuse `CCU_RUNTIME_DIR` when it equals, is nested inside, or is a parent directory containing the real `~/Library/Application Support/ClaudeCountUsage` folder (using segment-by-segment, case-insensitive comparison after `path.resolve` and `realpath`). No payload/UI files and no `install.*`/`uninstall.*` scripts were touched.

1. Added `isSameOrNestedPath(a, b)` in `desktop-injector.js`:
   - Resolves both paths with `path.resolve`, lowercases, splits by `path.sep`, drops empty segments, and returns `true` when one segment list is equal to or a prefix of the other.
   - Compares by segments (not string prefix), so sibling directories like `ClaudeCountUsage.backup-123` are allowed.
   - Checks all combinations of `[resolvedRuntimeDir, canonicalRuntimeDir]` against `[realRuntimeDir, canonicalRealRuntimeDir]` (after `safeRealpath()`).
   - Refuses with `ok: false` and a clear error message naming `ClaudeCountUsage` and `--i-know-this-is-real` unless `allowReal` (`--i-know-this-is-real`) is true.
   - Behavior without `--app-path` is unchanged.
2. Extended `tests/heal-simulate.test.js`:
   - Refused: real folder, trailing slash, case variants, subfolder (`tmp`, `backup`, trailing slash), nested subfolder (`backup/nested/dir`), symlink to real folder, symlink into subfolder, parent folder (`~/Library/Application Support` with/without trailing slash), and home dir.
   - Allowed: sibling `ClaudeCountUsage.backup-123` and `scripts/heal-simulate.js` temp dir layout (`<tmpdir>/ccu-heal-sim-example/runtime-normal`).
   - Override: `--i-know-this-is-real` allows missing, real, subfolder, parent, and symlink-to-subfolder paths.

# Files changed
- `desktop-injector.js`
- `tests/heal-simulate.test.js`
- `docs/reports/fix-heal-runtime-guard-subdirs.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 13 test scripts passed (including `tests/heal-simulate.test.js` 7/7, `tests/heal-check.test.js` 16/16, `tests/security.test.js` 13/13).
- Visual-diff checks (`scripts/visual-diff.mjs`): not run because no UI files were changed.

# Not verified
- `scripts/heal-simulate.js`, `install.*`, `uninstall.*`, and real `desktop-injector.js --heal` were NOT run (per task rules and AGENTS.md rule 4).
- Live OS/architecture matrices not tested: `macOS arm64`, `macOS x64`, `Windows x64`, `Windows ARM`.
- End-to-end CLI invocation with non-existent paths under a symlinked parent directory was not run live (only full-path `realpath` mocks were tested).

# Risks
- **Non-existent subfolder under an existing symlink**: If a user passes `<symlink-to-real-ccu>/does-not-exist-yet`, `fs.realpathSync` throws `ENOENT` and `safeRealpath()` falls back to the unresolved path string, so a symlink target whose leaf directory does not yet exist would not resolve to the real folder.
- **Filesystem root**: `isSameOrNestedPath('/', realRuntimeDir)` returns `true` (correctly refusing `/` as a parent of `ClaudeCountUsage`).
- **macOS-only default path**: The guard checks `~/Library/Application Support/ClaudeCountUsage`, matching the macOS-only simulation path.

# Noticed but not touched
- `isSameOrNestedPath` uses `path.sep`, which matches the host OS separator in both production and unit tests.
- `resolveHealOverrides()` returns `runtimeDir = resolvedRuntimeDir` (not `canonicalRuntimeDir`); kept unchanged since `path.resolve` preserves existing caller behavior.

# Suggested next step
- Review and push `fix/heal-runtime-guard-subdirs` (do not merge until reviewed).
- On macOS, run `node scripts/heal-simulate.js` when ready to validate the full copy-based simulation end-to-end.
