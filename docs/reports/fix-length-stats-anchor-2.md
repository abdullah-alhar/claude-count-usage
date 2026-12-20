# Report: fix/length-stats-anchor (follow-up 2)

## Branch
`fix/length-stats-anchor` (continued in place; initial state confirmed clean on `fix/length-stats-anchor`). Not pushed, not merged.

## Summary
Completed two small follow-up commits:
1. **Sidebar exclusion in structural fallback (`fcfe751`):** Updated `taStructuralFallback()` in `content-components/title_anchor.js` to fetch sidebar bounds from `LayoutManager.getAnchor('sidebar')` (`taGetSidebarBounds()`), skipping any candidate whose `rect.left < sidebar.right` or that sits inside the sidebar element (`taIsInsideSidebar()`). Also broadened `taIsOwnElement()` to walk ancestors and shadow hosts so descendants of our own `data-ccu*` / `ccu-*` / `.ut-title-stats` elements are excluded. When no sidebar anchor is found, exclusion is skipped and previous behavior holds. Extended `tests/title-anchor.test.js` with a test covering a sidebar wordmark (`x: 20–90`), element inside sidebar, own widget descendant, real title (`x: 340–520`) with `sidebar.right = 318`, and the no-sidebar case.
2. **Multi-candidate `lengthStats.chatMenu` (`e572dd8`):** Updated `content-components/layout_diagnostics.js` so `lengthStats.chatMenu` is now an array reporting every selector in `TITLE_ANCHOR_SELECTORS` (`[{ selector, matched, count, rect }]`), preserving all other field names in `lengthStats`. Updated `tests/layout-diagnostics.test.js` accordingly.

## Files changed
- `content-components/title_anchor.js` (`fcfe751`) — `taGetSidebarBounds()`, `taIsInsideSidebar()`, ancestor-aware `taIsOwnElement()`, sidebar exclusion in `taStructuralFallback()`.
- `tests/title-anchor.test.js` (`fcfe751`) — added sidebar-exclusion / own-widget test (now 9 tests).
- `content-components/layout_diagnostics.js` (`e572dd8`) — `lengthStats.chatMenu` reports every candidate in `TITLE_ANCHOR_SELECTORS`.
- `tests/layout-diagnostics.test.js` (`e572dd8`) — updated assertions for array-shaped `lengthStats.chatMenu`.
- `docs/reports/fix-length-stats-anchor-2.md` — this report.

## How verified
- `node --check` on all 49 `.js` files (excluding `node_modules/` and `.git/`): **49 passed, 0 failed**.
- `npm test` (all 10 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 12 passed, 0 failed
  - `tests/layout-diagnostics.test.js`: 12 passed, 0 failed
  - `tests/title-anchor.test.js`: 9 passed, 0 failed
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png`.

## Not verified
- Live Claude Desktop execution on macOS or Windows (x64 / ARM).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.

## Risks
- `lengthStats.chatMenu` changed shape from a single object to an array `[{ selector, matched, count, rect }]`; any external script expecting the old object shape should read the array entries instead.
- If `LayoutManager.getAnchor('sidebar')` returns an anchor whose target element has no nonzero `right` rect (e.g., collapsed or unlaid-out sidebar), `taGetSidebarBounds()` skips the `rect.left < sidebar.right` check while still excluding descendants of `sidebar.element`.

## Noticed but not touched
- `DIAG_CHAT_MENU_SELECTOR` remains in `content-components/layout_diagnostics.js` only as the fallback parameter passed into `diagResolveTitleArea()`.
- `content-components/usage_chip.js:296` still lists `SELECTORS.CHAT_MENU` (`[data-testid="chat-title-split"]`) inside `collectHeaderObstacles()`.

## Suggested next step
Install `fix/length-stats-anchor` in Claude Desktop, open a titled chat, click **Copy layout diagnostics**, and confirm `lengthStats.chatMenu` lists both selectors (`chat-title-menu` and `chat-title-split`), `lengthStats.mounted` is `true`, and `lengthStats.hostRect` fits cleanly inside the header band without overlapping Share, the panel toggle, or the usage chip.
