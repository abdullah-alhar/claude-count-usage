Branch state — Created `fix/heal-agent-dir` from clean local `main` at `ec6055e`. No merge or push.

## Branch

`fix/heal-agent-dir` · Installer `259993e` · Tests `c6b0d0a`

## Summary

Opt-in enablement stages seven JavaScript files and VERSION in a sibling directory, verifies every byte, then promotes the directory to `heal-agent/`. The previous copy stays in `heal-agent.prev` until the isolated dry-run confirms a patched app. A failed check restores the previous copy before registration.

Status reports the checked directory, missing files, VERSION mismatches and missing or out-of-directory plist targets. Launchd writes stdout and stderr to `logs/heal-launchd.log`. The internal logger keeps `logs/heal.log`. Disable preserves the agent unless explicitly passed `--purge`. Both modes support preview.

The updater swaps only extension and runtime trees and their staging and backup directories (`ccu-update.js:321–355,373–389`). No updater change was needed. Repair reads only the two runtime helpers from the agent before calling `installUserRuntime`. Matching payload realpaths skip extension writes and deletion.

## Files changed

`desktop-injector.js`, `heal/scheduler.js`, `heal/status.js`, `package.json`, `tests/heal-agent.test.js`, `tests/heal-enable.test.js`, `tests/heal-status.test.js`, `docs/reports/fix-heal-agent-dir.md`. No UI or payload changes.

## How verified

On macOS arm64, all 58 JavaScript files passed `node --check`. Full `npm test` passed all 16 scripts with fresh temporary HOME and TMPDIR. The six new tests cover registration, update survival, rollback, status, self-copy and purge. Visual diff was unnecessary because no UI changed.

Before testing, I confirmed `tests/security.test.js` matched `12f655b` and used a temporary installer copy, isolated HOME, TMPDIR and XDG directories, and mocked curl that triggers checksum rejection. All 13 security tests passed.

I printed and compared the real `ls -la` listings immediately before and after the suite. Both were byte-for-byte identical.

| Directory | Before | After |
|---|---|---|
| `~/Library/Application Support/ClaudeCountUsage` | 7 entries, no heal-agent | Same 7 entries and metadata |
| `~/Library/LaunchAgents` | 5 plists, no heal plist | Same 5 plists and metadata |

## Not verified

No live registration, launchctl, real installer or real heal ran. The self-check process was mocked. Windows, Linux and macOS x64 were untested. Directory listings do not verify nested file contents.

## Risks

Promotion uses two renames. An interruption can leave a previous copy. If both copies remain, re-enablement stops for inspection. Existing plists retain their old paths until explicitly re-registered.

## Noticed but not touched

Xcode emitted file-event and cache-directory warnings during the passing suite.

## Suggested next step

Review the preview paths before deciding whether to enable the agent.

## Steps for the user

```sh
node desktop-injector.js --heal-status
node desktop-injector.js --enable-heal-only --print-only
```

Confirm ProgramArguments points to `ClaudeCountUsage/heal-agent/desktop-injector.js` and both output paths end in `logs/heal-launchd.log`.
