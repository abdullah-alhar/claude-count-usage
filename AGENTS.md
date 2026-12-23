Two sections apply: workflow rules (how to work) and v2 implementation rules (how the UI must look and behave). Follow both. For how the UI looks and where it is placed, the v2 rules win. For branches, safety and reporting, the workflow rules win. If they conflict, stop and list the conflict in your report instead of choosing silently.

# Agent Workflow Rules

1. One branch per task, from `main`, named `type/short-name` (`fix/`, `feat/`, `chore/`). Never commit to `main`. Never merge. Never force-push.
2. Do exactly what the task says. No drive-by refactors or renames. Anything useful you notice but were not asked to fix goes under "Noticed but not touched" in your report.
3. Do not mix installer changes (`desktop-injector.js`, install/uninstall scripts) and payload/UI changes in one branch unless the task explicitly says so.
4. SAFETY: never run `install.*`, `uninstall.*`, or `desktop-injector.js` against the real machine. They patch or delete the user's real Claude Desktop. Only do read-only inspection, unit tests, or operations on a temporary copy of a file. If a task needs a real run, stop and ask the user to run it and paste the output.
5. Do not guess facts about Claude Desktop or Electron internals. If unsure, add a diagnostic log line or a doctor-style check instead of assuming.
6. Match the existing code style. Add no new dependencies without asking. Exception: playwright, pixelmatch and pngjs as devDependencies are pre-approved, because the v2 'Verify before saying done' section requires them.
7. Verify before reporting: run `node --check` on every `.js` file and the tests in `tests/` (use the script in `package.json` if one exists). For UI changes, include before/after screenshots. For installer changes, state which OS/arch you could not test. For any branch that changes UI, also run the visual-diff and ui-check steps from the v2 section and put the pass/fail numbers in the report.
   npm test must not read or write the real HOME; tests that run installer scripts must use a temp HOME.
8. Small commits with conventional messages (`fix:`, `feat:`, `chore:`, `docs:`).
9. At the end of every task, write `docs/reports/<branch-name>.md` and print the same text in chat, with these sections: Branch, Summary, Files changed, How verified, Not verified, Risks, Noticed but not touched, Suggested next step. The user will paste it to the reviewer.
10. If a task prompt conflicts with these rules, stop and ask.
11. Never run a command that can discard work (git switch -f, git checkout -f, git checkout -- <path>, git reset --hard, git clean, git stash drop, git branch -D) without first showing the user exactly what would be lost and getting an explicit yes. If a branch switch is blocked by local changes, or you find yourself on an unexpected branch, stop and ask.

---

# Usage Counter v2: implementation rules

`reference/*.html` is the approved design. The counter should look like part of Claude. Do not redesign it without the owner's approval.

## Behavior
1. One component, three placements (sidebar / header / message box, called `composer` in code). The SAME data and the SAME controls appear in all three.
2. Always visible: Session % + bar + time left, Weekly % + bar + time left, and the Peak badge during peak hours. No click needed.
3. Refresh and gear are visible in EVERY placement. Settings must open from every placement.
4. There is no expand arrow. Extra detail (estimated tokens, reset time, what Peak means, what a button does) goes in the hover card. The card sits outside the counter, ignores clicks, and also opens by keyboard focus.
5. Token totals are estimates and must say so. Claude reports only percentages.
6. With no reading yet, show a short sentence instead of empty bars.
7. Settings is a 340px panel next to the counter. It must not cover the counter, and must not move or resize while Claude re-renders, on scroll, or when switching to "More options". It may move only when the window is resized or the counter would be under it. Changing placement applies instantly.
8. Never overlap or hide claude.ai controls (model picker, share, panel toggle). In the header, use only free space; if there is none, fall back to the message box.
9. Do not show the same data twice.

## Technical
- Render inside a Shadow DOM root (`attachShadow({mode:'open'})`).
- Inherit font and text color from Claude. Load no web fonts. Mix tints from `currentColor`, so light and dark mode both work. Only popups use a fixed surface, chosen by `CounterView.syncTheme`.
- Keep element types and aria attributes (`role="switch"`, `aria-pressed`, `aria-label`).
- After changing shipped files, run `go run ./cmd/genpayload . payload/files`.

## Verify before saying done
`npm i -D playwright pixelmatch pngjs && npx playwright install chromium`
1. `node scripts/build-counter.mjs`, then `node scripts/visual-diff.mjs reference/glance-strip.html build/glance-strip.html 680 380` (same for placements 720 300, settings 400 640). Must pass (<0.5% pixels).
2. `node scripts/ui-check.mjs` must report 0 failures. It covers all placements, light and dark, and four window sizes.
3. Only after an approved design change: `node scripts/build-reference.mjs`.

## Tokens
normal bar #D97757 · switch #2c84db
warning (70% to <90%): dark #F2B84B, light #9A6700 · critical (90%+): dark #F0716A, light #C2362E
popup surface: dark #2b2b2a, light #fff · everything else is mixed from Claude's text color
