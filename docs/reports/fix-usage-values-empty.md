## Branch

`fix/usage-values-empty` from `main` at `4c64462`, fix `bbc5d6e`.

## Summary

An empty success could erase the last paid reading. A partial response could block stream fallback. Each meter now keeps the newest usable reading for that organization, dims cached values and shows their time. Paid gaps use the existing retry backoff. Layout diagnostics include response category, meter sources and retry count.

## Files changed

Claude API, shared and generated data classes, usage chip, usage UI, layout diagnostics, three test files, this report and [before](usage-values-empty/before.png) and [after](usage-values-empty/after.png) screenshots.

## How verified

58 syntax checks and 16 test scripts passed under temporary HOME and TMPDIR. Browser fixtures exercised settings, refresh and expansion in all placements. Visual differences passed the 0.5% limit for glance strip (156 pixels, 0.06%), placements (104, 0.05%) and settings (134, 0.05%).

## Not verified

Live Claude behavior, actual toolbar overlap and live 70/90 colors remain unverified.

## Risks

Cached readings can lag. Without a reset timestamp, retention is capped at five hours or seven days. A first-ever missing reading still shows a dash.

## Noticed but not touched

The real cause on your account needs a diagnostic capture. No installer or scheduler changes.

## Suggested next step

Test after a normal message and a refresh. If a meter goes blank, copy layout diagnostics from Advanced and review before sharing.

## Steps for the user

After merging the fix, quit Claude with Cmd+Q. Back up the user directory, then copy and compare the six payload files from main. Relaunch Claude and check all placements. No re-patch is needed.
