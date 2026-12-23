# chore/docs-cleanup

## Branch
`chore/docs-cleanup`, from `feat/hover-tips`, because the docs describe that design. Not pushed. Merge `feat/hover-tips` first.

## Summary
- `AGENTS.md`: the UI rules now describe the new design. Workflow and safety rules are unchanged, except that rule 7 also names the new UI check.
- `README.md`: shorter, for users. Developer parts moved to `docs/`.
- New: `docs/ROADMAP.md` (open work), `docs/RELEASING.md`, `docs/GO-CLI.md`. `docs/README.md` is the index.
- `CHANGELOG.md` has a 2.0.2 entry. `PRIVACY.md` lists every GitHub host.
- `tracker-styles.css`: unused styles removed.
- New `scripts/ui-check.mjs` and `scripts/build-reference.mjs`, so the UI checks can be repeated.

## Files changed
Deleted: `docs/PLAN.md`, `BASELINE.md`, `UI-AUDIT.md`, `GO-PREP.md`, `GO-PORT-PLAN.md`, `GO-PORT-STATUS.md`, `NOTES-FOR-OWNER.md`, the reports of merged branches, `icon.png`, `icon.ico`, `uninstall_icon.*`. All are still in the git history. Also deleted: the uncommitted review report; its open points are in the roadmap.

## How verified
`npm test`, `go vet`, `go test`: passed. `ui-check`: 388 checks, 0 failures. Visual diff: 0.00% on all three. No broken links between docs. Two test blocks that only checked deleted styles were removed.

## Not verified
Real Claude Desktop. The page styles that stayed were chosen by searching the code for their names.

## Risks
Links from outside to the deleted docs will stop working.

## Noticed but not touched
Ignored local files on this computer (`build/`, `dist/`, old installers). They are not in git, so deleting them cannot be undone.

## Suggested next step
Merge order: `fix/installer-high`, `fix/payload-high`, `feat/hover-tips`, `chore/docs-cleanup`. Then follow `docs/RELEASING.md`.
