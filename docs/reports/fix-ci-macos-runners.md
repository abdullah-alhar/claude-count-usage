# fix/ci-macos-runners

## Branch
`fix/ci-macos-runners`, from `origin/main`.

## Summary
GitHub often has no free Apple Silicon (`macos-15`) runner and gives up after 15 minutes. In recent runs, Apple Silicon jobs got no machine 9 times out of 32. Intel jobs got one 22 times out of 22.

- CI and Release no longer use Apple Silicon runners. The release build and its CI check now run on `macos-15-intel`. Go cross-compiles, so the Apple Silicon downloads are still built.
- Apple Silicon tests moved to a separate workflow, `macos-arm64.yml`. It runs every Monday and from the "Run workflow" button, and cannot block a release.
- A test fails if CI or Release uses an Apple Silicon runner again.

## Files changed
`.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/workflows/macos-arm64.yml` (new), `tests/ci-workflow.test.js`, this report.

## How verified
- All 20 files from `npm test`, `tests/ci-workflow.test.js`, all Go and parity tests, and `node --check` passed on an Apple Silicon Mac.
- The full release build, without signing and publishing, passed in a temporary copy on the same Mac.
- All three workflow files parse as YAML.

## Not verified
The signing and publish steps on an Intel runner. The new workflow, which GitHub can only start once it is on `main`.

## Risks
- Pull requests and releases are no longer tested on Apple Silicon automatically. Run "macOS Apple Silicon" by hand before a release.
- That workflow can still go red when GitHub has no free machine.

## Noticed but not touched
- `tests/ci-workflow.test.js` is not part of `npm test`, so CI does not run it.
- The Release workflow still cannot create `v2.0.2` (HTTP 422, "Release tags" ruleset).

## Suggested next step
Merge, then create the tag as an admin. This publishes v2.0.2:

    git fetch origin && git tag v2.0.2 origin/main && git push origin v2.0.2
