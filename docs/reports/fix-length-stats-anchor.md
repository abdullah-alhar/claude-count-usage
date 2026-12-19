# Report: fix/length-stats-anchor

## Branch
`fix/length-stats-anchor` (branched from `main` at `b93c0bc`, after merging `chore/ui-diagnostics`; initial `git status` was clean on `main`). Not pushed, not merged.

## Summary
Fixed the stale title-bar anchor selector that prevented `Length | Cost | Cached for` (`content-components/length_ui.js`) from mounting in Claude Desktop's `desktopChat` layout (where `data-testid` values in the header band are now `chat-title-menu`, `wiggle-controls-actions-share`, and `side-panel-toggle`).

- Added `content-components/title_anchor.js` (`9af3e07`), loaded right before `content_utils.js` in both `manifest.json` and `manifest_electron.json`, exporting `resolveTitleAnchor(doc, win)`, `resetTitleAnchorMissLog()`, and `TITLE_ANCHOR_SELECTORS` via conditional CommonJS export:
  1. Tries `[data-testid="chat-title-menu"]` (`strategy: 'testid-menu'`), then `[data-testid="chat-title-split"]` (`strategy: 'testid-split-fallback'`).
  2. Structural fallback (`strategy: 'structural'`): inside the header band container, finds the left-most visible element with non-empty text content whose rect lies fully inside the header band, excluding Share / panel-toggle controls (and wrappers containing them) and our own injected elements.
  3. Validates every candidate: nonzero bounding rect, not `display: none` / `visibility: hidden` / `opacity: 0`, and rect intersecting the header band (fallback height `48px` if no band element is found).
  4. If the matched element is a trigger (`BUTTON`, `role="button"`, `role="menu"`, or has `aria-haspopup`), promotes it to the nearest ancestor containing the title text and **not** containing Share or panel-toggle controls.
  5. Logs once via `Log()` with the header's `data-testid` values (never text content) when all candidates fail.
- Replaced `SELECTORS.CHAT_MENU` anchor lookups in `getTitleAreaAnchor()` and `desktopChat.anchors.titleArea()` (`content-components/content_utils.js`, `9af3e07`) with `buildTitleAreaAnchor()` calling `resolveTitleAnchor(document, window)`. Kept `SELECTORS.CHAT_MENU` as a constant and left `incognitoConversation` untouched.
  - Preserved exact placement behavior (`flex-wrap`, `flexBasis: '100%'`, `paddingLeft: getTitleTextInset(titleLine)`) while preventing `closest()` from selecting a container that wraps Share or panel-toggle controls, and using `resolved.el` directly when already promoted.
- Updated `content-components/layout_diagnostics.js` (`1b33ca1`) so `layout.anchors.titleArea` reports `selectorUsed` and `strategy` directly from `resolveTitleAnchor` / `LayoutManager.getAnchor('titleArea')`.
- Updated the existing `headerBandObserver` in `content-components/usage_ui.js` (`1b33ca1`, no new observer on `document.body`) to also remount `lengthUI.mountTitleArea()` debounced with `requestAnimationFrame` on header mutations.
- Added `tests/title-anchor.test.js` (`3a73027`) with 8 tests and registered it in `package.json` `scripts.test`.

## Files changed
- `content-components/title_anchor.js` (`9af3e07`) — new pure anchor resolver module.
- `content-components/content_utils.js` (`9af3e07`) — `buildTitleAreaAnchor()` wired into `getTitleAreaAnchor()` and `desktopChat.anchors.titleArea()`.
- `manifest.json` (`9af3e07`) — load `content-components/title_anchor.js` before `content_utils.js`.
- `manifest_electron.json` (`9af3e07`) — same for Electron manifest.
- `content-components/layout_diagnostics.js` (`1b33ca1`) — `diagResolveTitleArea()` reporting `selectorUsed` and `strategy`.
- `content-components/usage_ui.js` (`1b33ca1`) — rAF-debounced `lengthUI.mountTitleArea()` remount inside existing `headerBandObserver`.
- `tests/title-anchor.test.js` (`3a73027`) — 8 unit tests.
- `package.json` (`3a73027`) — register `tests/title-anchor.test.js` in `scripts.test`.
- `docs/reports/fix-length-stats-anchor.md` — this report.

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
  - `tests/title-anchor.test.js`: 8 passed, 0 failed
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png`.

## Not verified
- Live Claude Desktop execution on macOS or Windows (x64 / ARM).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.
- Whether Claude's real `titleLine` CSS clips or overflows vertically when `.ut-title-stats` wraps onto a second line inside the 45px header band (see Findings needing a design decision).

## Findings needing a design decision
- **Vertical fit inside the 45px header band:** From the live capture (`viewport: 1391×884`, `header.bandRect: { top: 0, bottom: 45, height: 45 }`), a typical title button is ~24–28px tall centered at `y: ~8..36`. Appending `.ut-title-stats` (`text-xs`, ~16px tall + `margin-top: 2px` = `18px`) as a wrapped second line (`flex-wrap`, `flexBasis: '100%'`) yields a combined height of ~`42–46px` (starting near `y: 8`, bottom near `y: 50–54`), which **exceeds the 45px header band bottom** by ~5–9px. If the header row has `overflow: hidden` or a fixed `height: 45px`, the stats line may clip or render just below the header border over chat content (violating v2 rule 6).
- **Horizontal interaction with Header placement:** With Placement = Header, the usage chip sits vertically centered inside `y: 0..45`. If the wrapped stats line shifts height or widens the title wrapper, it is safe horizontally only so long as the title wrapper stops left of the Upgrade chip / usage chip gap; verify the real `hostRect` vs `header.bandRect`, Share (`wiggle-controls-actions-share`), and usage chip rects in the next capture before inventing any inline or relocated layout.

## Risks
- In `content-components/title_anchor.js`, if `chat-title-menu` is rendered inside a button whose immediate parent is `<header>` itself (containing Share and panel-toggle), `taPromoteTrigger()` intentionally stops and returns the button rather than `<header>`. In that case `buildTitleAreaAnchor()` falls back to `chatTitle.parentElement` (which could still be `<header>` if no intermediate container exists). The live capture will show the exact `titleArea.rect` and `lengthStats.styles` ancestor chain.
- `taStructuralFallback()` checks up to 500 elements inside `bandEl`; in normal headers there are far fewer than 500 elements.

## Noticed but not touched
- `content-components/usage_chip.js:296` still lists `SELECTORS.CHAT_MENU` (`[data-testid="chat-title-split"]`) inside `collectHeaderObstacles()`. Text-node scanning still catches the chat title text, so obstacle avoidance works, and we did not touch `usage_chip.js` to keep this branch focused on the anchor fix.
- `content-components/layout_diagnostics.js:488` still reports `lengthStats.chatMenu` against `SELECTORS.CHAT_MENU` (`[data-testid="chat-title-split"]`), alongside the new `layout.anchors.titleArea.selectorUsed` and `strategy`.

## Steps for the user
After installing `fix/length-stats-anchor` in Claude Desktop:
1. Open a **titled chat** (`/chat/...`).
2. Confirm visually whether `Length | Cost | Cached for` appears below the chat title and does not overlap Share, the panel toggle, the usage chip, or get clipped by the header bottom.
3. Open **Usage settings → Advanced** and click **Copy layout diagnostics**.
4. Paste the JSON and verify:
   - `lengthStats.mounted` is `true`
   - `layout.anchors.titleArea.selectorUsed` is filled (expected `"[data-testid=\"chat-title-menu\"]"`) and `strategy` is `"testid-menu"`
   - `lengthStats.hostRect` lies inside `header.bandRect` (`bottom <= 45`) — if it extends past `45px`, paste it back so we can pick a design fix under `"Findings needing a design decision"`
   - nothing overlaps Share, the panel toggle, or the usage chip.

## Suggested next step
Install `fix/length-stats-anchor`, capture one titled-chat **Copy layout diagnostics** JSON, and paste it to the reviewer. If `lengthStats.hostRect.bottom > 45` or gets clipped, decide on the layout adjustment in a follow-up UI branch (starting from design/rules if needed).
