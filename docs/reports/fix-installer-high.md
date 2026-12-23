# fix/installer-high

## Branch
`fix/installer-high`, from `origin/main` (3f46310). Not pushed.

## Summary
Fixes review items 4, 5, 6, 7 and 12. Item 8 needs an action from the owner (see below).

- 4: the Go installer has no limit on total download time now. It stops only after 30 seconds of silence, and streams to disk.
- 5: on Windows only processes with `resources\app.asar` beside them are closed, so Claude Code is left running.
- 6: `install.bat` no longer deletes `Claude-*.zip` / `.msix` from the temp folder.
- 7: the scripts in the repo are now marked templates and say where to download. Release builds fill in version and hash.
- 12: uninstall downloads and verifies official Claude first, then swaps it in. If the download fails, nothing changes.

## Files changed
`desktop-injector.js`, `payload/files/desktop-injector.js`, `internal/app/actions.go` and test, `internal/platform/platform.go`, `internal/platform/download_test.go`, `install.*`, `uninstall.*`, `tests/security.test.js`, `README.md`.

## How verified
`npm test`, `go test` (all packages), `go vet` (macOS and Windows targets), `node --check`, `bash -n`, and `scripts/build-package.js` on a temp copy. All passed.
One Go test expected the old "app already exists" refusal. It now checks the swap.

## Not verified
No installer or uninstaller was run. Nothing was run on Windows: the new PowerShell commands (close, restore) are untested. Real Claude download and swap untested on macOS.

## Risks
- Uninstall now needs internet.
- Windows: if any Anthropic package is already installed, it is kept and only the patched copy is removed. Old desktop shortcuts may point to the removed copy.
- Windows heal still treats a running Claude Code as Claude running (it waits; it kills nothing).

## Noticed but not touched
Critical items 1-3 (skipped on request). `uninstall.command` still leaves its temp folder. `unpatch` still leaves an ad-hoc signature.

## Item 8 (owner action)
The Release workflow fails at tag creation (HTTP 422): the "Release tags" ruleset blocks the workflow token from creating `v*` tags. After merging both fix branches, create the tag yourself:

    git fetch origin && git tag v2.0.2 origin/main && git push origin v2.0.2

The tag push starts the Release workflow. This publishes a release.

## Suggested next step
Test uninstall and install on a spare Mac and Windows machine, then merge and tag.
