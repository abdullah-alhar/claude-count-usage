# fix/ci-flaky-release

## Branch
`fix/ci-flaky-release`, from `origin/main` (d562f26). Not pushed.

## Summary
Recent Release runs on `main` failed for three different reasons:

1. **No macOS runner (the latest run, 51263953585).** GitHub cancelled `macos-15` after 15 minutes: "The job was not acquired by Runner of type hosted even after multiple attempts". No step ran, so our code was not the cause. This is GitHub capacity and cannot be fixed in the repo. Markdown-only pushes to `main` no longer start the Release workflow, so fewer jobs wait for these runners.
2. **Flaky test (run 51263910216, Ubuntu).** `bard-timeline.test.js` waited a fixed 50 ms for gzip decoding. It now waits for the result, for up to 5 seconds. Fixed.
3. **Tag creation blocked (runs 51263229519 and 51262668120).** HTTP 422: the "Release tags" ruleset lets only repository admins create `v*` tags, so the workflow token cannot. Needs the owner (see Suggested next step).

## Files changed
`.github/workflows/release.yml`, `tests/bard-timeline.test.js`, this report.

## How verified
- With gzip decoding delayed by 200 ms, the old test fails and the new one passes. The new test also passed 100 of 100 normal runs.
- All 20 files from `npm test` (run in parallel, each with a temp HOME), all Go and parity tests, and `node --check` on every tracked `.js` file passed.
- The workflow file parses as YAML.

## Not verified
The workflow change has not run on GitHub. Tests ran only on this Mac, not on Windows, Linux or Intel.

## Risks
- A markdown-only push to `main` no longer retries a failed release. Use "Run workflow" or push the tag.
- GitHub can still run out of macOS arm64 runners. Then re-run the failed jobs.

## Noticed but not touched
Until v2.0.2 is published, every non-docs push to `main` will still fail at the tag step.

## Suggested next step
Merge this branch, then create the tag as an admin. This publishes v2.0.2:

    git fetch origin && git tag v2.0.2 origin/main && git push origin v2.0.2
