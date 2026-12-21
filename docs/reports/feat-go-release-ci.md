## Branch
`feat/go-release-ci` · [Draft PR #11](https://github.com/abdullah-alhar/claude-count-usage/pull/11)

## Summary
Bumped the tracker and embedded Go payload to `2.0.2`. Added Go CI, macOS fixture validation, four CLI builds, checksums and license notices. The CLI is ported. Standard installers and scheduled repair still require Node.js. The widget and in-app updater still use JavaScript.

## Files changed
Updated the workflows, release scripts, version files, tests, README, privacy and security policies, and this report. The existing MIT license and 2026 Abdullah Alhar copyright remain current.

## How verified
Local Node tests, 96 JavaScript syntax checks, 14 Go packages and Go vet passed. Verified four checksums, both license notices and a signed update using a disposable key. Tested patching, signing and restoration on a temporary macOS app.

## Not verified
No live Claude lifecycle, Windows hardware test or production publication. [PR checks](https://github.com/abdullah-alhar/claude-count-usage/pull/11/checks) track hosted validation.

## Risks
The signing environment now accepts `main` and `v*` tags. GitHub rejected the Actions tag-creation exception. An admin must create the tag. No release was published.

## Noticed but not touched
Go skips the launch self-test and lacks the JavaScript syntax preflight.

## Suggested next step
After review, green CI and merge, an admin can push `v2.0.2` at the merged commit to trigger publication. For a Node-free installation, migrate the launchers and scheduled repair to Go and validate on disposable Macs and Windows machines.
