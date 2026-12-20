Branch state — Started on `feat/heal-enable-only` at `main` (`c559e26`), with only the expected unstaged `heal/status.js` change. Preserved and completed it.

## Branch

`feat/heal-enable-only` · Commands `57d97cb` · Status `b543d95`. No switch, merge or push.

## Summary

Added macOS scheduler-only enable and disable commands with read-only previews. Enable checks the executable and patch, copies the runtime, then runs the copy from a temporary directory with only a system PATH. Registration requires exit 0 and `state: patched` because RunAtLoad can start a real heal immediately. The plist records `process.execPath`. Disable unloads and removes only the plist. Install and patch still default to heal off.

Status checks all seven files and the plist target independently, prints one command hint and warns about duplicate static verification failures when stderr goes to heal.log. Stdout alone does not duplicate those messages (`desktop-injector.js:2297–2305,2329–2332`).

### Step 1 — Runtime dependencies and updater analysis

The recursive scan found no missing relative imports. `desktop-injector.js` requires `ccu-update.js` and `heal/{check,runner,scheduler,status}.js`. Runner requires check, status requires check and scheduler, and `wrapper-runtime.js` requires the updater. Preview, copy and status now share the file list.

Real repair passes the installed `ClaudeCountUsage/extension` to `cmdInstall`, falling back to the script directory if absent. The runtime copy alone lacks the payload (`desktop-injector.js:2815–2816,2840–2845`). Install or update supplies manifest.json, background.js, bg-components, content-components, lib including dynamically loaded redact.js, shared, injections, tracker-styles.css and icon128.png (`scripts/build-package.js:24–36,71–79`, `wrapper-runtime.js:25–30`).

- **a.** Updates replace both extension/ and runtime/ and retain the root. They clear stale .new trees, remove prior .old trees, move current trees to .old and promote staged copies. Failed swaps attempt rollback. ZIP extraction uses a separate temporary directory that gets removed (`ccu-update.js:321–355,373–390,413–418`).
- **b.** The injector and heal modules leave the active runtime. They can remain in runtime.old until the next swap. The update ZIP includes only wrapper-runtime.js and ccu-update.js in runtime/ (`scripts/build-package.js:36,71–84`).
- **c.** Install and patch restore the agent files after installation only with `--with-heal`. A real repair sets it false. The new enable command can restore them separately (`desktop-injector.js:1275–1299,2281,2406,2434–2439,2462–2464,2526,2536–2538,2556,2840–2842`).
- **d.** With working Node and a missing script, the expected result is exit 1 and a Node `Cannot find module` / `MODULE_NOT_FOUND` error on stderr, routed to heal.log if writable. No heal logger starts. This is inferred, not live-tested (`heal/scheduler.js:38–58,110–119`).

## Files changed

`desktop-injector.js`, `heal/status.js`, `package.json`, `tests/heal-enable.test.js`, `tests/heal-status.test.js`, `docs/reports/feat-heal-enable-only.md`.

## How verified

On macOS arm64, all 57 JavaScript files passed `node --check`. All 14 permitted test scripts passed individually, including 6 enable and 10 status tests. Injected filesystem and process calls covered refusal, registration, previews and removal. Installer, signing and Claude-control spies recorded zero calls.

## Not verified

Excluded only `tests/security.test.js` and skipped aggregate `npm test`. Lines 42–44 mock curl and set TMPDIR but run the repository’s install.command with inherited HOME. No live installer, copied CLI, launchctl, Claude or network operations. No macOS x64, Windows or Linux testing.

## Risks

A successful dry-run does not validate repair assets. After an update, extension/ may lack wrapper-runtime.js and ccu-update.js, which `installUserRuntime` expects there (`desktop-injector.js:1280–1296`). A failed self-check leaves copied files in place. Existing unload logic ignores unload errors (`heal/scheduler.js:143–147`).

## Noticed but not touched

The updater, release packaging, payload and UI are unchanged.

## Findings needing a design decision

Updates and real repairs can remove the active scheduler script. Consider a dedicated agent directory outside both swapped trees, migrate the plist, and have repairs source runtime helpers from runtime/ separately from extension/.

## Suggested next step

Verify the scheduler on a patched Mac and decide how to preserve it across updates.

## Steps for the user

Run in order from the repository. Only run the start command if the preceding status still shows patched, the runtime is complete and the plist script exists. It invokes a real heal and should be a no-op while patched.

```sh
node desktop-injector.js --heal-status
node desktop-injector.js --enable-heal-only --print-only
node desktop-injector.js --enable-heal-only
node desktop-injector.js --heal-status
launchctl start com.claude-count-usage.heal
node desktop-injector.js --heal-status
node desktop-injector.js --disable-heal
```
