## Branch
`feat/go-release-ci` · [Draft PR #11](https://github.com/abdullah-alhar/claude-count-usage/pull/11) · `2.0.2`

## Summary
Combined the native Go work with the release branch. The four native installer previews and standalone CLIs support installation and scheduled repair without external Node.js. Existing installers remain available. The widget and in-app updates still run in JavaScript.

## Files changed
Updated the Go CLI, scheduler, macOS launch check, updater, tests, version files, packaging, documentation and policies. Updated checkout, setup-go and setup-node in CI and release workflows to address GitHub’s Node 20 warnings.

## How verified
Local Node tests, 96 JavaScript syntax checks, 14 Go packages, GUI tests and Go vet passed. Verified both Mac signatures, eight checksums and matching CLI bytes in all four ZIPs. Rehearsed a signed `2.0.2` update with a disposable key. [Hosted checks](https://github.com/abdullah-alhar/claude-count-usage/pull/11/checks) passed on Apple Silicon, Intel Mac, Windows and Linux.

## Not verified
No live Claude installation, launch, scheduled repair or removal on macOS or Windows. No production signing or publication.

## Risks
The Mac previews are ad-hoc signed and the Windows previews are unsigned. Existing Node repair agents require re-registration to switch to Go.

## Noticed but not touched
The repository still requires an admin to create version tags.

## Suggested next step
Validate the native previews on disposable machines before making them the default. After review and merge, an admin can push `v2.0.2` at the merged commit to trigger publication.
