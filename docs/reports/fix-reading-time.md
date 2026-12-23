# fix/reading-time

## Branch
`fix/reading-time`, from `origin/main` (7c2b3b6).

## Summary
The second 2.0.2 release attempt stopped on a different test on the Intel Mac. Nothing was published.

The app read the clock twice for one usage reading: once for the reading and once when saving it. On a slow machine these differed by 1 ms, and a test expects them to match. The saved copy now uses the time of the reading.

## Files changed
`bg-components/claude-api.js` and its `payload/files` copy.

## How verified
- With a clock that moves on every read, the old code fails with the same message as GitHub, and the new code passes.
- Every JavaScript test file ran 25 times under load: 525 runs, 0 failures.
- All 21 files also passed with the moving clock and a `.bashrc` that changes the path (the first Intel failure).
- All Go tests passed.

## Not verified
Not yet run on GitHub's Intel Mac.

## Risks
Very low. A saved reading's time changes by a millisecond or so.

## Noticed but not touched
`npm test` stops at the first failing file, so one failure can hide another.

## Suggested next step
Merge. That starts the 2.0.2 release again.
