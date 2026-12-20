## Branch

`chore/test-isolation` from local `main` at `927d62a`. No merge or push.

## Summary

The checksum test runs a copy of `install.command` in a fresh temporary HOME with TMPDIR and XDG directories underneath it. Mock curl checks the physical download directory and records the destination before cleanup. The test verifies that path and checks that HOME is the fixture’s only entry. The original exit code, checksum message and cleanup assertions remain intact.

Rule 7 now requires HOME isolation. The Windows fixture also redirects HOME, USERPROFILE, TEMP and TMP.

## Files changed

- `tests/security.test.js`
- `AGENTS.md`
- `docs/reports/chore-test-isolation.md`

## How verified

On macOS arm64, all 57 tracked JavaScript files passed `node --check`. Full `npm test` passed with a fresh temporary HOME, isolated TMPDIR and XDG directories, and npm offline. All 15 test scripts ran, including all 13 security tests. Git diff whitespace checks passed.

## Not verified

Windows, Linux and macOS x64 were untested. No real installation or `install-v2.command` run.

## Risks

The assertions cover the download destination and fixture tree. They cannot detect arbitrary writes to unrelated absolute paths elsewhere on the system.

## Noticed but not touched

Xcode printed file-event and cache-directory warnings during verification. The suite still passed.

## Suggested next step

Review the isolation changes and run the Windows fixture in CI.
