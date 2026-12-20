Two sections apply: workflow rules (how to work) and v2 implementation rules (how the UI must look and behave). Follow both. For how the UI looks and where it is placed, the v2 rules win. For branches, safety and reporting, the workflow rules win. If they conflict, stop and list the conflict in your report instead of choosing silently.

# Agent Workflow Rules

1. One branch per task, from `main`, named `type/short-name` (`fix/`, `feat/`, `chore/`). Never commit to `main`. Never merge. Never force-push.
2. Do exactly what the task says. No drive-by refactors or renames. Anything useful you notice but were not asked to fix goes under "Noticed but not touched" in your report.
3. Do not mix installer changes (`desktop-injector.js`, install/uninstall scripts) and payload/UI changes in one branch unless the task explicitly says so.
4. SAFETY: never run `install.*`, `uninstall.*`, or `desktop-injector.js` against the real machine. They patch or delete the user's real Claude Desktop. Only do read-only inspection, unit tests, or operations on a temporary copy of a file. If a task needs a real run, stop and ask the user to run it and paste the output.
5. Do not guess facts about Claude Desktop or Electron internals. If unsure, add a diagnostic log line or a doctor-style check instead of assuming.
6. Match the existing code style. Add no new dependencies without asking. Exception: playwright, pixelmatch and pngjs as devDependencies are pre-approved, because the v2 'Verify before saying done' section requires them.
7. Verify before reporting: run `node --check` on every `.js` file and the tests in `tests/` (use the script in `package.json` if one exists). For UI changes, include before/after screenshots. For installer changes, state which OS/arch you could not test. For any branch that changes UI, also run the reference visual-diff checks from the v2 section and put the pass/fail numbers in the report.
   npm test must not read or write the real HOME; tests that run installer scripts must use a temp HOME.
8. Small commits with conventional messages (`fix:`, `feat:`, `chore:`, `docs:`).
9. At the end of every task, write `docs/reports/<branch-name>.md` and print the same text in chat, with these sections: Branch, Summary, Files changed, How verified, Not verified, Risks, Noticed but not touched, Suggested next step. The user will paste it to the reviewer.
10. If a task prompt conflicts with these rules, stop and ask.
11. Never run a command that can discard work (git switch -f, git checkout -f, git checkout -- <path>, git reset --hard, git clean, git stash drop, git branch -D) without first showing the user exactly what would be lost and getting an explicit yes. If a branch switch is blocked by local changes, or you find yourself on an unexpected branch, stop and ask.

---

# Usage Counter v2: implementation rules

`reference/*.html` is the design. Port it exactly; do not redesign.

## Behavior (these were broken in v1, fix them)
1. One component, three placements (header / sidebar / above composer). The SAME data and the SAME controls appear in all three.
2. The glance strip is always visible: PEAK badge, Session % + bar + time left, Weekly % + bar + time left. The user must never have to click to see PEAK or the percentages.
3. The gear (settings) and refresh buttons are visible in EVERY placement. Settings must open from every placement.
4. Expanding (chevron) opens INLINE and pushes content. Do not use a floating popover that covers chat text or the sidebar. In the header placement, a dropdown anchored under the pill is allowed, but it must not cover the pill or the gear.
5. Settings is a compact 400px panel anchored next to the widget, never a full-height modal that hides the widget. Changing Placement applies instantly (no reload) and the widget visibly moves behind/beside the panel.
6. Never overlap or hide claude.ai controls (model picker, share, panel toggle). If the chosen placement would collide, shift the widget; do not cover them.
7. Do not show the same data twice (v1 showed a chip AND the bars in the sidebar).

## Technical
- Render inside a Shadow DOM root (`attachShadow({mode:'open'})`); load Inter and JetBrains Mono inside it.
- Copy markup and every style value from `reference/*.html` exactly (px, hex, radius, weight). Only data-bound values change: percentages, bar widths, times, PEAK visibility, toggle state.
- Keep element types and aria attributes (`role="switch"`, `aria-pressed`, `aria-expanded`).

## Verify before saying done
`npm i -D playwright pixelmatch pngjs && npx playwright install chromium`
`node scripts/visual-diff.mjs reference/glance-strip.html build/glance-strip.html 680 380` (same for placements 720x300, settings 400x640). Must pass (<0.5% pixels). Then manually test: switch all 3 placements, open settings from each, expand/collapse, confirm nothing covers claude.ai UI.

## Tokens
bg #0E0E10 · surface #16161A · card #1A1A1E · border #2C2C32 · text #ECECEE · muted #A3A3AD/#8E8E98 · session #E8875F · weekly #7FA3FF · switch #5B7FE0 · peak #FFB08F on #3A2218
severity: normal (session #E8875F · weekly #7FA3FF) · warning #F2B84B (70% to <90%) · critical #E5534B (90%+)
