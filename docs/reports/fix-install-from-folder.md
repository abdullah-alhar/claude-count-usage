# fix/install-from-folder

## Branch
`fix/install-from-folder`, from `origin/main` (49ba63c). Not pushed.

## Summary
`install.command` in the project folder stopped with "This is the source copy of the script". Commit 2509065 added that stop on purpose, so anyone who cloned the project or downloaded its ZIP could not install.

- `install.command` and `uninstall.command` now use the files in their own folder. Release copies still download the fixed version and check its hash.
- This also replaces `install-v2.command`. It was removed from git on 2026-11-19 (bcfb974) and then ignored by git, so any later local copy cannot be restored from git.

## Files changed
`install.command`, `uninstall.command`, `tests/security.test.js`, `README.md`.

## How verified
All JavaScript and Go tests passed. A new test runs both scripts from a temporary copy, with a stand-in injector, `curl`, `pkill` and `open`. It checks that the right command runs and nothing is downloaded.

## Not verified
Not run against a real Claude Desktop. Tested on an Apple Silicon Mac only.

## Risks
Installing from the folder uses the code as it is, with no signature or hash check. That is right for testing. Other people should use the release command in the README.

## Noticed but not touched
- `install.bat` and `uninstall.bat` still stop with "source copy". Changing them needs a Windows PC.
- `uninstall.command` leaves its temporary folder behind.

## Suggested next step
Double-click `install.command` on this Mac and send the output if it fails.
