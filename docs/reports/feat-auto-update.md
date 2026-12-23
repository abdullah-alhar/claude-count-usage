# feat/auto-update

## Branch
`feat/auto-update`, from `feat/settings-redesign`. Merge that first.

## Summary
Until now the tracker only checked for updates, and nobody was told outside Settings. It now installs them by itself in Claude Desktop.

- When a check finds a new version, the main process downloads it in the background, checks its SHA-256 and Ed25519 signature, and shows one notification.
- It is installed while Claude quits, after a second check. Files of a running tracker are never replaced. The old version is kept as a fallback, as before.
- New switch: Settings, More options, "Install updates automatically". It is on by default. Turning it or the update check off removes a waiting download.
- "Update now" still asks for confirmation and restarts Claude.

## Files changed
`wrapper-runtime.js`, `ccu-update.js`, `background.js`, `bg-components/electron-compat.js`, `bg-components/update-check.js`, `content-components/settings_card.js`, `content-components/usage_chip.js`, `shared/localization.js` (and its twin), `lib/redact.js`, `payload/files`, tests, `README.md`, `PRIVACY.md`, `CHANGELOG.md`.

## How verified
- New `tests/auto-update.test.js` runs the real update code with a test key: it installs only at quit, switching off cancels it, and a bad signature is never kept.
- All 20 JavaScript test files in `npm test` (one of them loads the new test), all Go tests and `node --check` passed.
- `ui-check`: 492 passed, 0 failed. `visual-diff`: 0.00% on all three screens. They ran in the installed Google Chrome (headless).
- Pictures: `docs/reports/auto-update/`.

## Not verified
Not run in the real Claude Desktop, on Mac or Windows. The notification and the quit event are simulated in the tests.

## Risks
- A bad release would reach everyone without a click. Test each release before publishing it.
- If the signing key is stolen, the thief could publish updates that install themselves. Keep it only in GitHub and in the encrypted backup.
- Closing the Mac window does not quit Claude, so people who never quit stay on the old version.
- If Claude is killed or the computer shuts down, the update is downloaded again next time.
- Scripts on the claude.ai page could ask for the update even when it is switched off. They can only get the newest signed release.

## Noticed but not touched
- 2.0.0 and 2.0.1 do not have this. Their users must update once by hand.
- Installer and repair code are still not updated this way.

## Suggested next step
On a test Mac, install a build with a lower version number, publish or simulate a newer signed release, quit Claude and open it again.
