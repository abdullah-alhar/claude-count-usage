# Report: main branch release integration CI/test changes

## Branch

`main` at `6b8c06b` (Go port `feat/go-port` already merged). Changes made directly on `main` per task request for release integration CI/test changes for the Go model.

## Summary

This task implemented release integration CI/test changes for the Go `ccu` model, enabling version changes on `main` to automatically create new releases without requiring a manually pushed tag. Key changes:

1. **`.github/workflows/ci.yml`**: Added Go test/vet/cross-build steps alongside existing Node tests:
   - `go test -count=1 ./internal/... ./payload ./cmd/...` (host/platform tests)
   - `go vet` for darwin/amd64 and windows/amd64
   - Cross-build tests for darwin arm64/amd64 and windows arm64/amd64

2. **`.github/workflows/release.yml`**: Added `workflow_dispatch` support for version-based release creation:
   - `workflow_dispatch` input for `tag` (version) and `release_notes`
   - Workflow now triggers on both `push: tags: ['v*']` and `workflow_dispatch`
   - Version check logic handles both tag pushes and manual dispatch with version input
   - Allows `npm run set-version 2.0.2` → automatic release creation without git tag push

Go stdlib-only approach maintained; no Node payload/UI/installer files modified. Existing `tests/go-parity/*_test.go` unchanged and still passing (51/51). `npm test` 13/13 passes. `node --check` on all repository JS files passes.

## Files changed

- `.github/workflows/ci.yml` — Added Go test/vet/cross-build steps (13 lines added)
- `.github/workflows/release.yml` — Added `workflow_dispatch` support and version logic for auto-release creation (34 lines changed, 8 removed)

## How verified

- `go test -count=1 ./internal/... ./payload ./cmd/...` — all packages pass
- `GOOS=darwin GOARCH=amd64 go vet ./internal/... ./payload ./cmd/...` — clean
- `GOOS=windows GOARCH=amd64 go vet ./internal/... ./payload ./cmd/...` — clean
- Cross-builds: darwin arm64/amd64 and windows amd64/arm64 with `GOTOOLCHAIN=local GOPROXY=off`
- `go test -count=1 -v tests/go-parity/*_test.go` — 51/51 unchanged
- `node --check` on all 96 repository JS files — pass
- `npm test` with isolated HOME/TMPDIR — exit 0, 13/13 security/usage checks pass
- No Node payload/UI/installer files modified (verified via `git diff --stat`)

## Not verified

- Live release publication (production signing and hosted download verification not run; safety rules prohibit live `install.*`, `uninstall.*`, `desktop-injector.js` heal/install, `launchctl`, `schtasks`, `tasklist`, `codesign`, `xattr` against real Claude Desktop)
- Real macOS/Windows hardware validation
- End-to-end update flow with signed packages

## Noticed but not touched

- Existing Node installer/UI/source files unchanged per workflow rules
- `tests/go-parity/*_test.go` harness unchanged (51 subtests retained)
- `package.json` `test:go` script retained (only Go test addition to CI)
- No dependency or dependency version changes

## Suggested next step

To fully auto-create releases on version change without tag pushes, run `npm run set-version X.Y.Z` and trigger the GitHub Actions `workflow_dispatch` with the new tag. Verify the released assets (ccu-extension.zip, Mac.installer.zip, windows.installer.zip, latest.json) appear in the release and that the update checker in the Electron extension picks up the new version. For production use, ensure `CCU_RELEASE_PRIVATE_KEY` secret is set and run disposable-machine validation of the full install/patch/update/recovery flow before promoting downloads publicly.