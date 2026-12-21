## Branch

`chore/docs-refresh` from clean `main` at `fd9ab8b`. Docs only. No merge or push.

## Summary

Refreshed `docs/PLAN.md` to match the merged code and reports in `docs/reports/`. Marked done: self-heal detect (macOS), heal status and wording, scheduler-only enable/disable, heal-agent directory, doctor, usage-values cache, UI header overlap, title anchor, severity colors, unified 70/90 thresholds, test isolation and the test-only Go parity harness. Marked Windows items `skipped (no Windows machine)` and `fix/mac-crash-on-open` as `not reproduced`. Kept production Go rewrite pending and added the requested **Open evidence** section for real macOS update recovery and one week of Node stability.

Added the requested **Known inconsistency** note to `docs/PLAN.md`: the PEAK badge code window (weekdays 12:00-18:00 UTC, Sunday excluded) disagrees with a source comment (13:00-19:00 GMT); no change made yet. Left `docs/reports/chore-heal-status-wording.md` untouched.

`.gitignore` already had `.DS_Store` and `__MACOSX/`, so it was not changed. No `.DS_Store` files are tracked in Git.

## Files changed

- `docs/PLAN.md` — updated roadmap statuses, open evidence and known inconsistency.
- `docs/reports/chore-docs-refresh.md` — this report.

## How verified

- All 62 `.js` files passed `node --check` (0 failures).
- Full `npm test` passed all 17 scripts with a temporary `HOME` and `TMPDIR` (exit code 0).
- `git ls-files` found no tracked `.DS_Store` files; `.gitignore` already contains `.DS_Store` and `__MACOSX/`.
- Confirmed `docs/reports/chore-heal-status-wording.md` was not modified.

## Not verified

No live Claude Desktop or real-machine command was run. Real macOS update recovery, one week of Node stability, live 70/90 colors, macOS x64 and Windows x64/ARM remain unverified. This docs-only change has no UI to screenshot or visually diff.

## Risks

`docs/PLAN.md` reflects the reports merged on `main` at `fd9ab8b`; later merges or live evidence will need another status update. The PEAK badge window/comment disagreement remains in the code and is documented only.

## Noticed but not touched

- Rows 15 and 16 (`fix/ui-idempotent-mount`, `feat/ui-unify`) are marked partial/open because no merged report records their full original scope complete.
- Local unmerged branch `chore/go-repack-edge-cases` is not on `main` and is therefore not reflected in the Go parity status.
- No `.DS_Store` files are tracked, so nothing was listed or deleted.

## Suggested next step

Review and merge this docs refresh. Collect the open evidence after the next real Claude update, keep Node as the production installer until recovery and about a week of stability are confirmed, and handle the PEAK badge disagreement in a separate approved change.
