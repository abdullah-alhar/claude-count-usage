# fix/plan-detection

## Branch
`fix/plan-detection`, from `origin/main` (49ba63c). Not pushed.

## Summary
A Pro account saw "of about 250,000 tokens". That number is the Free estimate (375,000) divided by the peak factor (1.5), so the account was being read as Free.

- The plan was saved for 24 hours. A saved Free plan is now rechecked after 15 minutes, and at once if an older version saved it. Paid plans still last 24 hours.
- Refresh always rechecks the plan. If a recheck fails, the last known plan is kept.
- Token totals for limits are removed, because they were guesses. The card shows the plan, percent used and percent left. The owner approved this design change.

## Files changed
`bg-components/claude-api.js`, `bg-components/utils.js`, `background.js`, `shared/` (and the generated `content-components/` twins), `content-components/usage_chip.js`, `content-components/usage_ui.js`, `payload/files`, tests, `AGENTS.md` (rules 4 and 5), `README.md`, `CHANGELOG.md`, `docs/ROADMAP.md`.

## How verified
- 21 of 21 JavaScript test files, all Go tests and `node --check` passed. New tests cover upgrade, forced recheck and failed recheck.
- `ui-check`: 388 passed, 0 failed. `visual-diff`: 0.00% on all three screens.
- The UI scripts ran in the installed Google Chrome (headless), because the Playwright browser download stalled.
- Before and after pictures: `docs/reports/plan-detection/`.

## Not verified
Not run on a real Pro account or in Claude Desktop. The saved plan is the likely cause, not a proven one. If the card still says "Free plan" on Pro after Refresh, Claude has changed how it reports the plan.

## Risks
- Free accounts make one extra small request every 15 minutes.
- An upgrade from Pro to Max can take up to 24 hours to show, unless Refresh is pressed.

## Noticed but not touched
- `WARNING.MESSAGES_LEFT` in `bg-components/utils.js` may be unused.
- `tests/ci-workflow.test.js` is not part of `npm test`.

## Suggested next step
Load this branch, press Refresh on a Pro account, and check that the card says "Pro plan".
