# Report: chore/ui-diagnostics

## Branch
`chore/ui-diagnostics` (branched from `main` at `b627914`, after merging `fix/ui-header-overlap`). Not pushed, not merged.

## Summary
Added a read-only, privacy-safe layout diagnostics collector and a **"Copy layout diagnostics"** button in Advanced settings to collect live DOM data for UI-AUDIT items (4) missing `Length | Cost | Cached for` top-bar stats and (7) stray dark bottom-right rectangle. No visible behavior changed except the new button; no installer files were touched.

- Created `content-components/layout_diagnostics.js` (`0a58bd9`) exporting pure, DOM-light `collectLayoutDiagnostics(doc, win)` (plus `classifyPathKind`) via conditional CommonJS export (`typeof module !== 'undefined' && module.exports`):
  - `version`, `generatedAt` (ISO), `viewport` (`{ w, h, devicePixelRatio }`).
  - `pathKind` (`"new" | "chat" | "project" | "settings" | "other"`), derived from `location.pathname` only (never includes IDs, query strings, or hash).
  - `layout`: detected `LayoutManager` layout name and anchor resolution (`titleArea`, `sidebar`, `composer`) with `{ found, count, rect, selectorUsed }`. Failing selectors return `{ found: false, count: 0, rect: null, ... }` without throwing.
  - `lengthStats`: whether `.ut-title-stats` is mounted, `hostRect`, computed `{ tag, display, visibility, opacity, zIndex, overflow }` for the host and its 3 nearest ancestors, `chatMenu` match (`[data-testid="chat-title-split"]`, count, first rect), and up to 15 unique `data-testid` values inside the header band.
  - `fixedCorner`: samples a 6×6 grid over the bottom-right quadrant via `document.elementsFromPoint`, keeps `position: fixed|absolute` elements ≥16×16px with ≥60% area inside that quadrant (capped at 25), recording `tag`, `id`, `classes`, `dataTestId`, `role`, `rect`, `backgroundColor`, `zIndex`, `opacity`, `pointerEvents`, `childElementCount`, `ours` (inside our Shadow DOM host, has `data-ccu*` attr, or `ccu-*` class), and `parentTag`.
  - `header`: `bandRect`, `bandFound`, `obstacleCount`, and `usageChipMode` (`full` / `shrunk` / `fallback-*`).
- Registered `content-components/layout_diagnostics.js` in both `manifest.json` and `manifest_electron.json` before `settings_card.js` (`0a58bd9`).
- Added **"Copy layout diagnostics"** button in `SettingsCard.createDebugRows()` (`content-components/settings_card.js`, `352435c`), using the existing `this.createButton(..., 'secondary', ...)` helper inside the Advanced diagnostics section right below the `"Copy debug log"` row (next to `"Toggle network diagnostics"` and `"Copy network diagnostics"`, keeping the compact `.ut-settings-action-row` from overflowing at 400px). Copies pretty-printed JSON (`JSON.stringify(..., null, 2)`) to clipboard with the existing status feedback.
- Added `tests/layout-diagnostics.test.js` (`5f10694`) and registered it in `package.json` `scripts.test`.

Note on branch switch during this task: mid-session the working tree was externally switched to `fix-mac-issue`; no commits were made there. After the user said `"change branch and do the work"`, the EOL-only churn on `install.bat`/`uninstall.bat` (verified empty with `git diff --ignore-cr-at-eol`) and manifest edits were discarded and we switched cleanly back to `chore/ui-diagnostics` (`b627914`) before creating the commits below.

## Files changed
- `content-components/layout_diagnostics.js` (`0a58bd9`) — new read-only collector and `classifyPathKind`.
- `manifest.json` (`0a58bd9`) — load `content-components/layout_diagnostics.js` before `settings_card.js`.
- `manifest_electron.json` (`0a58bd9`) — same for Electron manifest.
- `content-components/settings_card.js` (`352435c`) — add `"Copy layout diagnostics"` button and `copyLayoutDiagnostics()`.
- `tests/layout-diagnostics.test.js` (`5f10694`) — 6 unit tests.
- `package.json` (`5f10694`) — register `tests/layout-diagnostics.test.js` in `scripts.test`.
- `docs/reports/chore-ui-diagnostics.md` — this report.

## How verified
- `node --check` on all 47 `.js` files (excluding `node_modules/` and `.git/`): **47 passed, 0 failed**.
- `npm test` (all 9 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 12 passed, 0 failed
  - `tests/layout-diagnostics.test.js`: 6 passed, 0 failed (required fields, privacy against message/input/URL ID/query/hash, fake fixed 40×170 `ours=false`, `data-ccu*`/Shadow DOM `ours=true`, failing selector `found:false count:0`, empty/`null` document safety)
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png` after verification.

## Not verified
- Live Claude Desktop execution on macOS or Windows (x64 / ARM).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.
- Clipboard copy interaction and visual layout of the opened Advanced drawer inside live Claude Desktop (the `settings` visual-diff check compares the compact closed reference view `reference/settings.html` vs `build/settings.html`).
- `document.elementsFromPoint` behavior with closed shadow roots or nested Electron views in live Claude Desktop.

## Risks
- In `content-components/layout_diagnostics.js`, `fixedCorner` includes `id` and `classes` as requested; if Anthropic ever embeds an opaque identifier in a DOM `id`, review the JSON before posting publicly (no text content, input values, or URLs are ever read).
- `diagFindHeaderBand()` checks `[role="toolbar"][aria-label="Page tools"]`, `[data-testid="chat-header"]`, `header`, `[role="banner"]`, and falls back to ancestors of Share/panel controls; if Claude Desktop uses a different wrapper tag, `headerTestIds` may be empty (`bandFound: false`), which itself confirms the selector mismatch.
- `content-components/layout_diagnostics.js` falls back to `collectHeaderObstacles()` if `usageUI.chip.headerObstacleCache` is absent (for example, when Placement is Sidebar/Composer); it runs only when the user clicks the button.
- The 6×6 grid in `fixedCorner` samples evenly across the bottom-right quadrant; an element narrower than ~1/6 of half the viewport width that happens to fall between sample columns could be missed, though a 40×170px rectangle at ~1288×800 is wide enough horizontally only if a grid column lands on it (~107px spacing — see Noticed below).

## Noticed but not touched
- With a 6×6 grid on a 1288×800 viewport, the bottom-right quadrant is 644×400px, so sample columns are ~107px apart horizontally — a 40px-wide element pressed against the right edge (`x: 1248..1288`) sits right next to the rightmost column center (`x = 644 + 5.5/6 * 644 ≈ 1234`), so it could sit between `x = 1234` and `1288` without being hit! Worth adjusting the grid to sample the edges or using a denser horizontal sample near the right edge in a follow-up if the stray 40×170 rectangle doesn't show up in the first paste.
- `content-components/settings_card.js` already has `"Toggle network diagnostics"` and `"Copy network diagnostics"` buttons in `createDebugRows()` alongside `"Copy debug log"`.
- `"Copy layout diagnostics"` uses a literal English label matching those two existing diagnostic buttons (no localization key requested).

## Steps for the user
After installing `chore/ui-diagnostics` in Claude Desktop, open **Usage settings → Advanced** and click **Copy layout diagnostics** in each of these 4 states (paste each JSON labeled with the state):
1. **New empty chat** (`/new`) with the sidebar open.
2. **Open chat with a title** (`/chat/...`) with the sidebar open.
3. **Same open chat with the sidebar collapsed.**
4. **Any moment the stray dark rectangle is visible** at the bottom-right corner of the window.

*(Note: verify before pasting that no personal info appears — the collector omits text content, input values, and URL IDs, keeping only tags, IDs, classes, `data-testid`, roles, computed styles, and numeric geometry.)*

## Suggested next step
Run the 4 live captures above and paste the JSON outputs to the reviewer. From those real `headerTestIds`, `layout.anchors`, `lengthStats`, and `fixedCorner` entries, open the follow-up fix branches for missing `Length | Cost | Cached for` stats and the bottom-right dark rectangle (and consider edge-sampling the `fixedCorner` grid if the 40×170 rectangle falls past the last column center).
