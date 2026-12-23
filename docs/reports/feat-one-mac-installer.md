# feat/one-mac-installer

## Branch
`feat/one-mac-installer`, from `fix/ci-macos-runners` (PR #14). Merge #14 first. Not pushed.

## Summary
A downloaded `install.command` never opens, because browsers remove the permission to run it. The Go installer is now the main Mac download.

- `Claude-Count-Usage-Mac.zip` holds one `Install.app` for Intel and Apple Silicon. It needs no Node.js or Terminal.
- `Claude-Count-Usage-Windows.zip` and `-Windows-ARM.zip` replace the old `ccu-native-*` names. The README calls Windows beta.
- The app says it can take a few minutes, explains the "Claude Safe Storage" question, and asks for permission for itself instead of Terminal.
- The README leads with the app and explains "Open Anyway". It also says the app loses Anthropic's signature and that Cowork does not work.
- The release page tells people which file to download.

## Files changed
`scripts/build-native-installers.sh`, `scripts/verify-release.js`, `cmd/ccu/main.go`, `.github/workflows/release.yml`, tests, `README.md`, `CHANGELOG.md`, `docs/GO-CLI.md`, `docs/RELEASING.md`.

## How verified
- 21 of 21 JavaScript test files, all Go tests (also with the graphical build) and Windows `go vet` passed.
- Trial build in a temporary copy: the app contains both chips, its signature is valid, and both halves start in print-only mode, which changes nothing.

## Not verified
- The app has not installed into a real Claude on any Mac. Test this before the release.
- Intel was checked through Rosetta only. Nothing was run on Windows.

## Risks
- macOS shows a warning until the app is signed with a paid Apple Developer account.
- The README links work only after the next release is published.

## Noticed but not touched
`Mac.installer.zip` and `windows.installer.zip` (the older Node.js apps) are still in the release, because in-app "Download installer manually" uses them. Remove them once the Go app is proven.

## Suggested next step
Test `Install.app` on a Mac that is not your main one.
