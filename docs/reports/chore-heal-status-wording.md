## Branch

`chore/heal-status-wording` from clean `main` at `4c64462`. No merge or push.

## Summary

On macOS, `--heal-status` now says “Self-heal is not enabled.” when the plist, loaded job and agent directory are all absent. A loaded job, existing plist or partial installation still triggers missing-file errors.

## Files changed

`heal/status.js`, `tests/heal-status.test.js`, `docs/reports/chore-heal-status-wording.md`.

## How verified

All 58 JavaScript syntax checks and 16 test scripts passed on macOS arm64, including 11 status tests. Full `npm test` used fresh HOME and TMPDIR. The isolated security test matched `12f655b`. Before and after listings of ClaudeCountUsage and LaunchAgents were identical. No UI changed.

## Not verified

The disabled state was tested on fixtures. Real update recovery, live 70/90 colors, macOS x64 and Windows x64/ARM remain unverified.

## Risks

A fully purged installation looks like one that was never enabled. Both now receive the same message.

## Noticed but not touched

The installed PEAK badge uses weekdays from 12:00 to 18:00 UTC, or 5:30 PM to 11:30 PM in Sri Lanka. Sunday is excluded. A source comment says 13:00 to 19:00 GMT, which disagrees with the executable code. The badge also requires a session percentage, the badge setting on and no extra-credit spending.

## Suggested next step

Proceed to `feat/doctor`. The supplied logs show successful already-patched checks and codesign exit 0. Recovery after an actual update still needs evidence.

## Steps for the user

Keep the working agent enabled. No reinstall is needed. To check PEAK, look on Monday, December 21, at 6 PM Sri Lanka time with the badge setting on, a numeric session percentage and no extra-credit spending.

To merge after review, run the following from Terminal.

```sh
cd ~/Documents/claude-count-usage
git switch main
git merge --no-ff --no-edit chore/heal-status-wording
git status --short
```

Expect a merge followed by empty status output.
