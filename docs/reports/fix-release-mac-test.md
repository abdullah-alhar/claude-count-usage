# fix/release-mac-test

## Branch
`fix/release-mac-test`, from `origin/main` (1afe8ec).

## Summary
The 2.0.2 release stopped because one test failed on the Intel Mac. Nothing was published.

`tests/ci-workflow.test.js` starts `bash` with a stand-in `gh`. On that Mac, `bash` loaded the runner's `~/.bashrc`, which put the real `gh` first. The real one exits with 4 when nobody is signed in. The test now starts `bash` with `--noprofile --norc`, as GitHub does.

The earlier explanation in `fix-ci-macos-runners.md` (a broken pipe) was wrong. That change is harmless and stays.

## Files changed
`tests/ci-workflow.test.js`.

## How verified
The failure was reproduced with a `.bashrc` that changes the path: same exit code 4. With the fix, the test passes in the same setup. All JavaScript tests pass.

## Not verified
Not yet run on GitHub's Intel Mac.

## Risks
None for users. Only a test changed.

## Noticed but not touched
Merged pull requests keep their Mac jobs in the queue and can delay a release.

## Suggested next step
Merge. That starts the 2.0.2 release again.
