# fix/payload-high

## Branch
`fix/payload-high`, from `origin/main` (3f46310). Not pushed.

## Summary
Fixes review items 9, 10 and 11.

- 9: debug logs keep the tracker's own fixed messages, error types, codes and HTTP status. Anything built at runtime is still `[redacted]`. Page-script lines were also redacted twice; fixed.
- 10: the download link matches whole words and installers only, so "darwin" no longer counts as Windows.
- 11: the reset notification asks about the account and limit that were maxed, and waits if the reading failed or is old.

## Files changed
`lib/redact.js`, `scripts/build-log-labels.js` (new), `bg-components/utils.js`, `bg-components/update-check.js`, `content-components/content_utils.js`, `background.js`, `wrapper-runtime.js`, their `payload/files` copies, `tests/high-fixes.test.js` (new), `package.json`.

## How verified
`npm test` (includes 4 new tests), `go vet`, `go test` (all packages) and `node --check`: all passed.

## Not verified
Not run inside Claude Desktop. No screenshots or visual diff: nothing visible on screen changed.

## Risks
- After changing a log message, run `node scripts/build-log-labels.js`; a test fails if you forget.
- Messages with values inside them (for example a conversation id) stay `[redacted]`.
- Reset entries saved by the old version are treated as session limits.

## Noticed but not touched
`pickDownloadUrl` now returns the release page when a release has no file named "installer".

## Suggested next step
Turn on debug logs in Claude and check they are readable. Then merge with `fix/installer-high`.
