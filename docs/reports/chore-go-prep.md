## Branch

`chore/go-prep` from `main` at `4c64462`.

## Summary

Added a test-only Go comparison harness, synthetic ASAR fixtures, a Node reference reader and a phased port plan. No new dependencies or production installer changes.

## Files changed

`docs/GO-PREP.md`, `tests/go-parity/asar_test.go`, `tests/go-parity/reference.js` and this report.

## How verified

Go 1.27 on macOS arm64 passed 11 offline comparisons. Six valid inputs matched header bytes, data offsets and SHA-256. Both readers rejected five invalid inputs. All 59 JavaScript syntax checks and 16 npm test scripts passed with temporary HOME and TMPDIR. Both real directory listings remained unchanged.

## Not verified

Full archive rewriting, signing, live update recovery, macOS x64 and Windows x64/ARM remain unverified.

## Risks

Header parity alone cannot establish full installer parity.

## Noticed but not touched

The wording and doctor branches remain separate from local main.

## Suggested next step

Keep Node until a real update recovery and about a week of stability are confirmed. Then start the production Go port with ASAR and integrity.

## Steps for the user

No installation is needed. The offline comparison command and acceptance criteria are in `docs/GO-PREP.md`.
