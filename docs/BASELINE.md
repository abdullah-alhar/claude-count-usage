# Baseline

Captured on branch `chore/agent-setup` from `main` (`679ca2f`, tag `v2.0.1`) on `2026-12-19`.

## Environment

- **Node.js:** `v24.12.0`
- **OS:** macOS (`darwin` — exact version `UNKNOWN`, not queried)
- **npm test script:** Present in `package.json`:
  `node tests/usage-notice.test.js && node tests/settings-and-coldstart.test.js && node tests/sse-stream.test.js && node tests/bard-timeline.test.js && node tests/updater.test.js && node tests/sidebar-placement.test.js && node tests/security.test.js`

## Top-level files and folders

| Entry | Type | Purpose |
| --- | --- | --- |
| `.gitattributes` | file | Git line-ending/attribute rules (contents not inspected — details `UNKNOWN`). |
| `.github/` | dir | GitHub configuration and `workflows/` CI/release workflows. |
| `.gitignore` | file | Git ignore rules. |
| `AGENTS.md` | file | Agent workflow rules and Usage Counter v2 implementation rules. |
| `CHANGELOG.md` | file | Release changelog. |
| `Install-v2.app/` | dir | macOS GUI installer wrapper bundle (v2). |
| `Install-v2.exe` | file | Windows GUI installer executable (v2). |
| `Install.app/` | dir | macOS GUI installer wrapper bundle. |
| `Install.exe` | file | Windows GUI installer executable. |
| `LICENSE.md` | file | MIT license text. |
| `NOTES-FOR-OWNER.md` | file | Release preparation notes and checklist for the repo owner (v2.0.0). |
| `PRIVACY.md` | file | Privacy policy / data-handling statement. |
| `README.md` | file | Project overview, install/update instructions, and troubleshooting. |
| `SECURITY.md` | file | Security reporting policy. |
| `Uninstall.app/` | dir | macOS GUI uninstaller wrapper bundle. |
| `Uninstall.exe` | file | Windows GUI uninstaller executable. |
| `assets/` | dir | Media assets (`demo.gif`). |
| `background.js` | file | Extension service worker / background script (polls `/usage`, manages state and alarms). |
| `bg-components/` | dir | Background modules (`claude-api.js`, `container-strategy.js`, `electron-compat.js`, `tokenManagement.js`, `update-check.js`, `utils.js`). |
| `build/` | dir | Build/verification workspace (`browsers/`, `ccu-fixture/`, `go-cache/`, HTML build outputs, logs, helper `.py`/`.sh` scripts). |
| `build-activity.log` | file | `UNKNOWN` (uninspected local log file, ~75 KB). |
| `capture/` | dir | Placeholder directory containing `README.md` ("No target / Build from the request alone."). |
| `ccu-update.js` | file | In-app updater logic (manifest parsing, ZIP extraction, SHA-256 & Ed25519 verification). |
| `checks/` | dir | `UNKNOWN` (contains empty `asks/` subdirectory). |
| `content-components/` | dir | Content scripts injected into `claude.ai` (UI, settings, bridge, localization, dataclasses). |
| `craft.json` | file | `UNKNOWN` (uninspected JSON file, ~13.7 KB). |
| `desktop-injector.js` | file | Desktop app patcher (asar unpack/repack, integrity hash update, macOS signing, install/uninstall helpers). |
| `dist/` | dir | Built release artifacts (ZIPs, `latest.json`, installer scripts, test logs, older `v1.4/` & `test-v1.7.1/` snapshots). |
| `feed.json` | file | `UNKNOWN` (uninspected JSON file, ~78.5 KB). |
| `icon.icns` / `icon.ico` / `icon.png` / `icon128.png` | files | Installer and extension icons. |
| `inbox/` | dir | `UNKNOWN` (contains `build-progress.json` and `feed.lock`). |
| `injections/` | dir | Page-world scripts (`sse-watcher.js`, `webrequest-polyfill.js`). |
| `install-v2.bat` / `install-v2.command` | files | Windows / macOS v2 installer shell scripts. |
| `install.bat` / `install.command` | files | Windows / macOS installer shell scripts. |
| `investigation.cany/` | dir | `UNKNOWN` (contains `annotations/`, `evidence/`, `investigation/`, `journal/`, `project.toml`, `unknowns/`). |
| `lib/` | dir | Shared/vendored libraries (`browser-polyfill.min.js`, `o200k_base.js`, `redact.js`). |
| `manifest.json` | file | Extension manifest. |
| `manifest_electron.json` | file | Electron-specific extension manifest (content scripts, permissions, `web_accessible_resources`). |
| `node_modules/` | dir | Installed npm devDependencies (`playwright`, `pixelmatch`, `pngjs`). |
| `package.json` | file | Package metadata, scripts (`test`, `build`, `set-version`, `build:counter`), and devDependencies. |
| `reference/` | dir | Target design HTML handoff files (`glance-strip.html`, `placements.html`, `settings.html`). |
| `scripts/` | dir | Build, packaging, signing, verification, visual-diff, and launcher source scripts (including Go launchers for Windows). |
| `shared/` | dir | Shared source modules (`dataclasses.js`, `localization.js`). |
| `tests/` | dir | Automated Node tests and fixtures. |
| `tracker-styles.css` | file | Stylesheet injected for legacy/shared tracker elements, tooltips, notices, and settings rules. |
| `uninstall.bat` / `uninstall.command` | files | Windows / macOS uninstaller shell scripts. |
| `uninstall_icon.icns` / `uninstall_icon.ico` / `uninstall_icon.png` | files | Uninstaller icons. |
| `usage.json` | file | `UNKNOWN` (uninspected JSON file, 208 B). |
| `v1.8.1-verification.txt` | file | `UNKNOWN` (uninspected text file, ~4.5 KB). |
| `wrapper-runtime.js` | file | Main-process Electron runtime loaded from user folder by the `app.asar` bootstrap. |

## `node --check` results (all `.js` files excluding `node_modules/` and `.git/`)

- **Total `.js` files checked:** 44
- **Passed:** 44
- **Failed:** 0
- Note: `.mjs` files (`scripts/build-counter.mjs`, `scripts/visual-diff.mjs`) were not included in the `.js` sweep.

## Existing test results (`npm test`)

All 7 test scripts in `package.json` passed (exit code `0`):

| Test script | Result |
| --- | --- |
| `tests/usage-notice.test.js` | Passed (`75/75` assertions) |
| `tests/settings-and-coldstart.test.js` | Passed (`1918/1918` assertions) |
| `tests/sse-stream.test.js` | Passed (`27` tests) |
| `tests/bard-timeline.test.js` | Passed (`24` tests) |
| `tests/updater.test.js` | Passed (`31` passed, `0` failed) |
| `tests/sidebar-placement.test.js` | Passed (`8` passed, `0` failed) |
| `tests/security.test.js` | Passed (`13` passed, `0` failed) |

## UI mount points

| UI element | File & function | Selectors | Fallback |
| --- | --- | --- | --- |
| Usage counter (sidebar placement) | `content-components/usage_ui.js` — `UsageUI.mountPlacement()` (433-447), `UsageUI.mountSidebar()` (449-470) → `LayoutManager.getAnchor('sidebar')` (`content_utils.js:1342-1367`) → `mountToAnchor()` (`content_utils.js:1370-1400`) | `SIDEBAR_ROOT_SELECTOR` (`aside, nav, [role="complementary"], [role="navigation"]`), `getSidebarNavAnchor()` matching `SIDEBAR_NAV_LABELS` (`Plugins`, `Artifacts`, `Create`, `Projects`, `Search`, `New chat`, `New`); then layout anchors: `getSidebarDesktopAnchor()` (`.dframe-sidebar-body`, `.dframe-nav-scroll`, `aside.dframe-sidebar`), `getSidebarRegularAnchor()` (`nav.flex`, `a[href="/new"]`, `a[href="/projects"]`, `a[href*="/project"]`), `code` layout sidebar (`nav.flex`, `a[href="/code"]`). | `getLastResortSidebarAnchor()` (`content_utils.js:900-995`, `aside`, `nav`, nav links); if `mountSidebar()` still returns `false` or `anchor.sidebar.clientWidth < 220`, `UsageUI.mountPlacement()` falls back to `this.chip.mount('header')` (`usage_ui.js:444`). |
| Usage counter (composer placement) | `content-components/usage_chip.js` — `UsageChip.mount('composer')` (312-338), `UsageChip.composerSlot()` (289-310) | First visible editor matching `.ProseMirror, [aria-label="Write your prompt to Claude"], [data-testid="chat-input"][contenteditable="true"]`, then `textarea, [contenteditable="true"]` inside `main, [role="main"]`, then document-wide `textarea, [contenteditable="true"], [data-testid="chat-input"]`; walks up to `form, fieldset, [data-testid="composer"], [data-testid="chat-input-container"]` and inserts before model picker row (`SELECTORS.MODEL_SELECTOR`, `[aria-label^="Model:" i]`). | If no slot is found, falls back to `this.mount('header')` (`usage_chip.js:323`). |
| Usage counter (header placement) | `content-components/usage_chip.js` — `UsageChip.mount('header')` (312-360) | Appends `this.host` directly to `document.body` with `position:fixed;inset-block-start:8px;inset-inline-end:56px;z-index:1000`. Measures toolbar (`[role="toolbar"][aria-label="Page tools"], [data-testid="chat-header"]`, or `header, [role="banner"]` in `main`) and avoids rects from `counterObstacles()` (`usage_chip.js:168-175`). | Sets layout to `'header'` if `innerWidth >= 560`, else `'sidebar'` (lines 339). If no collision-free `(x, top)` slot is found in the loop (lines 350-359), CSS default `inset-block-start:8px;inset-inline-end:56px` remains. |
| Top-bar token stats (`Length \| Cost \| Cached for`) | `content-components/length_ui.js` — `LengthUI.mountTitleArea()` (139-143) → `LayoutManager.getAnchor('titleArea')` (`content_utils.js:1342-1367`) → `mountToAnchor()` | `desktopChat` (`content_utils.js:1179`) and `chat` (`1142`): `SELECTORS.CHAT_MENU` (`[data-testid="chat-title-split"]`); `incognitoConversation` (`1300`): `.fixed.draggable > .text-sm.select-none`. Mobile uses `getMobileTitleAreaAnchor()` (`1080-1109`, `:scope > .overflow-y-auto.overflow-x-hidden`). | None — returns `false` if no anchor matches; not defined for `desktopHome`, `desktopCoworkHome`, `code`, or `home`. |
| Settings panel | `content-components/settings_card.js` — `SettingsCard.open()` (66-93), `position()` (95-120) | Appends `this.host` (`[data-ccu-settings]`, Shadow DOM via `CounterView.root()`) to `document.body` with `popover="manual"` and `position:fixed;width:min(400px,100vw)`. Positioned relative to `usageUI.chip.view.node` avoiding `counterObstacles()`. | No secondary host fallback; if `!best` interval fits, leaves previous `left`/`top` unset. |
| Tooltip portal | `content-components/content_utils.js` — `getTooltipPortal()` (412-436) | Looks for `.cds-root[data-cds-portal]` and copies attributes from `.cds-root`. | Creates a new `<div class="cds-root pointer-events-none" data-cds-portal="">` and appends it to `document.body`. |
| Reply warning notice | `content-components/usage_ui.js` — `checkReplyUsage()` (539-559) | Prepends `this.replyWarning` into `this.elements.sidebar.content` (which points to `this.chip.content` after `init()` line 400). | Also prepended by `UsageChip.setLayout()` (`usage_chip.js:241`) when layout switches. |
| Startup failure notice | `content-components/content_utils.js` — `showTrackerStartupFailure()` (1426-1439) | Calls `LayoutManager.getAnchor('sidebar')` and mounts via `mountToAnchor()`. | Appends directly to `document.body` with class `.ut-startup-fallback` (`position:fixed; bottom:1rem; left:1rem`). |
| `UsageSection` (legacy) | `content-components/usage_ui.js` — `class UsageSection` (29-310) | Defines internal bar/notice DOM construction. | Not instantiated anywhere in the repo in `v2.0.1` (`UsageUI.init()` instantiates `UsageChip` instead). |
| `getSidebarUnderCustomizeAnchor()` (helper) | `content-components/content_utils.js` (682-764) | Looks for `a[href*="customiz"], [data-testid*="customiz"]` or text `"Customize"` above `"Projects"`. | Called first by `getSidebarRegularAnchor()` (767), `getSidebarDesktopAnchor()` (850), and `getLastResortSidebarAnchor()` (901). |
