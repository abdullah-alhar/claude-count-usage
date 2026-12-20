## Branch

`feat/doctor` from local `main` at `4c64462`. Implementation `5a87030`, tests `57fc375`. No merge or push.

## Summary

`node desktop-injector.js doctor` prints a read-only macOS report with Claude’s version, patch marker, Info.plist and ASAR header hashes, signature verification, quarantine flags, heal agent files and version, LaunchAgent registration and load state, latest Claude crash filename, and up to 50 nonempty heal.log lines. It never opens crash report contents. No reinstall or scheduler change is needed.

## Files changed

`desktop-injector.js`, `heal/check.js`, `heal/status.js`, `tests/doctor.test.js`, `package.json`, `README.md`, `docs/reports/feat-doctor.md`.

## How verified

On macOS arm64, all 59 JavaScript syntax checks and all 17 npm test scripts passed with fresh HOME and TMPDIR. Six doctor tests covered exact header bytes, missing and damaged archives, failed probes, agent state, privacy and unsupported platforms. The isolated security test matched `12f655b`. The real ClaudeCountUsage and LaunchAgents listings were identical before and after. No UI changes required visual diffs.

## Not verified

The macOS commands were mocked. Live doctor output, real auto-update recovery and macOS x64 remain unverified. Doctor reports Windows as unsupported.

## Risks

Review logs before sharing. The report masks the home path, URLs, emails and common credentials, but arbitrary text can still contain private details. An unknown check needs investigation.

## Noticed but not touched

Both Terminal and Git showed the previous wording branch still unmerged. The doctor branch was created directly from main and keeps the existing 20-line default for heal status. Xcode printed cache and file-event warnings during the passing suite.

## Suggested next step

Verify doctor on the current branch. Keep the existing agent enabled. After the next real Claude update, run doctor again and record whether the bars returned.

## Steps for the user

```sh
cd ~/Documents/claude-count-usage
node desktop-injector.js doctor
```

For the previously reported healthy setup, expect patched, matching hashes, codesign pass, quarantine absent, a complete agent and a loaded job. If a check fails, share the reviewed output before changing the installation.

After review, merge the wording branch first.

```sh
git switch main
git merge --no-ff --no-edit chore/heal-status-wording
git status --short
```

Only continue if the merge succeeds and status is empty.

```sh
git merge --no-ff --no-edit feat/doctor
git status --short
```

Expect a successful merge and empty status.
