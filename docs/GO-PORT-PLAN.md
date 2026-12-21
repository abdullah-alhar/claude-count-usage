# Go port plan

Source of truth: the Node implementation on `main` at the start of `feat/go-port`
(`desktop-injector.js`, `ccu-update.js`, `wrapper-runtime.js`, `heal/check.js`,
`heal/runner.js`, `heal/scheduler.js`, `heal/status.js`, `scripts/build-package.js`).
The Node installer stays in production on `main`; this branch only adds the Go
implementation, tests, payload generator and docs. The payload JavaScript is
embedded byte-for-byte and is never rewritten.

## Targets and package layout

- Module: `go.mod` at repository root, `go 1.21`, standard library only.
- Static binary: `cmd/ccu/main.go` for `darwin/arm64`, `darwin/amd64`,
  `windows/amd64`, `windows/arm64`.
- Shared, untagged packages: `internal/asar`, `internal/integrity`,
  `internal/locate`, `internal/patch`, `internal/platform`, `internal/heal`,
  `internal/doctor`, `internal/update`.
- Platform files behind build tags: `*_darwin.go`, `*_windows.go`,
  `*_other.go`; shared code uses injected `OS`/`FS`/`Exec` interfaces and fakes.
- Generated embedded payload package: `payload/` (`//go:embed` data generated
  from the same file list as `buildInstallerEntries`; generator verifies bytes
  against the release payload manifest). `wrapper-runtime.js`, `ccu-update.js`,
  extension files, `desktop-injector.js` and `heal/*.js` stay unchanged.
- Existing `tests/go-parity/*_test.go` reference harness stays untouched and
  keeps passing its 51 subtests.

## Function to Go mapping

### `internal/asar` (Stage 1)

| Node | Go |
| --- | --- |
| `readAsarHeader` / `heal/check.js readAsarHeaderMinimal` | `ReadHeader`, `ReadHeaderMinimal` (bounded 64 MiB header, 16-byte prefix validation, short-read checks) |
| `computeAsarHeaderHash` | `HeaderHash` (raw header bytes, never re-serialized JSON) |
| `getNode` / `setNode` | `Header.Node`, `Header.SetNode` over ordered JSON objects |
| `readFileFromAsar` / `tryLoadAsar` | `ReadFile`, `TryLoad` (package.json contract) |
| `JSON.parse` + `JSON.stringify` behaviour | ordered `Value` JSON parser/serializer in `internal/asar/json.go` preserving key order, JS string escaping and 2-space indent for marker/package |
| `computeIntegrity` | `internal/integrity.ComputeIntegrity` (exact field order and SHA-256) |
| `integrityTableDigestFromTable` | `internal/integrity.TableDigest` (UTF-16 key sort, overrides, concatenated `key+algorithm+hash`) |
| `applyEmbeddedIntegrityFingerprint`, `replaceIntegrityDigest` | `internal/integrity` sentinel/embedded replacement helpers |
| `heal/check.js checkPatch`, marker constants, `buildMarkerPayload`, `readExpectedPayloadVersion` | `internal/asar`/`internal/integrity` marker state machine and marker payload builder (`PATCH_VERSION=1`, `MAX_MARKER_BYTES=65536`) |
| `compareSemver`, `parseSemverParts` | `internal/locate.CompareSemver` |

### `internal/locate` (Stage 2)

| Node | Go |
| --- | --- |
| `locateClaude`, `findAsarUnder` | `Locate`, `FindAsarUnder` (darwin app paths and win32 portable/Programs/Roaming/Local/WindowsApps search) |
| `heal/check.js resolveClaudeInstall`, `findNewestWindowsAsarInDir` | `ResolveInstall` with per-platform path operations and injectable FS/env/home |
| `asarBackupPath`, `defaultCcuRoot`, updater `ccuRoot` | shared root/backup path helpers with Node's darwin/win32/other fallbacks |

### `internal/patch` (Stage 3)

| Node | Go |
| --- | --- |
| `generateWrapperSource`, `MARKER` | `WrapperSource` byte-identical template |
| `patchAsar` | `PatchAsar` (recovery from backups, `_originalMain`, wrapper `.vite/build/ccu_wrapper.js`, marker, ordered header rewrite, per-file integrity, 4 MiB copy loop, backup once, atomic/retry replace, sidecar extension seed) |
| `shouldIgnoreExtensionEntry`, `cleanOsJunk`, `copyExtensionDirRecursive`, `installExtensionFolder` | `patch` extension installer |
| `installUserRuntime`, `readExtensionVersion`, `readHealRuntimeHelpers` | user-folder `extension/` + `runtime/` installer with self-copy realpath guard |
| `isAsarPatched`, `unpatchAsar` | `IsPatched`, `UnpatchAsar` |
| `readInfoPlistHash`, `updateInfoPlistHash`, `verifyInfoPlistHash` | platform hooks (darwin implementation in `internal/platform`) |

### `internal/platform` (Stage 4)

| Node | Go |
| --- | --- |
| `isClaudeRunning`, `waitForClaudeToExit`, `closeRunningClaude`, `sleepSync` | platform process probes behind `Process` interface; darwin `pgrep`, win32 `tasklist`/`taskkill`; heal mode fails closed (doubt = running) and never kills Claude |
| `safeReplaceAsar`, `updateWindowsExeIntegrity`, `setupWindowsShortcuts` | platform replace/exe-integrity/shortcut helpers (`*_windows.go`, `*_darwin.go`) |
| `signedByAnthropic`, `hasSignedMacUpdater`, `checkMacBundleOwner`, `checkMacBundleAccess` | darwin bundle verification/access probes |
| `asarIntegrityEnforced`, `readIntegrityTable`, `patchElectronIntegrityDigest`, `patchElectronIntegrityDigestUnchecked`, `patchElectronIntegrityDigestUnchecked` | darwin `plutil`/framework fingerprint helpers with injected exec/FS |
| `readEntitlements`, `withoutRestricted`, `signWithEntitlements`, `stableDesignatedRequirement`, `signMacNative`, `signMac`, `verifyMacSignature` | darwin codesign/xattr/plutil flows; command wrappers injectable; never run in tests on real bundles |
| `cleanupMacLeftovers`, `launchSelfTest`, `saveCrashEvidence`, `verifyMacHealStatic`, `finalizeMacHealInstall`, `resolveHealOverrides` | darwin helpers with temp-path guards and rollback |
| `downloadClaude`, `installDownloadedClaude`, `verifyWindowsPublisher`, `getMacDownloadUrl`, `getWindowsDownloadUrl`, `checkedDownloadUrl`, `httpGet`, `downloadFile`, `isZipComplete` | network/download helpers using `net/http`, host allowlist, redirect limit, timeout; fake transport in tests |
| `installMacDesktop`, `cmdInstall`, `cmdPatch`, `cmdUnpatch`, `cmdCheck`, `cmdLocate`, `cmdDelete`, `launchClaude` | CLI action orchestration in `internal/app`/`cmd/ccu` using platform interfaces |

### `internal/heal` (Stage 5)

| Node | Go |
| --- | --- |
| `heal/check.js checkPatch`, `resolveClaudeInstall`, constants | consumed via `internal/asar` + `internal/locate` |
| `heal/runner.js createHealLogger`, `acquireHealLock`, `runHeal`, `notify`, `deriveAppPathFromAsar`, `classifyInstallKind`, `resolveInstallForHeal` | `heal` package with exact exits 0/1/75, 10-minute stale lock, 200 KiB rotating log, darwin `osascript`, dry-run output lines |
| `heal/scheduler.js buildLaunchAgentPlist`, `buildSchtasksCommands`, `launchAgentPath`, `registerHealScheduler`, `unregisterHealScheduler` | plist/schtasks builder and injectable registration |
| `heal/status.js parsePlistXml`, `extractPatchVersion`, `parseLastExitCode`, `collectHealStatus`, `formatHealStatus`, `validateLaunchAgentPaths`, `buildHealRegistrationPlan`, `formatHealRegistrationPreview` | status inspector/formatter/plan/preview preserving exact strings and redaction-sensitive wording |
| `manageHealAgent`, `enableHealScheduler`, `installHealAgentFiles`, `checkHealCopy` | agent copy/rollback, isolated `heal-agent` layout, print-only preview, macOS registration; Windows `enable-heal` refuses unless `--i-know-this-is-untested` |

### `internal/doctor` (Stage 6)

| Node | Go |
| --- | --- |
| `doctor`, `locateDoctorApp`, `latestClaudeCrash`, `captureCommand` | read-only doctor with exact lines, `~` home replacement, redaction regex order, latest crash filename, 50 log lines, macOS-only message; probes injectable |

### `internal/update` (Stage 7)

| Node | Go |
| --- | --- |
| `ccu-update.js readZipEntries`, `findEndOfCentralDirectory`, `safeZipPath`, `extractZipBuffer`, `extractZipFile` | ZIP reader/extractor (stored method 0 + raw deflate 8, no ZIP64, encrypted reject, traversal reject, size check) |
| `ccu-update.js sha256File`, `normalizeSha`, `applyUpdateZip`, `applyUpdatePackage`, `validatePackageDir`, `renameWithRetry`, `replaceDirsAtomic`, `copyTree`, `migrateExtensionSettings`, `extensionIdForPath` | update verification (SHA-256 + Ed25519 public key), validation, atomic extension/runtime swap with rollback, state write, settings migration, Windows UTF-16LE ID |
| `ccu-update.js downloadToFile`, `clearServiceWorkerCache`, path helpers | HTTPS-only download with redirects/size, cache clear, root/extension/runtime/state/temp paths |
| `cmdUpdate` | `ccu update <zip> --sha256 --version` |

### `cmd/ccu` CLI

Subcommands: `install`, `patch`, `unpatch`, `check`, `locate`, `delete`, `doctor`,
`status`/`--heal-status`, `enable-heal`/`--enable-heal-only`, `disable-heal`/`--disable-heal`,
`heal`/`--heal` (`--dry-run`, `--asar`, `--app-path`, `--i-know-this-is-real`),
`update <zip> --sha256 --version`, `--with-heal`, `--print-only`. Signals are
translated, errors print with Node-compatible exit codes. Rescue/self-test and
destructive operations are never executed against the real machine by tests.

## OS behaviour lists

### Shared

- Read-only inspection and marker/patch decisions use bounded header+marker reads.
- Lock stale 10 min; log rotation 200 KiB; heal exits `0`, `1`, `75`.
- Heal never downloads, never opens/closes Claude, never kills Claude; if process
  detection fails or is ambiguous in heal mode, treat Claude as running (exit 75).
- Enable-heal is disabled by default (`--with-heal` opt-in); `print-only` is
  side-effect free; preview never writes/execs.
- No home-directory writes in tests: all FS work is under temp HOME/temp dirs.
- Windows code is marked untested in source comments, `doctor`/`status` output,
  README and report; `enable-heal` requires `--i-know-this-is-untested`.

### macOS (`darwin`)

- App lookup: `/Applications/Claude.app`, `<home>/Applications/Claude.app`.
- Backup: `<runtime>/backup/app.asar.original`.
- Process probe: `pgrep -x Claude`; heal mode treats exec failure/non-0/1 exit as running.
- Plist integrity: `PlistBuddy` read/update/verify; Electron fingerprint via
  `plutil` and framework binary sentinel/embedded bytes.
- Signing: `codesign`, `xattr`, `plutil`; keep Anthropic-restricted entitlements
  stripped, preserve updater signatures, stable designated requirement.
- Scheduler: `~/Library/LaunchAgents/com.claude-count-usage.heal.plist` via
  `launchctl unload/load`; logs `logs/heal-launchd.log`.
- Notifications: `osascript display notification` escaped; no-op elsewhere.
- Doctor: only macOS; returns `Claude Count Usage doctor currently supports macOS only.` elsewhere.
- Network: HTTPS host allowlist, redirect cap 5 installer / 8 updater, timeouts.

### Windows (`win32`, untested on real hardware)

- Install lookup: portable `AppData/Local/ClaudeDesktopInjector/Claude`, then
  `LOCALAPPDATA/Programs/Claude`, `APPDATA/Claude`, `LOCALAPPDATA/Claude`,
  WindowsApps MSIX `AnthropicPBC.Claude*` (protected), preferring Squirrel `app-<semver>`.
- Backup: `app.asar.bak` sidecar; `Claude.exe.bak`; atomic replace with retries.
- Exe integrity: rewrite 64-hex PE headers/resource/file-near references + fuses.
- Shortcuts: PowerShell WScript.Shell Start Menu/Desktop `.lnk`.
- Process probe: `tasklist /FI ... /FO CSV /NH`; `taskkill /f /im Claude.exe`
  only in non-heal mode; heuristic output drives fail-closed in heal mode.
- Scheduler: two `schtasks` tasks `ClaudeCountUsage-Heal-Logon` and `-Interval`.
- Downloads: MSIX publisher Authenticode verification via PowerShell; `tar.exe`
  with PowerShell `Expand-Archive` fallback.
- Cache directory ACL hardening through PowerShell.
- `enable-heal` refuses without explicit untested acknowledgement flag.

### Other platforms

- Unsupported for installer/locate; root path uses `XDG_CONFIG_HOME` or
  `~/.config/ClaudeCountUsage` in shared path helpers; heal status reports
  `LaunchAgent: (not applicable on this platform)`; actions fail with clear errors.

## Byte-producing operations and proving tests

| Operation | Exact bytes / observable | Proving test |
| --- | --- | --- |
| ASAR header read/hash | raw header slice, `dataOffset`, SHA-256, padding/alignment, malformed rejection | `internal/asar` tests against `tests/go-parity/reference.js` `headers`; old 51-subtest harness unchanged |
| Marker check/state | missing/unpatched/patched/stale/legacy/error, 64 KiB bound, invalid JSON | `internal/asar` marker tests against Node `checkPatch` over all 12 fixture cases |
| Integrity record | ordered JSON `algorithm, hash, blockSize, blocks` + SHA-256 hex | `internal/integrity` tests vs Node `computeIntegrity` and fixed `replacement()` bytes |
| Integrity table digest | UTF-16 sorted keys, overrides, empty/null cases | `internal/integrity` tests vs Node `integrityTableDigestFromTable` 9 cases |
| Wrapper source | exact JS template with relative main path JSON string | byte compare with Node `generateWrapperSource` |
| `patchAsar` output | complete archive bytes, header digest, offsets, rewrite count, backup/sidecar, 6 layouts + 7 upgrade paths + timestamp freeze | `internal/patch` parity tests calling Node `reference.js repack` on temp fixtures; byte-for-byte compare |
| Marker JSON | 2-space pretty JSON, field order, `patchedAt`, no hash | compare Node `buildMarkerPayload` + `JSON.stringify(..., null, 2)` |
| Launcher plist / previews | XML bytes, escaping, command strings, status formatting/redaction | `internal/heal` tests vs Node `heal/status.js`/`scheduler.js` outputs on fixture homes |
| Doctor / status / dry-run | exact stdout lines, redaction, tilde replacement, exit codes | fixture temp homes, Node vs Go golden comparisons |
| ZIP extraction / update | extracted file bytes, checksum/signature errors, state.json, `.old` rollback trees | `internal/update` tests vs Node `ccu-update.js` fixtures with generated Ed25519 test key (fixture copy only) |
| Embedded payload | file list + each byte equals `buildInstallerEntries` output/release manifest | `payload` generator test builds `scripts/build-package.js` entries in temp dir and compares sha256/file set |

Every stage gate:

1. `gofmt -l` clean; `go vet ./...` for darwin/amd64 + windows/amd64 host compatibility.
2. Cross-build `GOOS=darwin GOARCH=arm64/amd64` and `GOOS=windows GOARCH=amd64/arm64`
   with `GOTOOLCHAIN=local GOPROXY=off`.
3. `GOTOOLCHAIN=local GOPROXY=off go test -count=1 ./...` under temp HOME/TMPDIR.
4. `HOME=... TMPDIR=... GOTOOLCHAIN=local GOPROXY=off go test -count=1 -v tests/go-parity/*_test.go`
   (51/51 unchanged).
5. `node --check` every `.js`.
6. `HOME=... TMPDIR=... npm test` (18 scripts).
7. Real ClaudeCountUsage and LaunchAgents listings printed before and after and identical.
8. One small conventional commit per stage.
