Branch state: `feat/ui-severity-colors` (branched from `main` at `b00a076`, where `fix/heal-app-path-guard` is merged; working tree was clean at start; not pushed, not merged).

# Branch
`feat/ui-severity-colors`

Commits on this branch (5 implementation commits + this report commit):
- `f0d2a35` `docs: add severity states to reference HTML and AGENTS.md tokens`
- `7f06b89` `feat: add pure getSeverity helper with fixed 70/90 thresholds`
- `dffd6df` `feat: bind data-meter and data-severity styles in v2 widget`
- `ce3c375` `test: add severity threshold and widget markup tests`
- `3cabafe` `chore: render severity states in glance-strip build preview`

# Summary
Restored three-tier severity colors (`normal`, `warning`, `critical`) on the v2 Shadow DOM widget bar fills and percentage texts only, without modifying the installer, PEAK badge, labels, time-left text, backgrounds, or any layout.

1. **Reference HTML & AGENTS.md tokens** (`reference/glance-strip.html`, `reference/placements.html`, `reference/settings.html`, `AGENTS.md`):
   - Added CSS token rules matching the requested thresholds and colors:
     - `[data-meter=session][data-severity=normal]{--bar:#E8875F}`
     - `[data-meter=weekly][data-severity=normal]{--bar:#7FA3FF}`
     - `[data-meter][data-severity=warning]{--bar:#F2B84B}`
     - `[data-meter][data-severity=critical]{--bar:#E5534B}`
     - `.bar i[data-severity]{background:var(--bar)}`
     - `b[data-severity]{color:var(--bar)}`
   - Replaced inline bar/percentage colors on `<i>` and `<b>` elements with `data-meter` + `data-severity` attributes.
   - Added a second collapsed preview card below the existing Collapsed card on `reference/glance-strip.html` (caption: `Severity: warning (70%+) · critical (90%+)`, Session `75%` warning, Weekly `92%` critical) so all three states (`normal`, `warning`, `critical`) appear inside `680×380` without shifting the existing Collapsed or Expanded cards.
   - Appended one severity token line to `AGENTS.md` (adding a line only; no existing lines edited).
2. **Pure `getSeverity(pct)` helper** (`content-components/usage_chip.js`):
   - Legacy `getSeverityColor()` in `content-components/content_utils.js` reads `CONFIG?.WARNING_THRESHOLD` / `CONFIG?.CAUTION_THRESHOLD` and returns hex colors, so it was left untouched.
   - Added `getSeverity(pct)` returning `'normal' | 'warning' | 'critical'` with fixed thresholds (`< 70` → `'normal'`, `70` to `< 90` → `'warning'`, `>= 90` → `'critical'`; `null`, `undefined`, booleans, `NaN`, non-finite → `'normal'`). Exported via conditional CommonJS export alongside `CounterView`.
3. **v2 widget port** (`content-components/usage_chip.js`):
   - Copied the exact six CSS rules into `CounterView` styles inside Shadow DOM.
   - Updated `sidebar`, `composer`, and `header` templates to use `data-meter` + `data-severity` on bar fills and percentage elements.
   - Updated `strip().update()` to compute `getSeverity(meter.percent)` independently per meter and set `data-meter` and `data-severity` on both the percentage `<b>` and bar fill `<i>` in all three placements and inline expanded view.
4. **Tests** (`tests/severity.test.js`, registered in `package.json`):
   - Tested `getSeverity` on `0`, `69`, `69.9`, `70`, `89`, `89.9`, `90`, `100`, `null`, `undefined`, `125`.
   - Tested `CounterView.strip()` markup across `sidebar`, `composer`, and `header` verifying independent `data-meter` and `data-severity` attributes for session and weekly.
   - Verified exact CSS rule parity between `usage_chip.js` and all three `reference/*.html` files.
5. **Build previews** (`scripts/build-counter.mjs`):
   - Updated `build/glance-strip.html` generator to render the matching severity preview card below Collapsed.

# Files changed
- `reference/glance-strip.html`
- `reference/placements.html`
- `reference/settings.html`
- `AGENTS.md`
- `content-components/usage_chip.js`
- `scripts/build-counter.mjs`
- `tests/severity.test.js`
- `package.json`
- `docs/reports/feat-ui-severity-colors.md`

# How verified
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 13 test scripts passed (including `tests/severity.test.js` 3/3 and `tests/security.test.js` 13/13).
- `npm run build:counter` → exited `0`, regenerated `build/glance-strip.html`, `build/placements.html`, `build/settings.html` (gitignored).
- Visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=build/browsers node scripts/visual-diff.mjs ...`):
  - `reference/glance-strip.html` vs `build/glance-strip.html` (`680×380`): **156 pixels differ (0.06%)** — **PASS** (<0.5%).
  - `reference/placements.html` vs `build/placements.html` (`720×300`): **104 pixels differ (0.05%)** — **PASS** (<0.5%).
  - `reference/settings.html` vs `build/settings.html` (`400×640`): **134 pixels differ (0.05%)** — **PASS** (<0.5%).
- Before vs after pixel checks (baseline captured from `main` reference HTML vs rebuilt v2 `build/*.html`):
  - `placements` (`720×300`): **104 px (0.05%)** — unchanged.
  - `settings` (`400×640`): **134 px (0.05%)** — unchanged.
  - `glance-strip` (`680×380`): existing Collapsed (`normal`: Session 16%, Weekly 24%) and Expanded (`normal`: Session 16%, Weekly 24%) cards stayed in place; added new card below Collapsed showing `Severity: warning (70%+) · critical (90%+)` (Session `75%` warning `#F2B84B`, Weekly `92%` critical `#E5534B`).
- Reference states added on `reference/glance-strip.html`:
  - `normal`: Session `16%` (`#E8875F`), Weekly `24%` (`#7FA3FF`) — Collapsed and Expanded cards.
  - `warning`: Session `75%` (`#F2B84B`) — new lower-left card.
  - `critical`: Weekly `92%` (`#E5534B`) — new lower-left card.
- Visual screenshots captured (before/after + all-state showcase across sidebar, composer, header) and inspected visually; links printed in chat.

# Not verified
- Live rendering inside the real Claude Desktop app (switching all 3 placements, expanding/collapsing, and verifying against live usage values and Claude UI overlays) was not run.
- `install.*`, `uninstall.*`, and real `desktop-injector.js --heal` were not run (per AGENTS.md rule 4 and task rules).
- No live debug override was added to production code to force percentages (kept payload free of debug switches; see "Steps for the user").

# Findings needing a design decision
1. **Warning amber (`#F2B84B`) vs Session normal (`#E8875F`)**:
   - In the rendered `after-glance-strip.png` and `all-states-showcase.png`, `#E8875F` (muted coral/peach) and `#F2B84B` (bright golden amber-yellow) are visually distinguishable side by side, though both are warm hues adjacent to the warm coral PEAK badge (`#FFB08F` on `#3A2218`). No color change was made.
2. **Weekly normal (`#7FA3FF`) jumping to red (`#E5534B`)**:
   - In `after-glance-strip.png` and `all-states-showcase.png`, the cool-blue-to-red transition at `>= 90%` creates a strong urgency signal. When both meters are simultaneously in `warning` (`#F2B84B`) or both in `critical` (`#E5534B`), both bars share the same hue and rely on row labels/order (`Session` vs `Weekly`) to tell them apart. No color change was made.
3. **Minor showcase artifact (not a widget bug)**:
   - In `all-states-showcase.png`, the `composer` row wrapped `1h 12m` and `4h 10m` across two lines only because the standalone showcase wrapper omitted the `.live` class (which supplies `.live .mono { white-space: nowrap; }`).

# Risks
- `reference/glance-strip.html` now shows `warning` on Session and `critical` on Weekly in the lower-left card; the reverse pairing (Weekly `warning`, Session `critical`) is verified in `tests/severity.test.js` and rendered in the standalone showcase screenshot rather than duplicated inside the `680×380` reference viewport.
- Note that `CounterView.settings()` still displays the existing text `"Warn at 80% and 95%"` (which refers to notification alerts in `UsageChip.render()`, separate from the 70%/90% bar severity colors); users may notice two threshold pairs (70/90 visual color vs 80/95 alert text).

# Noticed but not touched
- `content-components/usage_chip.js` `UsageChip.render()` lines 492–495 emit status alert text at `>= 80%` and `>= 95%`, matching the settings label; left untouched because the task scoped changes to the 70%/90% bar/percentage severity colors.
- `content-components/content_utils.js` legacy `getSeverityColor()` (used by `usage_ui.js` and tested in `tests/settings-and-coldstart.test.js`) was left untouched.
- `build/` directory is gitignored; `npm run build:counter` regenerates `build/{glance-strip,placements,settings}.html` locally from `scripts/build-counter.mjs`.

# Steps for the user
1. **Payload-only preview of all three severity states without real usage** (uses the existing gitignored `build/` previews and Chromium, touches nothing on Claude Desktop):
   - Open `build/glance-strip.html` in a browser (shows `normal` 16%/24%, `warning` 75%, and `critical` 92% side by side).
   - Or run the visual-diff checks:
     ```bash
     npm run build:counter
     PLAYWRIGHT_BROWSERS_PATH=build/browsers node scripts/visual-diff.mjs reference/glance-strip.html build/glance-strip.html 680 380
     PLAYWRIGHT_BROWSERS_PATH=build/browsers node scripts/visual-diff.mjs reference/placements.html build/placements.html 720 300
     PLAYWRIGHT_BROWSERS_PATH=build/browsers node scripts/visual-diff.mjs reference/settings.html build/settings.html 400 640
     ```
2. **Optional live check in Claude Desktop DevTools** (temporary, in-memory only — reverts on reload, zero code changes):
   - After updating payload files and reloading Claude Desktop, open DevTools on the Claude window, locate the widget shadow root (`document.querySelector('[data-ccu-counter]').shadowRoot`), and inspect/set `data-severity` to `normal`, `warning`, or `critical` on any `[data-meter]` `<i>` or `<b>` element to preview all three states live in `header`, `sidebar`, and `composer` placements without modifying real usage data.
3. **Review and push** `feat/ui-severity-colors` (do not merge until reviewed and the color choices in "Findings needing a design decision" are signed off).

# Suggested next step
- Visually review the before/after and all-state screenshots linked in chat, then sign off on the `#F2B84B` warning amber and `#E5534B` weekly critical transition (or specify updated hex tokens if you want a change).
- Push `feat/ui-severity-colors` and test live across all three placements before merging.
- Optionally, in a separate task, decide whether the existing `"Warn at 80% and 95%"` alert text should remain distinct from the 70%/90% bar severity thresholds.
