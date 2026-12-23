# Roadmap

Only open work. Finished work is in the [changelog](../CHANGELOG.md).

## Needs a real machine

- **After a real Claude update on Mac:** check that the counter comes back. Save the output of `--heal-status`, `doctor`, `heal.log` and `codesign --verify --deep --strict /Applications/Claude.app`.
- **Go installer:** replace the Node.js installer only after that check and about a week of stable use.
- **Windows:** nothing has been run on real Windows hardware. One Windows 11 x64 PC stopped with an Electron integrity error after install; another showed no counter.
- **Mac:** a "quit unexpectedly" after install was reported and never reproduced.
- **New design:** check it in the real Claude Desktop, in light and dark mode.

## Security

- The re-signed Mac app is trusted by name only, so another program using that name could read the "Claude Safe Storage" key.
- Tracker files in the user folder are not checked when Claude loads them.
- Patching removes Anthropic's signature and the hardened runtime.
- One release signing key, with no way to replace it in installed copies.
- CI actions are pinned by tag, not by commit, in the workflow that uses the signing key.
- The README install command runs the latest script without checking it. Only the update ZIP is signed.
- The claude.ai page can trigger tracker notifications through the console bridge.

## Bugs and limits

- Alarms and notifications attach only to the first Claude window, and to any page with "localhost" in its URL.
- A failed Windows install is not fully rolled back.
- The scheduled repair stores the Node.js path, so a Node upgrade can stop it.
- In-app updates do not update the installer or the repair code.
- Cowork needs Anthropic's signature, so it does not work in the patched app. The installer still says it can.
- Token totals are estimates. Claude reports only percentages.
- The counter and its hover cards are in English only.

## Cleanup

- The same installer logic exists in JavaScript and Go.
- `UsageSection` in `content-components/usage_ui.js` is old UI that only tests use.
- `assets/demo.gif` shows the old design.
