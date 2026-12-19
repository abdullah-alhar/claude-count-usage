# Report: chore/ui-diagnostics (follow-up 2)

**Branch state:** Started on `chore/ui-diagnostics` (ahead of `origin/chore/ui-diagnostics` by 4 commits). Initial `git status` showed one pre-existing unstaged modification: `modified: content-components/layout_diagnostics.js` (a single extra trailing blank line at EOF). Stopped and asked before proceeding; user approved editing it out as part of Commit 2 without using any discard command. No branch switch, no push, no merge.

## Branch
`chore/ui-diagnostics` (continued in place; not pushed, not merged).

## Summary
- **Commit 1 (`29fec58`):** Added workflow rule 11 (git safety rule against destructive/discard commands without explicit confirmation) to `AGENTS.md`. No other part of `AGENTS.md` was touched.
- **Commit 2 (`144bb3f`):** Replaced the 6×6 `elementsFromPoint` grid in `content-components/layout_diagnostics.js` with `diagScanFixedElements()` walking `document.body` via `TreeWalker(NodeFilter.SHOW_ELEMENT)`, and removed the extra trailing blank line at EOF (verified ending with a single `\n` and inspected full `git diff` before committing):
  - Caps at `30000` elements (`fixedCornerScan: { scanned, capped }`).
  - Checks `getBoundingClientRect()` first; skips elements smaller than `16×16` and elements outside all geometric checks (`inCornerQuad`, `nearEdge`, `coversOverHalfViewport`) **before** calling `getComputedStyle`.
  - Records `fixedCorner` for `position: fixed|absolute` elements ≥16×16 with ≥60% area inside the bottom-right quadrant (cap 25), regardless of `pointer-events` (and records `pointerEvents`).
  - Keeps all prior fields and adds `hasShadowRoot` (`el.shadowRoot != null`) and, for `iframe`/`embed`/`object` elements, `srcOrigin` (origin only, never path/query/hash; `""` if missing/invalid). Handles non-special schemes like `chrome-extension://abc123/...` where WHATWG `URL.origin` would return `'null'`.
  - Adds `fixedEdges` (cap 25): `position: fixed` elements ≥16×16 within `4px` of any viewport edge, excluding anything covering `> 50%` of the viewport (counted in `fullPageLayers` instead).
  - Keeps all privacy rules (no text content, input values, or URL path/query/hash) and existing `ours` detection.
- **Commit 3 (`4a05afe`):** Replaced the grid-based fixtures in `tests/layout-diagnostics.test.js` with element-scan fixtures covering items (a)–(h) plus `fixedEdges`/`fullPageLayers`/`hasShadowRoot` (12 tests total).

## Files changed
- `AGENTS.md` (`29fec58`) — added workflow rule 11.
- `content-components/layout_diagnostics.js` (`144bb3f`) — `diagScanFixedElements()`, `diagBuildFixedEntry()`, `diagSrcOrigin()`, `diagRectIntersectionArea()`, EOF single newline cleanup.
- `tests/layout-diagnostics.test.js` (`4a05afe`) — 12 element-scan tests covering (a)–(h), `fixedEdges`, `fullPageLayers`, `hasShadowRoot`, empty document, and failing selector.
- `docs/reports/chore-ui-diagnostics-2.md` — this report.

## How verified
- `git diff AGENTS.md` verified only rule 11 was added.
- `git diff content-components/layout_diagnostics.js` verified only intended changes and EOF check confirmed single trailing `\n` (`ends with \n: true ends with \n\n: false`).
- `node --check` on all 47 `.js` files (excluding `node_modules/` and `.git/`): **47 passed, 0 failed**.
- `npm test` (all 9 test scripts, exit code `0`):
  - `tests/usage-notice.test.js`: 75/75 assertions
  - `tests/settings-and-coldstart.test.js`: 1918/1918 assertions
  - `tests/sse-stream.test.js`: 27 tests passed
  - `tests/bard-timeline.test.js`: 24 tests passed
  - `tests/updater.test.js`: 31 passed, 0 failed
  - `tests/sidebar-placement.test.js`: 8 passed, 0 failed
  - `tests/header-placement.test.js`: 12 passed, 0 failed
  - `tests/layout-diagnostics.test.js`: 12 passed, 0 failed (covers a–h, `fixedEdges`/`fullPageLayers`, failing selector, empty/`null` document)
  - `tests/security.test.js`: 13 passed, 0 failed
- Reference visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=$PWD/build/browsers node scripts/visual-diff.mjs ...`):
  - `glance-strip` (680×380): **104 pixels differ (0.04%) — PASS** (< 0.5%)
  - `placements` (720×300): **104 pixels differ (0.05%) — PASS** (< 0.5%)
  - `settings` (400×640): **134 pixels differ (0.05%) — PASS** (< 0.5%)
  - Removed temporary `diff.png` after verification.

## Not verified
- Live Claude Desktop execution on macOS or Windows (x64 / ARM).
- Safety rule 4 respected: `install.*`, `uninstall.*`, and `desktop-injector.js` were not run against the real machine.
- Elements inside closed shadow roots are not reachable by `TreeWalker(document.body, SHOW_ELEMENT)` (though the host element itself is scanned and flagged with `hasShadowRoot` if open).
- Real-world latency of the 30,000-element scan on a very large Claude Desktop chat (only tested with a 40,000-element fake DOM in Node: ~5.7ms–13.8ms without browser layout reflows).

## Risks
- Calling `getBoundingClientRect()` inside a `TreeWalker` over up to 30,000 elements runs only on demand when the user clicks **Copy layout diagnostics**, never on page load or mutation observers, so normal UI performance is unaffected.
- `diagScanFixedElements()` stops at 30,000 elements; if a page exceeds 30,000 DOM elements, `fixedCornerScan.capped` will be `true` and later elements won't be visited.
- In `diagSrcOrigin()`, malformed or relative `src`/`data` values return `""` rather than risking leaking a path or query string.
- `fixedEdges` includes any `position: fixed` element ≥16×16 within `4px` of any edge covering ≤50% of the viewport (so headers, sidebars, and snackbars may appear there alongside stray widgets, capped at 25).

## Noticed but not touched
- `content-components/settings_card.js` and manifests were already wired in the first `chore/ui-diagnostics` pass and were not modified here.
- `fullPageLayers` is returned at the top level of the diagnostics object (alongside `fixedCorner`, `fixedCornerScan`, and `fixedEdges`).

## Steps for the user
After installing `chore/ui-diagnostics` in Claude Desktop, open **Usage settings → Advanced** and click **Copy layout diagnostics** in each of these 4 states (paste each JSON labeled with the state):
1. **New empty chat** (`/new`) with the sidebar open.
2. **Open chat with a title** (`/chat/...`) with the sidebar open.
3. **Same open chat with the sidebar collapsed.**
4. **Any moment the stray dark rectangle is visible** at the bottom-right corner of the window.

*(Note: verify before pasting that no personal info appears — the collector omits text content, input values, URL IDs, and URL paths/queries/hashes on embedded frames.)*

## Suggested next step
Push `chore/ui-diagnostics` (when ready), install it on Claude Desktop, capture the 4 JSON diagnostics outputs above, and paste them to the reviewer to pinpoint both the missing `Length | Cost | Cached for` top-bar stats and the 24×84 bottom-right dark rectangle.
