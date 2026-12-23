# feat/hover-tips

## Branch
`feat/hover-tips`, from `origin/main` (3f46310). Not pushed.

## Summary
Pointing at a usage bar, the PEAK badge or a button now shows a hover card.

- Bars: percent, used and total tokens, and reset time. Token numbers are estimates, because Claude only reports a percentage. The card says so. Where no estimate exists, it shows used and left percent.
- PEAK: what it means, what it affects, start and end in the user's own time, and time left.
- Refresh, Settings and the arrow: what each one does.

It works in all three placements, by mouse and by keyboard (Tab, Escape closes). The normal look is unchanged.

## Files changed
`content-components/usage_chip.js` and its `payload/files` copy, `tests/severity.test.js`, `tests/fixtures/counter.html`.

## How verified
- `npm test`, `go vet`, `go test`, `node --check`: passed.
- Visual diff against `reference/` (limit 0.5%): glance-strip 0.06% PASS, placements 0.05% PASS, settings 0.05% PASS.
- Chromium test page, all three placements: each card opens, stays inside the window, does not cover the counter, and closes on leave. Expand/collapse and settings work. The counter covers no page buttons.
- Before/after: `docs/reports/hover-tips/`.
- One old test expected a native `title` on the percent. That note is now in the card, so the test was changed.

## Not verified
Not run inside the real Claude Desktop, or on Windows.

## Risks
- The token estimates can be far from the real limits.
- While open, a card briefly covers what is next to the counter. Clicks pass through it.
- Card text is English only, like the rest of the counter.

## Noticed but not touched
In the header placement, pressing the arrow can move the counter to the message box, where it stays. `main` does the same. Likely cause: the open panel's height is counted as the header's height.

## Suggested next step
Fix the header jump on its own branch.
