## Branch
`feat/go-release-ci` from `main` at `6b8c06b`.

## Summary
Added macOS bundle validation, Go CI and four CLI downloads with SHA-256 checksums. After CI passes on `main`, the workflow creates a missing tag for a newer stable version, verifies the signed update and uploaded assets, and publishes it as latest. It skips published versions and downgrades.

The repository remains at `2.0.1`. No push, merge, tag or release was made.

## Files changed
- `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `package.json`
- `scripts/build-go-release.sh`, `scripts/release-plan.js`, `scripts/verify-release.js`
- `tests/release-plan.test.js`, `cmd/genpayload/main_test.go`, `internal/payloadgen/generate_test.go`, `internal/app/bundle_darwin_test.go`
- `README.md`, `docs/reports/feat-go-release-ci.md`

## How verified
- Passed `npm test`, all 14 Go packages, Go vet, syntax checks for 96 JavaScript files, workflow YAML parsing and Bash syntax checks.
- On macOS arm64, patched a temporary app, detected a stale plist hash, verified ad-hoc signing and static heal checks, and restored the original archive byte for byte.
- Rehearsed `2.0.1` to `2.0.2` in a temporary copy with a disposable signing key. Verified the update installed and all four binary checksums matched. Simulated tag creation, draft retry, duplicate suppression, tag conflict and lookup failure.

## Not verified
No live Claude install, launch, repair, LaunchAgent registration or uninstall. No Intel Mac or Windows hardware runs, hosted CI, production signing or GitHub publication. CI runs the full Go suite on macOS and Linux, with native build and payload tests on Windows.

## Risks
The release environment must allow `main`, provide `CCU_RELEASE_PRIVATE_KEY` and permit tag creation and publication. Existing clients with update support can discover the release and confirm installation. Older clients may need a manual installer. The standalone CLI updates separately.

## Noticed but not touched
Go still skips the live launch self-test, checks JavaScript readability only and uses Node for scheduled self-heal.

## Suggested next step
Review the branch and confirm release permissions before merging. Validate the live lifecycle on disposable Macs before replacing the Node installer. For the next stable release, run `npm run set-version -- 2.0.2` and include all three version files in the change to `main`.
