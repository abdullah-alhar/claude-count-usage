# fix/ci-macos-runners

## Branch
`fix/ci-macos-runners`, PR #14. 

## Summary
CI #41 failed because GitHub never gave the job an Intel Mac ("not acquired by Runner"). The Apple Silicon Mac failed the same way earlier that day. No test failed.

- CI needs only Linux and Windows now. Mac tests moved to a separate "macOS" workflow, on Intel and Apple Silicon.
- Release asks for both Macs. Each one tests and builds. Linux then signs and publishes the files from a Mac that passed.
- A failed Mac test stops the release. A missing Mac stops it only if both are missing.
- The signing key is no longer used on the machine that runs the build.
- `tests/ci-workflow.test.js` now runs in `npm test`.
- The first Mac run on GitHub found a random failure (broken pipe) in the step that picks a Mac. Fixed.

## Files changed
`.github/workflows/ci.yml`, `macos.yml` (was `macos-arm64.yml`), `release.yml`, `tests/ci-workflow.test.js`, `package.json`, `docs/RELEASING.md`.

## How verified
- 21 of 21 JavaScript test files, all Go tests and `node --check` passed.
- A test runs the "choose a Mac" script with four cases: both passed, one missing, one failed, both missing.
- A full release build in a temporary copy on an Apple Silicon Mac made every file. `verify-release.js` then stopped at the signature, because the trial used a fake one.

## Not verified
The new workflows have not run on GitHub. Signing, artifact upload and publishing were not tested.

## Risks
- When a Mac is missing, the macOS or Release run can still show red, even if the release was published.
- With no Mac at all, a release waits until someone presses "Re-run failed jobs".

## Noticed but not touched
The "Release tags" rule blocks the workflow from creating a tag (HTTP 422). It is a GitHub setting, so the owner has to approve the change. Until then, no release is automatic.

## Suggested next step
Push, check that CI is green, allow new tags in that rule, and merge.
