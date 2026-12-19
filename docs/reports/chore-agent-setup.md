# Report: chore/agent-setup

## Branch
`chore/agent-setup` (branched from `main` at `679ca2f`, tag `v2.0.1`). Not pushed, not merged.

## Summary
- Verified the working tree on `main` was clean and created branch `chore/agent-setup`.
- Found an existing `AGENTS.md` on `main` containing "Usage Counter v2: implementation rules". Stopped and asked how to proceed; merged the 10 workflow rules above the existing v2 section, then applied the 3 requested reconciliation edits (precedence line at top, devDependencies exception in rule 6, visual-diff requirement in rule 7) and committed as `docs: reconcile workflow and v2 rules in AGENTS.md` (`7724831`).
- Created `docs/PLAN.md` (`ea3b56b`), `docs/UI-AUDIT.md` (`deedd14`), and `docs/BASELINE.md` (`5de23fa`) as separate commits.
- No feature, bug-fix, installer, or payload code was modified.
- Wrote this report to `docs/reports/chore-agent-setup.md` (uncommitted per Step 6 instructions).

## Files changed
Committed (4 separate commits):
- `AGENTS.md` — `7724831` `docs: reconcile workflow and v2 rules in AGENTS.md`
- `docs/PLAN.md` — `ea3b56b` `docs: add roadmap plan`
- `docs/UI-AUDIT.md` — `deedd14` `docs: add UI audit observations`
- `docs/BASELINE.md` — `5de23fa` `docs: add baseline checks and UI mount inventory`

Uncommitted:
- `docs/reports/chore-agent-setup.md` (this report)

## How verified
- `git status` and `git branch -a` before starting: `main` clean at `679ca2f` (`v2.0.1`).
- `node -v`: `v24.12.0`.
- `node --check` on all 44 `.js` files (excluding `node_modules/` and `.git/`): **44 passed, 0 failed**.
- `npm test` (checked `tests/` first to confirm no real Claude Desktop path is patched): all 7 scripts passed (exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/security.test.js`: 13 passed, 0 failed
- Read-only code inspection of `content-components/usage_ui.js`, `usage_chip.js`, `length_ui.js`, `settings_card.js`, `content_utils.js`, `tracker-styles.css`, and `manifest_electron.json` to document exact mount points, selectors, fallbacks, and UI-audit locations.
- `git diff AGENTS.md` confirmed only the requested additions were made to `AGENTS.md` and the v2 section was untouched.

## Not verified
- Live Claude Desktop runtime behavior on macOS or Windows (x64 / ARM).
- Live DOM inspection to confirm why `Length | Cost | Cached for` is absent in the screenshots or to identify the stray dark bottom-right rectangle.
- Visual-diff checks (`scripts/visual-diff.mjs`) were not run because this task made no UI changes.
- `.mjs` files (`scripts/build-counter.mjs`, `scripts/visual-diff.mjs`) were not included in the `.js` `node --check` sweep.
- Contents of `.gitattributes`, `build-activity.log`, `craft.json`, `feed.json`, `usage.json`, `v1.8.1-verification.txt`, `checks/`, `inbox/`, and `investigation.cany/` were not inspected (marked `UNKNOWN` in `docs/BASELINE.md`).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.

## Risks
- `docs/UI-AUDIT.md` items 5 and 6 conflict with the existing `Usage Counter v2: implementation rules` in `AGENTS.md` (`session #E8875F · weekly #7FA3FF`, `Inter`/`JetBrains Mono`, `reference/*.html`). Per the new precedence line in `AGENTS.md`, the v2 rules win for UI look/placement, so `feat/ui-unify` should wait for explicit reviewer resolution before changing colors, fonts, or bar widths.
- `docs/reports/chore-agent-setup.md` is currently untracked in the working tree because Step 6 asked to commit only `AGENTS.md`, `docs/PLAN.md`, `docs/UI-AUDIT.md`, and `docs/BASELINE.md`.

## Noticed but not touched
- `content-components/usage_ui.js` still defines `class UsageSection` (lines 29–310) using the legacy 70%/90% `getSeverityColor()` helper (`#2c84db` / `#dd6b0a` / `#de2929`), but `UsageUI.init()` instantiates `UsageChip` instead (`usage_ui.js:399`).
- `UsageChip.mount('header')` (`content-components/usage_chip.js:329-360`) sets `position:fixed` and appends to `document.body`; its `counterObstacles()` check omits chat text and non-button header elements, and if no collision-free slot fits, the default `inset-block-start:8px;inset-inline-end:56px` remains.
- `content-components/usage_chip.js` does not include `getSeverityColor()` — it hardcodes `#E8875F` (Session) and `#7FA3FF` (Weekly), matching `AGENTS.md` v2 tokens.
- `content-components/length_ui.js` only gets a `titleArea` anchor on `desktopChat`, `chat`, and `incognitoConversation` layouts (`content_utils.js:1179, 1244, 1300`).
- Top-level repo contains several untracked-looking/artifact files tracked on `main` (`build-activity.log`, `craft.json`, `feed.json`, `usage.json`, `investigation.cany/`, `inbox/`, `checks/`).
- `tests/usage-notice.test.js` and `tests/settings-and-coldstart.test.js` still test `UsageSection` and `getSeverityColor()`.

## Suggested next step
Confirm whether `docs/reports/chore-agent-setup.md` should stay untracked or be committed, and resolve the conflict between `docs/UI-AUDIT.md` items 5–6 and the `AGENTS.md` v2 rules (ahead of `feat/ui-unify`). Then send the prompt for the first roadmap branch: `fix/mac-crash-on-open` (diagnostics first: crash report, integrity hash vs real asar header SHA-256, codesign verify).
