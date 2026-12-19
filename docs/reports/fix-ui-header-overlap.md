# Report: fix/ui-header-overlap

## Branch
`fix/ui-header-overlap` (branched from `main` at `6919f5c`, after merging `chore/agent-setup`). Not pushed, not merged.

## Summary
- Confirmed root cause in `content-components/usage_chip.js`: `counterObstacles()` only checked buttons/controls (ignoring chat title text, links, `[role="button"]`, and the `"Free plan · Upgrade"` chip), and `UsageChip.mount('header')` shifted the widget **downward** (`bounds.bottom`, `r.bottom + 4`) out of the header band into chat content when the default slot collided.
- Added pure, DOM-free `resolveHeaderSlot({ band, obstacles, fullWidth, minWidth, height, margin, self })` in `content-components/usage_chip.js` (exported behind `typeof module !== 'undefined' && module.exports` for Node tests):
  - Always bounds `top` vertically centered inside `band` (`top + height <= band.bottom`), never shifting downward into chat content.
  - Ignores the widget's own host (`self`, `isSelf`/`isHost`, `dataset.ccuCounter`, or `el` contained in `self`).
  - Resolves collisions horizontally only using free gaps (8px margin on each side), picking the widest gap with tie-breaking toward the right side.
  - Fit modes in order: `'full'` (`gap >= fullWidth`), `'shrunk'` (`gap >= minWidth`, shrinking only the visible `.bar` tracks down to `>= 24px` while keeping PEAK badge, percentages, time-left labels, refresh, gear, and chevron), and `'fallback'` (temporarily renders in the above-composer slot without altering saved `placement`, automatically returning to header when space returns).
  - Logs mode transitions via `Log()`.
- Added `getHeaderBand()` (top `0`, bottom of the header/toolbar row containing Share/panel-toggle, fallback `48px`) and `collectHeaderObstacles()` (buttons, links, `[role="button"]`, `[role="link"]`, headings, inputs/selects, Share/panel/model/title selectors, plus visible text-node client rects intersecting `headerBand` so non-interactive title text and the `"Free plan · Upgrade"` chip are avoided without turning full-width wrappers into obstacles).
- Updated `UsageUI.startUpdateLoop()` in `content-components/usage_ui.js` to:
  - Observe `document.documentElement` with `ResizeObserver`.
  - Attach a `MutationObserver` on the active header band element (`childList`, `subtree`, `attributes`, `characterData`, ignoring mutations inside `this.chip.host`), debounced with `requestAnimationFrame` via `scheduledMount()`.
  - Add a 3-second safety-net `setInterval` gated on `this.state.placement === 'header'`.
- Preserved all colors, fonts, `CounterView` markup/CSS, sidebar placement, above-composer placement, and settings panel unchanged.
- Added `tests/header-placement.test.js` and registered it in `package.json` `npm test`.

## Files changed
- `content-components/usage_chip.js` (`6abb5ea`) — pure `resolveHeaderSlot()`, `getHeaderBand()`, `collectHeaderObstacles()`, header bar shrink/restore/fallback logic, conditional CommonJS export.
- `content-components/usage_ui.js` (`6abb5ea`) — `ResizeObserver` on `document.documentElement`, `MutationObserver` on header band element, 3s safety-net interval.
- `tests/header-placement.test.js` (`40ac75a`) — 7 tests covering screenshot geometry (`shrunk` in `849..1188`), wide window (`full`), crowded band (`fallback`), varied-input vertical-bound fuzz loop (`top + height <= band.bottom`), own-host exclusion, tie-breaking toward right gap + off-band ignoring, and end-to-end `UsageChip.mount('header')` `fallback -> shrunk -> full` transition without mutating `ui.state.placement`.
- `package.json` (`40ac75a`) — added `node tests/header-placement.test.js` to `scripts.test`.
- `docs/reports/fix-ui-header-overlap.md` — this report.

## How verified
- `node --check` on all 45 `.js` files (excluding `node_modules/` and `.git/`): **45 passed, 0 failed**.
- `npm test` (all 8 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 7 passed, 0 failed
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png` after verification.

## Not verified
- Live Claude Desktop rendering on macOS or Windows (x64 / ARM).
- Before/after screenshots inside live Claude Desktop (cannot run `install.*` / `desktop-injector.js` against the real machine per Safety rule 4).
- `build/*.html` snapshots were not regenerated (no changes were made to `CounterView` markup or styles).
- Real browser `TreeWalker` / `Range.getClientRects()` performance on very large DOMs (only guarded and structurally verified; needs live check in Claude Desktop).

## Risks
- In `collectHeaderObstacles()`, walking `document.createTreeWalker(document.body, SHOW_TEXT)` runs on every header mount call. It is rate-limited by `MIN_MOUNT_GAP_MS = 150` + `requestAnimationFrame`, so it should be light on normal pages, but on very large chats with thousands of text nodes it could add minor layout cost (could be scoped to `headerBandElement` or elements intersecting `headerBand` if profiling shows overhead).
- If `headerBand` falls back to `48px` because Claude changes header markup, `getHeaderBand()` still keeps the widget within `y: 0..48`, though non-standard headers taller than `48px` could sit slightly off center vertically.
- When `slot.mode === 'fallback'` and there is NO visible composer slot on the page (e.g., non-chat page), the widget stays bounded inside `headerBand` at `host.style.top = slot.top + 'px'` without dropping below `band.bottom`.
- Switching from `'fallback'` back to `'header'` relies on `lastHeaderFullWidth` / `lastHeaderMinWidth` and immediately re-measures the live header layout. If the header strip's content changes width significantly while in fallback (e.g., PEAK badge appears/disappears), the re-measure catches it and returns to composer if needed.

## Noticed but not touched
- `counterIntersects()` in `content-components/usage_chip.js` is now unused inside `usage_chip.js` itself (kept untouched to avoid drive-by cleanup).
- `content-components/usage_chip.js:11` / `:339`: inside `mount('header')`, `this.setLayout(innerWidth >= 560 ? 'header' : 'sidebar')` still exists; if `innerWidth < 560`, `resolveHeaderSlot` will normally choose `'fallback'` first anyway.
- `content-components/length_ui.js` top-bar stats (`Length | Cost | Cached for`) remain dependent on `SELECTORS.CHAT_MENU = '[data-testid="chat-title-split"]'` (tracked for `chore/ui-diagnostics`).
- Existing `UsageSection` class and legacy `getSeverityColor()` remain in `content-components/usage_ui.js` / `content_utils.js`.

## Manual test steps for the user
After installing this branch in Claude Desktop (or on a test copy), set **Usage settings → Placement → Header** and check:
1. **Normal window (~1288px wide, with "Free plan · Upgrade" chip visible):**
   - Widget sits strictly inside the top header bar (`y: 0..42`), vertically centered, between the Upgrade chip and Share button.
   - It does NOT overlap chat text, chat title, Upgrade chip, Share, or the panel toggle.
   - Bars shrink smoothly (`>= 24px`), while PEAK badge, percentages, time-left labels, refresh, gear, and chevron all remain visible.
2. **Closing the Upgrade chip:**
   - Widget widens back to `'full'` mode (`50px` bars) automatically without reloading or clicking.
3. **Collapsing and expanding the sidebar:**
   - Widget repositions horizontally inside the header band automatically and never shifts downward below the header border.
4. **Narrow window:**
   - Shrink the window gradually: bars narrow down to `24px` (`shrunk`), then once space runs out the widget automatically moves to the above-composer slot (`fallback`).
   - Open **Usage settings**: confirm **Placement** still shows **Header** (saved setting unchanged).
   - Widen the window again: confirm the widget automatically returns to the header bar without reloading.
5. **Debug log check:**
   - Open **Usage settings → Advanced → Copy debug log** and confirm `UsageChip: Header placement mode:` lines record transitions (`full`, `shrunk`, `fallback`).

## Suggested next step
Merge `fix/ui-header-overlap` after manual verification in Claude Desktop. Next, proceed with either the Mac crash diagnostics (`fix/mac-crash-on-open`) once the 3 read-only Mac command outputs are pasted, or `chore/ui-diagnostics` for UI-AUDIT items #4 (missing token stats) and #7 (stray dark rectangle).
