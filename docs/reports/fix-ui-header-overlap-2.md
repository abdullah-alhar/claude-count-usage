# Report: fix/ui-header-overlap (follow-up 2)

## Branch
`fix/ui-header-overlap` (continued in place; not merged, not pushed).

## Summary
Implemented all four follow-up fixes from review, one commit each, plus extended tests in its own commit:
1. **Scoped obstacle scan (`ebff867`):** `collectHeaderObstacles()` no longer walks `document.body`.
   - When `bandElement` is found, it queries interactive/heading selectors inside `bandElement` only, roots `TreeWalker(SHOW_TEXT)` at `bandElement`, skips text nodes whose parent has no layout box (`!isVisible(parent)`) **before** calling `document.createRange()`, caps the walk at `HEADER_TEXT_NODE_CAP = 300` text nodes, and logs a warning **once** if the cap is hit (`headerTextCapLogged`).
   - When no `bandElement` is found, it runs **no text-node walk** and instead samples `document.elementsFromPoint(x, y)` along `y = band.top + (band.bottom - band.top) / 2` every `8px` (`HEADER_SAMPLE_STEP_PX`) across `[band.left, band.right]`, dedupes elements, skips landmark/root containers (`documentElement`, `body`, `main`, `[role="main"]`, `header`, `[role="banner"]`), and uses those elements' rects.
2. **250ms obstacle cache (`0de9be8`):** Added `HEADER_OBSTACLE_CACHE_MS = 250`, `UsageChip.invalidateHeaderObstacles()`, and `UsageChip.getHeaderObstacles(band, bandEl, { allowStale, now })`.
   - Rapid calls within 250ms reuse the cached list.
   - `headerBandObserver`, `ResizeObserver`, `window` `resize`, and `document.fonts.ready` call `invalidateHeaderObstacles()`.
   - The 3s safety-net interval passes `{ reuseObstacleCache: true }` (`allowStale: true`) so it reuses the cache when neither observer has invalidated it.
3. **Fallback without a composer (`ea12db2`):** When `resolveHeaderSlot()` returns `'fallback'` and no composer slot exists:
   - Tries visible sidebar temporarily via `this.ui.mountSidebar()` (`fallback-sidebar`) without altering saved `this.ui.state.placement`.
   - Otherwise sets `host.style.display = 'none'` (`fallback-hidden`) until a composer or header space returns.
   - Composer fallback now logs as `fallback-composer`. All mode transitions log via `Log()`.
   - Updated the mock `#toolbar` rect in `tests/sidebar-placement.test.js` (`bottom: 48` instead of `32` vs mock `offsetHeight: 42`) so the pre-existing test models a header tall enough to hold the chip.
4. **MutationObserver target (`4836fdf`):** Updated `syncHeaderObserver()` in `content-components/usage_ui.js`. Exact elements observed in each case:

   | Observer | Condition | Target observed | Options |
   | --- | --- | --- | --- |
   | `headerBandObserver` | `placement === 'header'` and `headerBandElement` found | `headerBandElement` | `{ childList: true, subtree: true, attributes: true, characterData: true }` |
   | `headerBandObserver` | `placement === 'header'` and **no** `headerBandElement` found | `document.body` | `{ childList: true }` (no `attributes`, no `characterData`, no `subtree`) |
   | `headerBandObserver` | `placement !== 'header'` | *(disconnected — none)* | — |
   | `domObserver` *(pre-existing on `main`)* | Always while update loop runs | `document.body` | `{ childList: true, subtree: true }` |

5. **Extended tests (`943050f`):** Added tests in `tests/header-placement.test.js` for:
   - (a) 5000 text nodes outside the band container (`TreeWalker` rooted at `bandEl`, visits only 2 band nodes, skips boxless parent before `Range`), 500 text nodes inside the band (caps at 300, logs cap once across two scans), and `bandElement = null` (`elementsFromPoint` every 8px, deduped, no `TreeWalker`).
   - (b) Cache: two calls within 250ms scan once; `allowStale: true` reuses after 3s; past-TTL normal call rescans; `invalidateHeaderObstacles()` forces immediate rescan.
   - (c) Fallback without composer: chooses `fallback-sidebar` when sidebar is visible, `fallback-hidden` (`display:none`) when not, keeps saved `placement === 'header'`, and clears `display:none` on returning to header `'full'`.
   - (d) `headerBandObserver` observes `document.body` with `{ childList: true }` only when no band element exists, and `headerBandElement` with full options when present.

## Files changed
- `content-components/usage_chip.js` (`ebff867`, `0de9be8`, `ea12db2`)
- `content-components/usage_ui.js` (`0de9be8`, `4836fdf`)
- `tests/sidebar-placement.test.js` (`ea12db2`)
- `tests/header-placement.test.js` (`943050f`)
- `docs/reports/fix-ui-header-overlap-2.md` — this report.

## How verified
- `node --check` on all 45 `.js` files (excluding `node_modules/` and `.git/`): **45 passed, 0 failed**.
- `npm test` (all 8 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 12 passed, 0 failed
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png` after verification.

## Not verified
- Live Claude Desktop runtime behavior on macOS or Windows (x64 / ARM).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.
- `document.elementsFromPoint` behavior across Shadow DOM boundaries inside live Claude Desktop (note: our own host is excluded via `host === el || host.contains(el) || el.contains(host)`).
- Real-world performance profiling of the capped 300-node header `TreeWalker` inside Claude Desktop.

## Risks
- Pre-existing `domObserver` in `content-components/usage_ui.js:724-728` still observes `document.body` with `{ childList: true, subtree: true }` (needed by sidebar/composer re-anchoring on `main`); it calls `scheduledMount()` without calling `invalidateHeaderObstacles()`, so header obstacle rescans remain bounded by the 250ms TTL.
- In `tests/header-placement.test.js`, the mock `Element.style` now implements a `cssText` setter that clears `display` (matching CSSOM behavior when `applyHeaderBaseStyles()`/`applyComposerStyles()` runs in a browser).
- On a non-chat page where `header` is crowded and the sidebar is collapsed/hidden, the widget intentionally hides (`display:none`) in `fallback-hidden` until either a composer, a visible sidebar, or header space returns.

## Noticed but not touched
- `counterIntersects()` in `content-components/usage_chip.js` remains unused inside `usage_chip.js`.
- `headerTextCapLogged` is module-scoped, so if a user navigates across many pages the cap warning logs only once per page load (as intended).
- `tests/sidebar-placement.test.js` line 142 still stubs `chip.setLayout` without setting `chip.ui`, which is why the mock `#toolbar` height (`32` vs `42`) needed adjusting to accurately model a fitting header.

## Suggested next step
Review the 4 fix commits + extended tests on `fix/ui-header-overlap`, run the manual Claude Desktop checks from `docs/reports/fix-ui-header-overlap.md` (including verifying non-chat fallback to sidebar / hidden), and merge `fix/ui-header-overlap` into `main` when satisfied.
