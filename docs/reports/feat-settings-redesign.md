# feat/settings-redesign

## Branch
`feat/settings-redesign`, from `fix/plan-detection` (PR #15). Merge #15 first.

## Summary
The owner approved the design from a picture.

- Main page: rows in groups, with a short explanation where needed.
- More options: Updates, Language and Help. Buttons are the same size and nothing is cut off.
- One "Copy report" button copies logs, network and layout details together. The other debug tools are under Advanced.
- New labels on this page are translated into all 10 languages.

## Files changed
`content-components/usage_chip.js`, `content-components/settings_card.js`, `shared/localization.js` (and its twin), `lib/redact.js`, `payload/files`, `reference/` (approved change), tests, `scripts/ui-check.mjs`, `CHANGELOG.md`.

## How verified
- All 20 JavaScript test files in `npm test`, all Go tests and `node --check` passed.
- `ui-check`: 460 passed, 0 failed, with new checks for the report, Advanced and cut-off text. `visual-diff`: 0.00% on the counter and placements against the old reference. The settings reference was then rebuilt.
- The UI scripts ran in the installed Google Chrome (headless).
- Pictures: `docs/reports/settings-redesign/`.

## Not verified
Not run in the real Claude. Native speakers have not checked the translations.

## Risks
"Private data is removed" relies on the existing log redaction.

## Noticed but not touched
- The main settings page, counter and hover cards are still English only.
- `createUsageSection` in `settings_card.js` is not shown anywhere. Only tests use it.
- The advanced button names are English only, as before.

## Suggested next step
Merge after #15.
