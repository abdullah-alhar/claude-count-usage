# feat/hover-tips

## Branch
`feat/hover-tips`, from `origin/main` (3f46310). Not pushed.

## Summary
The counter, hover cards and settings were redesigned to look like part of Claude. The owner asked for this, so it replaces the old v2 design, and `reference/*.html` now holds the new one.

- Look: no dark blue card. Font and text color come from Claude, so light and dark mode both work. One clay color for bars; yellow at 70% and red at 90%.
- Hover cards: bars show percent, estimated tokens and reset time. Peak shows what it means and when it ends. Buttons say what they do.
- The expand arrow is gone. Its details are in the hover cards. This also removes the bug where the header counter jumped to the message box.
- No reading yet: a short sentence instead of coloured dashes.
- Settings: stays still while Claude updates or while scrolling. "More options" no longer flashes unstyled or changes the panel size.
- Header: the counter now goes to the header when there is room. It judged the space by the size of the old layout.
- Google Fonts are no longer requested. README and PRIVACY updated.

## Files changed
`content-components/usage_chip.js`, `settings_card.js`, `usage_ui.js` and their `payload/files` copies, `reference/*.html`, `scripts/build-counter.mjs`, `tests/severity.test.js`, `tests/fixtures/counter.html`, `README.md`, `PRIVACY.md`.

## How verified
- `npm test`, `go vet`, `go test`: passed.
- 388 browser checks, 0 failures: 4 window sizes, dark and light, all placements. They cover position, overlap with Claude's buttons, settings staying still, switches, Escape and page errors.
- Visual diff: glance-strip, placements, settings all 0.00%. The references were made from this build, so this only guards against later changes.
- Pictures: `docs/reports/hover-tips/`.

## Not verified
Not run inside the real Claude Desktop, or on Windows. The test page only imitates Claude, and its greys were judged by eye from a screenshot.

## Risks
- Token numbers are estimates and can be far from the real limits.
- If the header has too little room, the counter still uses the message box.
- Counter and card text is English only.

## Noticed but not touched
- `AGENTS.md` still describes the old design (expand arrow, old colors, Google fonts). It conflicts with this branch.
- `tracker-styles.css` holds old settings styles that nothing seems to use.

## Suggested next step
Try it in the real app, then update `AGENTS.md`.
