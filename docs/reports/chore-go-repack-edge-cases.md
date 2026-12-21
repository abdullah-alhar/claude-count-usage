## Branch

`chore/go-repack-edge-cases` from `main` at `fd9ab8b`. Test commit `9dd243e`. No merge or push.

## Summary

Completed the test-only Go and Node ASAR repacking edge cases. The comparison suite grew from **38 to 51 passing subtests**: six new synthetic file-layout cases and seven upgrade-path cases. No production code, installer behavior or dependencies changed.

The layout cases cover empty-file, below-chunk, exact-chunk, above-chunk, two-chunks and third-chunk entries around the 4 MiB read/write chunk size. Each compares the complete archive bytes, header digest and offsets, checks patterned bytes around 4 MiB boundaries, verifies `executable: true` metadata on the keep entry, and confirms the following `index.js` entry remains intact.

The upgrade cases verify zero rewrites for `payload-only` and `earlier-bootstrap`, and one rewrite for `legacy-main`, `changed-wrapper`, `stale-marker`, `invalid-marker` and `missing-marker`. Every case also asserts a stable repeat pass, an intact original backup and an untouched unpacked sidecar. All fixtures remain synthetic, use a temporary home/directory, freeze the marker timestamp, run in heal mode and inject a not-running process check.

## Files changed

- `tests/go-parity/reference.js` — completed handoff synthetic repack fixtures, preserved from Codex.
- `tests/go-parity/repack_test.go` — added independent Go archive builders and both new comparison groups.
- `tests/go-parity/entries_test.go` — added `executable` to the parsed header entry struct.
- `docs/GO-PREP.md` — updated expected subtest count, groups, coverage and limits.
- `docs/reports/chore-go-repack-edge-cases.md` — replaced the handoff with this final report.

## How verified

| Comparison | Passed |
|---|---:|
| ASAR headers and alignment | 11/11 |
| Patch marker states, offsets and size limits | 12/12 |
| Repacked bytes, digest, nested and unpacked files, repeat patch | 4/4 |
| Integrity table ordering and overrides | 9/9 |
| Header hash coverage | 2/2 |
| Repack file layouts and 4 MiB boundaries | 6/6 |
| Repack upgrade paths, rewrites and side effects | 7/7 |
| **Total** | **51/51** |

Go 1.27.0 on macOS arm64 passed `gofmt`, offline `go test` with temporary `HOME` and `TMPDIR`, and `go vet tests/go-parity/*_test.go`. All 62 JavaScript files passed `node --check`. All 17 `npm test` scripts passed with temporary `HOME` and `TMPDIR`, and the real `ClaudeCountUsage` and `LaunchAgents` listings were identical before and after the test run. No UI changed.

## Not verified

Real Claude Desktop testing, auto-update recovery, signing, macOS x64 and Windows x64/ARM remain unverified. Bootstrap generation is not independently implemented; Go still reuses Node's generated wrapper bytes as opaque input. No live installer, scheduler or LaunchAgent was run.

## Risks

These fixtures do not establish parity for every malformed archive, arbitrary repacking or a live Claude installation. The existing and new repack cases intentionally call Node's `patchAsar` only on named synthetic fixtures with fixed options and temporary directories. Keep the Node installer in production until real macOS update recovery and about a week of stable Node operation are confirmed.

## Noticed but not touched

The existing Go comparison reuses Node's generated bootstrap and does not independently verify bootstrap generation. Production Go packages and the release installer remain unchanged as planned.

## Suggested next step

Review and merge this branch. After Abdullah confirms real macOS update recovery and about a week of Node stability, start the port sequence in `docs/GO-PREP.md` with `internal/asar` and `internal/integrity`, keeping the Node installer until byte comparisons and a real Go macOS heal pass.
