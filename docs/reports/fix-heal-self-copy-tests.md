## Branch

`fix/heal-self-copy-tests` from clean `main` at `66ff085`. No merge or push.

## Summary

The existing self-copy test already checked zero payload writes and deletions for the installed extension and a symlink to it. I made its name searchable and added a separate test that verifies a different source replaces stale files and copies four payload files byte-for-byte. Production behavior is unchanged.

## Files changed

- `tests/heal-agent.test.js`
- `docs/reports/fix-heal-self-copy-tests.md`

## How verified

All 58 JavaScript syntax checks and all 16 npm test scripts passed on macOS arm64 with fresh temporary HOME and TMPDIR. The isolated security fixture matched `12f655b`. The real ClaudeCountUsage and LaunchAgents directory listings were identical before and after. No UI changed.

All seven agent tests passed.

- preview and registration select a complete, versioned agent and a separate launchd log
- package update and normal installation replace payload trees without changing the agent
- bad bytes and a failed self-check both preserve the previous agent
- status identifies a missing module, wrong VERSION and escaped script
- different payload realpaths replace the installed extension with the source files
- self-copy guard skips payload writes and deletions for the same realpath and its alias
- disable preserves agent unless explicitly purged, including when already disabled

## Not verified

Real Claude update recovery, live 70/90 colors, macOS x64 and Windows x64/ARM remain unverified. This test-only change needs no installation.

## Risks

The agent watches `/Applications` and has a 30-minute interval. A one-minute recovery is a test target. Heal defers while Claude is running.

## Noticed but not touched

`docs/PLAN.md` still lists self-heal as pending and puts crashes and Windows first. The merged code confirms the agent exists. AGENTS.md reserves real-machine installer checks for the user. Xcode emitted file-event and cache warnings during the passing suite.

## Suggested next step

Collect evidence after the next real update. The next two branches are `chore/heal-status-wording` for never-enabled installs and `feat/doctor` for read-only diagnostics. Go replacement waits for real recovery and about a week of Node stability.

## Steps for the user

After the next Claude update, quit with Cmd+Q, relaunch and record whether the bars return within about a minute. Run this from Terminal and review the output for private details before sharing.

```sh
cd ~/Documents/claude-count-usage
node desktop-injector.js --heal-status
D="$HOME/Library/Application Support/ClaudeCountUsage/logs"
tail -n 50 "$D/heal.log" "$D/heal-launchd.log"
codesign --verify --deep --strict /Applications/Claude.app
echo "exit=$?"
```

Expect a patched marker and `exit=0`. If the bars are missing, share the output before reinstalling.
