Branch state: `feat/unify-thresholds` (branched from `main` at `750a202`, where `fix/heal-runtime-guard-subdirs` is merged; working tree was clean at start; not pushed, not merged).

# Branch
`feat/unify-thresholds`

Commits on this branch (4 implementation commits + this report commit):
- `4ce5e3a` `docs: update reference settings warning text to 70% and 90%`
- `cd257a4` `feat: add SEVERITY_THRESHOLDS as single source of truth`
- `d98f779` `feat: unify UsageChip alert thresholds with SEVERITY_THRESHOLDS`
- `ad197c3` `test: verify unified 70/90 alert levels and settings text`

# Summary
Unified the v2 usage widget's bar/percentage severity colors, status alert logic, and settings label onto one threshold pair (`warning: 70`, `critical: 90`) via a single constant `SEVERITY_THRESHOLDS` in `content-components/usage_chip.js`. No installer files, colors, layout, sizes, or other text were modified, and no new user threshold setting was added.

## Step 0 audit — every threshold occurrence found
| File & line | Value / key | User setting or fixed? | Used by v2 widget? | Action taken |
|---|---|---|---|---|
| `reference/settings.html:41` | `Warn at 80% and 95%` | Fixed reference copy | Design source for `CounterView.settings()` | Updated to `Warn at 70% and 90%` |
| `reference/glance-strip.html:35` | `Severity: warning (70%+) · critical (90%+)` | Fixed reference caption | Design source for `glance-strip` | Already 70%/90%; untouched |
| `content-components/usage_chip.js:42` | `Warn at 80% and 95%` | Fixed UI text | Yes (`CounterView.settings()`) | Replaced with `Warn at ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%` |
| `content-components/usage_chip.js:518-519` | `>= 80` / `>= 95` (`usage reached 80%` / `95%`) | Fixed thresholds | Yes (`UsageChip.render()`) | Replaced with `formatUsageWarnings()` using `SEVERITY_THRESHOLDS` + `getSeverity()` |
| `content-components/usage_chip.js:3-13` | `getSeverity()` (`70` / `90`) | Fixed thresholds | Yes (`CounterView.strip().update()`) | Uses `SEVERITY_THRESHOLDS` |
| `content-components/settings_card.js:225-227` | `browser.storage.local.set({ usageWarn: value })` | User boolean toggle (on/off only; not keyed by threshold) | Yes (`this.ui.state.warn`) | Untouched |
| `content-components/usage_ui.js:361,392,398` | `usageWarn` boolean storage key | User boolean toggle (on/off only; no stored threshold number or "already warned" state) | Yes (`this.ui.state.warn`) | Untouched |
| `content-components/content_utils.js:17-43` | Legacy `getSeverityColor()`, `getSeverityColorForLimit()`, `getSeverityColorForRemaining()` reading `CONFIG.WARNING_THRESHOLD` / `CONFIG.CAUTION_THRESHOLD` | Defaults from `bg-components/utils.js` (not a user setting) | **No** (used only by legacy `usage_ui.js` / `length_ui.js`) | Untouched |
| `bg-components/utils.js:59-60` | `"WARNING_THRESHOLD": 0.9`, `"CAUTION_THRESHOLD": 0.7` | Hardcoded config defaults | **No** (legacy path only) | Untouched |
| `background.js:345-349,743-744` | `resetNotifThreshold` (default `100`) | User setting for **reset notifications** ("Notify when a limit resets"), separate from warning alerts | Separate background alarm logic | Untouched |

No stored user setting or persisted "already warned" state exists for the 80%/95% warning alert thresholds; `UsageChip.render()` only holds an in-memory `this.warning` string to avoid rewriting `this.status.textContent` when the message has not changed.

## Changes implemented
1. **`reference/settings.html`**: Updated `"Warn at 80% and 95%"` → `"Warn at 70% and 90%"`. Nothing else changed in `reference/*.html`.
2. **`content-components/usage_chip.js`**:
   - Defined `const SEVERITY_THRESHOLDS = { warning: 70, critical: 90 };` once and exported it alongside `getSeverity`, `getUsageWarning`, and `formatUsageWarnings`.
   - Updated `getSeverity(pct)` to read `SEVERITY_THRESHOLDS.critical` and `SEVERITY_THRESHOLDS.warning`.
   - Updated `CounterView.settings()` label to ``Warn at ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%``.
   - Extracted `getUsageWarning(meter, label)` and `formatUsageWarnings(meters, warnEnabled)` using `getSeverity(meter.percent)` and `SEVERITY_THRESHOLDS[level]`, so warning fires at `>= 70` (`<label> usage reached 70%`) and critical at `>= 90` (`<label> usage reached 90%`).
   - Kept the existing `if (warning !== this.warning)` dedupe check in `UsageChip.render()` intact so status updates fire per level transition without redundant DOM writes.
3. **`tests/severity.test.js`**:
   - Verified alert level matches severity level for `0, 69.9, 70, 79, 80, 89.9, 90, 94, 95, 100, null`.
   - Verified hidden meters and disabled warn toggle emit no alert text, and combined Session/Weekly alerts join with `' · '`.
   - Verified `CounterView.settings()` text comes from `SEVERITY_THRESHOLDS`, `usage_chip.js` has no stale `80%`/`95%`, and `reference/settings.html` matches.

# Files changed
- `reference/settings.html`
- `content-components/usage_chip.js`
- `tests/severity.test.js`
- `docs/reports/feat-unify-thresholds.md`

# How verified
- `npm run build:counter` → exited `0`, regenerated `build/{glance-strip,placements,settings}.html` (gitignored).
- `find . -name '*.js' -not -path './node_modules/*' -not -path './.git/*' -print0 | xargs -0 -n1 node --check && echo "ALL_JS_OK"` → exited `0` (`ALL_JS_OK`).
- `npm test` → exited `0`, all 13 test scripts passed (including `tests/severity.test.js` 5/5 and `tests/security.test.js` 13/13).
- Visual-diff checks (`PLAYWRIGHT_BROWSERS_PATH=build/browsers node scripts/visual-diff.mjs ...`):
  - `reference/glance-strip.html` vs `build/glance-strip.html` (`680×380`): **156 pixels differ (0.06%)** — **PASS** (<0.5%).
  - `reference/placements.html` vs `build/placements.html` (`720×300`): **104 pixels differ (0.05%)** — **PASS** (<0.5%).
  - `reference/settings.html` vs `build/settings.html` (`400×640`): **134 pixels differ (0.05%)** — **PASS** (<0.5%).
  - Leftover `diff.png` removed after checks.

# Not verified
- Live rendering and alert status transitions inside the real Claude Desktop app were not run (per task rules and AGENTS.md rule 4).
- `install.*`, `uninstall.*`, and real `desktop-injector.js --heal` were not run.
- Live before/after screenshots inside Claude Desktop were not captured (visual-diff against `reference/*.html` passed for all three screens; `reference/settings.html` and `build/settings.html` both updated identically for `"Warn at 70% and 90%"`).

# Findings needing a design decision
- **Existing `resetNotifThreshold` background setting (unrelated, untouched)**: `background.js` stores a numeric `resetNotifThreshold` (default `100`) used strictly to decide when a limit counts as "maxed" for the "Notify when a limit resets" alarm. It is not the warning alert threshold, and was left untouched.
- **No stored warning threshold**: `usageWarn` in `browser.storage.local` is a boolean toggle only, so unifying from 80%/95% to 70%/90% requires no storage migration.

# Risks
- Users accustomed to the `>= 80%` status text alert will now see `"Session usage reached 70%"` / `"Weekly usage reached 70%"` starting at 70% and `"90%"` starting at 90%, matching the amber/red bar transitions.
- Legacy `getSeverityColor()` in `content_utils.js` still reads `CONFIG.CAUTION_THRESHOLD` / `CONFIG.WARNING_THRESHOLD` (`0.7` / `0.9`), which match today's values by coincidence; if thresholds ever change again, `content_utils.js` / `bg-components/utils.js` would need a matching update separately.

# Noticed but not touched
- `content-components/content_utils.js` and `bg-components/utils.js` keep their existing `CAUTION_THRESHOLD: 0.7` / `WARNING_THRESHOLD: 0.9` legacy constants (not used by the v2 widget).
- `tests/settings-and-coldstart.test.js` still tests the legacy `getSeverityColor()` helper independently.
- `background.js` `resetNotifThreshold` (default `100`) remains independent of bar/alert severity thresholds.

# Steps for the user
Payload-only live test (touches only the user-owned runtime extension folder, no re-patching or re-signing needed):
1. Copy the single changed runtime JS file into your installed extension folder:
   - Source: `content-components/usage_chip.js`
   - Destination (macOS): `~/Library/Application Support/ClaudeCountUsage/extension/content-components/usage_chip.js`
   - Destination (Windows): `%APPDATA%\ClaudeCountUsage\extension\content-components\usage_chip.js`
2. Fully quit and reopen Claude Desktop (or reload the page in DevTools).
3. Open **Settings** from any placement (header / sidebar / composer) and confirm the Alerts toggle label reads **"Warn at 70% and 90%"**.
4. Confirm status alert text matches bar severity colors: no alert below `70%`, `"usage reached 70%"` at `70%`–`<90%` (warning amber), and `"usage reached 90%"` at `>= 90%` (critical red).

# Suggested next step
- Review and push `feat/unify-thresholds` (do not merge until reviewed).
- Run the payload-only copy check above in Claude Desktop and confirm the Settings label and alert behavior.
