Branch state: `fix/peak-window-pacific` created from clean `main` at `7c93b4f`. Payload/UI files only; no installer files changed. Not pushed, not merged.

# Branch

`fix/peak-window-pacific` (branched from `main` at `7c93b4f`; working tree clean at start). Commits: `bc37e6c` `fix: compute PEAK window in Pacific time`, `552405a` `test: cover Pacific peak window and DST boundaries`, plus this report.

# Summary

Replaced the fixed-UTC PEAK window with a DST-aware Pacific-time window. `shared/dataclasses.js` now defines the window once with `PEAK_START_HOUR_PT = 5`, `PEAK_END_HOUR_PT = 11`, and `PEAK_TIMEZONE = 'America/Los_Angeles'`, and exposes a pure `isPeakHour(date)` with no DOM access. It converts the instant with `Intl.DateTimeFormat` using `timeZone: PEAK_TIMEZONE`, `weekday`, `hour`, and `minute` (`hourCycle: 'h23'`), returning true only Monday-Friday from 05:00:00 up to but not including 11:00:00 Pacific. Saturdays and Sundays are never peak; invalid dates, NaN, null, undefined, and errors return false without throwing. `isPeakHours()` now simply returns `isPeakHour(new Date())`, so the badge condition and existing callers keep their previous shape. The stale `weekdays 1pm-7pm GMT` comment is replaced with the Pacific-time rule. Regenerated `content-components/ui_dataclasses.js` with `node scripts/build-dataclasses.js`.

The PEAK badge's other conditions are unchanged in `content-components/usage_chip.js`: setting on, a numeric session percentage, and no extra-credit spending. No colors, layout, wording, reference HTML, or build files changed. No countdown or displayed text was found that prints the window in local time, so no text derivation was needed.

## Step 0: every place the peak window is computed or described

- `shared/dataclasses.js` (source of truth): previously the stale comment `// Check if current time is during Anthropic's peak hours (weekdays 1pm-7pm GMT)` and UTC code using `getUTCDay()` / `getUTCHours()` with `hour >= 12 && hour < 18`. This file also uses `isPeakHours()` in `UsageData.getEstimatedTokensRemaining()` to divide the session cap by `CONFIG.PEAK_SESSION_MULTIPLIER` (1.5 in `bg-components/utils.js`). Updated to the Pacific-time constants and pure `isPeakHour(date)`; `isPeakHours()` delegates to it.
- `content-components/ui_dataclasses.js`: generated copy of `shared/dataclasses.js` loaded by the content scripts; regenerated from the source and now carries the same function and fixed comment.
- `content-components/usage_chip.js`: badge visibility at `const peak = showPeakBadge && meters[0].percent != null && isPeakHours() && !data.isSpendingCredits(currentModel);` (left unchanged apart from the underlying `isPeakHours()` behavior). Expanded details note says `Peak hours: your session drains faster right now.` and settings says `PEAK badge`; neither contains window hours.
- `content-components/usage_ui.js`: imports `isPeakHours()`; uses it for the session-cap tooltip estimate, initializes `wasPeakHours`, and re-renders when `checkPeakHoursChange()` detects a flip. No peak-window hours or countdown text is displayed there.
- `shared/localization.js` and generated `content-components/localization.js`: `usage.tooltip_peak` templates (`Session limit reduced during peak times:\n{start} - {end}, weekdays` and translations) contain `{start}`/`{end}` placeholders, but no code calls this key (grep found no callers). They contain no hardcoded hours and were left untouched.
- `reference/glance-strip.html`, `reference/placements.html`, `reference/settings.html`: show the PEAK badge/label and the static `Peak hours: your session drains faster right now.` note; no window hours or countdown. Unchanged.
- `scripts/build-counter.mjs` and gitignored `build/*.html`: previews force `peak: true`; no live window computation. Unchanged.
- Tests and fixtures: `tests/fixtures/counter.html` stubs `isPeakHours=()=>true`, `tests/usage-notice.test.js` stubs `isPeakHours: () => false`, and `tests/severity.test.js` passes `peak: true`; none previously asserted the time window. Added `tests/peak-window.test.js`.
- Description-only occurrences in docs: `docs/PLAN.md` and `docs/reports/chore-heal-status-wording.md` / `docs/reports/chore-docs-refresh.md` describe the old UTC window and comment mismatch. Left untouched per scope.

# Files changed

- `shared/dataclasses.js` — added the Pacific peak constants, pure `isPeakHour(date)`, `isPeakHours()` delegation, fixed comment, and conditional CommonJS export for tests.
- `content-components/ui_dataclasses.js` — regenerated content-script copy.
- `tests/peak-window.test.js` — new fixed-instant tests for winter PST, summer PDT, weekends, DST boundaries, exact 05:00/11:00 boundaries in both offsets, invalid dates, and source/generated sync.
- `package.json` — registered `tests/peak-window.test.js` in `npm test`.
- `docs/reports/fix-peak-window-pacific.md` — this report.

# How verified

- `node --check` on all 63 `.js` files: 0 failures.
- `node tests/peak-window.test.js`: 8 passed, 0 failed.
- Full `npm test` with a temporary `HOME` and `TMPDIR`: exit code 0, all 18 test scripts passed (including the new peak-window tests).
- No `reference/*.html` or `build/*.html` files changed, so the three visual-diff checks were not run (none changed).
- No installer, heal, or launchctl command was run; the real machine was not touched.

# Not verified

- Live PEAK badge behavior in Claude Desktop was not run (no live app or machine command per rule 4).
- The exact Chromium/Electron `Intl` timezone data in the installed app was not exercised; Node test runtime passed all Pacific/DST cases.
- macOS x64 and Windows x64/ARM were not tested.
- No UI changed, so no new screenshots were needed.

# Risks

- `Intl.DateTimeFormat` now depends on IANA timezone data being available in the runtime. If it throws or lacks the timezone, `isPeakHour` returns false and the badge stays hidden rather than throwing.
- The same `isPeakHours()` function drives the legacy session-cap estimate and peak-change rerender, so those now use the Pacific window too (consistent with the badge, but a behavior change from fixed UTC outside summer).
- `docs/PLAN.md` still contains the old "Known inconsistency" note and was not updated in this payload-only branch.

# Noticed but not touched

- `docs/PLAN.md` and older reports still describe the old UTC/comment disagreement.
- The unused `usage.tooltip_peak` localization template with `{start}`/`{end}` placeholders remains in `shared/localization.js` and `content-components/localization.js`; no caller displays it. If it is ever wired up, its times should be derived from the same Pacific constants/timezone rather than hardcoded hours.
- Existing test stubs for `isPeakHours` in `tests/fixtures/counter.html` and `tests/usage-notice.test.js` remain as-is.

# Steps for the user

Payload-only live test (user-run; no installer, heal, or launchctl needed). Back up the two destination files first if you want an easy restore.

1. Copy only these two changed payload files into the installed extension folder (both macOS and Windows destinations listed):
   - Source `content-components/ui_dataclasses.js`
     - macOS destination: `~/Library/Application Support/ClaudeCountUsage/extension/content-components/ui_dataclasses.js`
     - Windows destination: `%APPDATA%\ClaudeCountUsage\extension\content-components\ui_dataclasses.js`
   - Source `shared/dataclasses.js`
     - macOS destination: `~/Library/Application Support/ClaudeCountUsage/extension/shared/dataclasses.js`
     - Windows destination: `%APPDATA%\ClaudeCountUsage\extension\shared\dataclasses.js`
   - macOS example from the repo root:
     ```bash
     EXT="$HOME/Library/Application Support/ClaudeCountUsage/extension"
     cp content-components/ui_dataclasses.js "$EXT/content-components/ui_dataclasses.js"
     cp shared/dataclasses.js "$EXT/shared/dataclasses.js"
     ```
2. Fully quit and reopen Claude Desktop so the background service worker and content scripts reload.
3. Keep the PEAK badge setting on, make sure a numeric session percentage is shown, and have no extra-credit spending. The badge should follow weekdays 05:00-11:00 Pacific: in winter (PST) hidden at 04:59 PT / 12:59Z, visible at 05:00 PT / 13:00Z through 10:59 PT / 18:59Z, hidden at 11:00 PT / 19:00Z; in summer (PDT) hidden at 04:59 PT / 11:59Z, visible at 05:00 PT / 12:00Z through 10:59 PT / 17:59Z, hidden at 11:00 PT / 18:00Z; never visible Saturday or Sunday.
4. Confirm colors, layout, wording, and the other PEAK badge conditions are unchanged. To revert, copy the backed-up files back or reinstall the previous payload.

# Suggested next step

Review and merge `fix/peak-window-pacific` after the payload-only check; then update the obsolete PEAK "Known inconsistency" note in `docs/PLAN.md` in a separate docs change if desired.
