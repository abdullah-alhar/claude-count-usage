## Branch

`chore/go-asar-integrity-tests` from clean `main` at `5d85c82`. Test commit `cf34b8e`. No merge or push.

## Summary

Expanded the Go comparison suite from **11 to 38 passing cases**. Go matched the complete bytes of a synthetic archive repacked by Node. A second Node pass left it unchanged. No production code or dependencies changed.

## Files changed

Under `tests/go-parity/`, updated `asar_test.go` and `reference.js`, and added `entries_test.go` and `integrity_test.go`. Updated `docs/GO-PREP.md` and added this report.

## How verified

| Comparison | Passed |
|---|---:|
| ASAR headers and alignment | 11/11 |
| Patch marker states, offsets and size limits | 12/12 |
| Repacked bytes, digest, nested and unpacked files, repeat patch | 4/4 |
| Integrity table ordering and overrides | 9/9 |
| Header hash coverage | 2/2 |

Go 1.27 on macOS arm64 passed offline tests, vet and formatting checks. All 60 JavaScript syntax checks and 17 npm test scripts passed with temporary HOME and TMPDIR. The isolated security fixture matched `12f655b`. Real ClaudeCountUsage and LaunchAgents listings were identical before and after npm test. No UI changed.

## Not verified

Real auto-update recovery, signing, macOS x64 and Windows x64/ARM remain unverified.

## Risks

The Go fixture reuses Node’s generated JavaScript bootstrap bytes. The byte match covers one deterministic archive layout. General repacking and independent bootstrap generation still need verification.

## Noticed but not touched

Xcode emitted cache and file-event warnings during the passing checks.

## Suggested next step

Add existing-wrapper and multi-chunk archive fixtures. Keep Node in production pending real update recovery and about a week of stability.

## Steps for the user

No installation or restart is needed. After review, merge with these commands.

```sh
cd ~/Documents/claude-count-usage
git switch main
git merge --no-ff --no-edit chore/go-asar-integrity-tests
git status --short
```

Expect a successful merge and empty status output.
