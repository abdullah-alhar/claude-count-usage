Branch state: `feat/go-port` from `main` at `e3e806e`; Stage 8 implementation/tests/docs at `4e7fa78`; this report is the final docs commit. No merge, push, or force-push.

## Branch

`feat/go-port`, branched from local `main` at `e3e806e`. Stages 0–7 are in commits `af4af14` through `b7647f7`; Stage 8 is in `4e7fa78`. Node remains production; the Go port is an additive CLI.

## Summary

Completed the stdlib-only Go port of the installer, healer, doctor and updater as one static binary from `./cmd/ccu`:

- Reads the same embedded payload (39 files) and materializes it into an isolated temporary directory for each CLI invocation.
- Implements the Node CLI command surface and aliases: `install`, `patch`, `unpatch`, `check`, `locate`, `doctor`, `delete`, `update`, `--heal`, `--heal-status`, `status`, `enable-heal`, `disable-heal`, `--enable-heal-only`, `--disable-heal`, with `--print-only`, `--with-heal`, `--dry-run`, `--app-path`, `--asar`, `--sha256`, `--version`, `--launch`, `--purge`, `--i-know-this-is-real`, and `--i-know-this-is-untested`.
- Preserves the safety gates: heal never downloads, closes/opens Claude, or patches while Claude may be running; uncertainty exits 75; `LaunchSelfTest` never launches the user's real Claude; Windows `enable-heal`/`--enable-heal-only` refuses without `--i-know-this-is-untested`.
- Keeps the existing Node installer/UI/source files unchanged. The only intentional Node-adjacent edits are `"test:go"` in `package.json` and documentation (`README.md`, `docs/GO-PORT-STATUS.md`, this report).

## Files changed

Stage 8 files:

- `cmd/ccu/main.go`, `cmd/ccu/main_test.go`
- `internal/app/app.go`, `internal/app/actions.go`, `internal/app/runner.go`, `internal/app/app_test.go`, `internal/app/actions_test.go`
- `internal/platform/platform.go`, `internal/platform/windows_exe.go`, `internal/platform/launch_unix.go`, `internal/platform/launch_windows.go`
- `README.md`, `package.json` (`test:go` only), `docs/GO-PORT-STATUS.md`, `docs/reports/feat-go-port.md`

Earlier port stages on the same branch added/updated:

- `go.mod`, `docs/GO-PORT-PLAN.md`
- `internal/asar`, `internal/integrity`, `internal/locate`, `internal/patch`, `internal/platform`
- `internal/heal`, `internal/doctor`, `internal/update`, `internal/payloadgen`, `cmd/genpayload`
- `payload/` (embedded extension/heal/updater/wrapper files and tests)

No existing Node injector, healer, UI, installer or payload source file was modified by this branch outside the copied `payload/files` snapshot and the allowed `package.json`/README/docs changes.

## Parity matrix

| Component | Parity verification | Result |
|---|---|---|
| ASAR parsing/marker/repack | Node oracle tests (`internal/asar`, `internal/patch`, `tests/go-parity`) | Byte-for-byte parity for covered fixtures; 58 existing `--- PASS` lines retained |
| Integrity hashes | Node oracle tests (`internal/integrity`) | Pass |
| Locate paths/roots | Platform fixture tests (`internal/locate`) | Pass for darwin/win32/linux construction; host path semantics tested via fixtures |
| Patch/unpatch/extension install | Node oracle repack and fixture tests (`internal/patch`) | Byte-for-byte parity on fixtures |
| User runtime/extension swap | Node oracle tests (`internal/patch/user_runtime_test.go`, `internal/update`) | Pass; includes rollback, `.old`, self-copy guard |
| Platform probes/signing/Windows helpers | Fixture/hook tests (`internal/platform`, `internal/app`) | Pass with mocked OS calls; real OS calls intentionally not run |
| Heal runner/lock/logger/notify/scheduler/status/agent | Node oracle + fixture tests (`internal/heal`, `internal/app`) | Pass; dry-run, lock, rollback, preview, Win refusal, status warnings covered |
| Doctor report/redaction | Node oracle tests (`internal/doctor`) | Pass; macOS output/redaction and unsupported/Win warning covered |
| Update ZIP/checksum/Ed25519/swap/cache/download | Fixture/oracle tests (`internal/update`) | Pass; JS syntax pre-validation intentionally differs (see findings) |
| Embedded payload | Manifest/byte-identity test (`payload/payload_test.go`) | 39 files byte-identical to Node package builder input |
| CLI wiring/actions/worker/restore/launch | Fixture hook tests (`internal/app`, `cmd/ccu`) | Pass for dispatch, aliases, print-only, heal rollback, worker logs/hints, Windows stream/env replacement, detached launch hooks |

## Per-OS support

| OS / arch | Build | Tested state | Notes |
|---|---|---|---|
| macOS arm64 | Cross-build and local `go test` pass | Unit/fixture tests on macOS arm64; no live Claude/installer run | Real `LaunchAgents`, codesign, app patch and heal commands intentionally not run |
| macOS amd64 | `GOOS=darwin GOARCH=amd64 go build` and `go vet` pass | Cross-compile only | Not run on macOS x64 hardware |
| Windows amd64 | `GOOS=windows GOARCH=amd64 go build` and `go vet` pass | Cross-compile and fixture tests only | **Untested on real Windows hardware**; `ccu doctor`/`ccu status`/heal status print the warning; `ccu enable-heal` refuses unless `--i-know-this-is-untested` |
| Windows arm64 | `GOOS=windows GOARCH=arm64 go build` passes | Cross-compile only | **Untested on real Windows hardware**; same warning/gate applies |

## How verified

Ran the full Stage 8 gate with isolated `HOME`/`TMPDIR` and offline Go settings (`GOPROXY=off GOTOOLCHAIN=local`):

- `gofmt -l internal/app cmd/ccu internal/platform`: clean.
- `GOOS=darwin GOARCH=amd64 go vet ./internal/... ./payload ./cmd/...`: clean.
- `GOOS=windows GOARCH=amd64 go vet ./internal/... ./payload ./cmd/...`: clean.
- Cross-builds succeeded for all four targets: darwin arm64/amd64, windows amd64/arm64.
- `go test -count=1 ./...`: all packages pass, including new `internal/app` and `cmd/ccu` tests.
- Existing parity command `go test -count=1 -v tests/go-parity/*_test.go`: 58 `--- PASS` lines, unchanged.
- `node --check` on all 96 repository JS files: pass.
- `npm test` with isolated HOME/TMPDIR: exit 0, 13 security/usage checks pass.
- Real `~/Library/Application Support/ClaudeCountUsage` and `~/Library/LaunchAgents` listings printed before and after every full run and compared with `diff -u`: identical.

Safety review: no real `install.*`, `uninstall.*`, `desktop-injector.js` heal/install, `launchctl`, `schtasks`, `tasklist`, `codesign`, or `xattr` command was run against the machine. Tests used temp HOME/TMPDIR and fixture directories only.

## Not verified

- Real macOS install/patch/uninstall and LaunchAgent registration/unload were not run (prohibited by the workflow safety rules).
- Live heal/defer/rollback after a real Claude update was not run.
- Real Windows behavior (process detection, MSIX restore, UTF-16LE paths, rename retries, `schtasks`, detached launch) is untested on Windows hardware.
- macOS amd64 and Windows arm64 hardware execution is untested.
- Real network update download/signature flow was not run live; fixtures/mock transport covered it.
- The Node-style `vm.Script` syntax pre-check for update JS files is not implemented (stdlib-only constraint).
- `LaunchSelfTest` intentionally skips launching Claude; real launch-and-wait behavior is unverified in Go.
- The Windows acknowledged `enable-heal` preview path is skipped on non-Windows test hosts because host-absolute path validation requires native Windows paths; the Windows refusal gate is tested and the path is covered by cross-compilation.

## Risks

- Go `LaunchSelfTest` differs from Node by skipping the actual app launch; relying on it for production installs needs an explicit design decision.
- Windows code is cross-compiled and fixture-tested only; treat it as unverified until tested on disposable Windows machines.
- Registered self-heal still runs Node JS and requires an executable Node path (`CCU_NODE_PATH` or `node` on PATH); no native Go scheduler entry replaces it.
- Go `ValidatePackageDir` cannot reject syntactically invalid JS before swapping; a malicious/broken signed package could reach the swap step.
- `ccu --heal` materializes embedded payload under a `ccu-payload-*` directory, so `fromAgent` detection differs from running the installed `heal-agent/desktop-injector.js`; installed extension files are preferred when present. Node remains the production path until reviewed.

## Findings needing a design decision

1. **JS syntax validation in `validatePackageDir`:** Node uses `vm.Script`; Go stdlib has no JS parser, so `internal/update.ValidatePackageDir` only checks readability. Keep the documented difference, allow a parser dependency, or add a Node/doctor preflight later.
2. **`LaunchSelfTest` safety skip:** Go intentionally returns `{OK:true, Skipped:true}` without launching Claude (except returning errors for missing executable/env); Node launches and waits. Decide whether a gated live self-test is acceptable before production use on any OS.
3. **Self-heal registration engine:** The scheduler plan still copies Node JS files and registers `node ... --heal`; decide whether Go should own native self-heal registration in a later task.
4. **Windows real-hardware validation:** Decide which disposable Windows environments/tests are required before lifting the `--i-know-this-is-untested` gate or removing the warning.

## Noticed but not touched

- Existing `src`/UI/installer files and the registered agent/LaunchAgents state were left untouched.
- `scripts/windows-*-launcher.go` both define `package main`; `GOOS=windows go test ./...` can hit duplicate-main issues, so this task kept explicit package targets for vet/build tests. No drive-by refactor was made.
- `npm test` prints an update-check line during its security test but used an isolated temp cache; real directories were verified unchanged.
- No UI changes were made, so visual-diff screenshots were not applicable for this port task.

## Suggested next step

Review the branch and decide the four findings above. Before merging, keep Node as production; if the Go binary is to be shipped, validate it on disposable macOS and Windows machines (or VMs), especially Windows path/scheduler behavior and the `LaunchSelfTest` policy. Do not run live install/heal against the real Claude.app from this branch.

## Steps for the user

```sh
cd ~/Documents/claude-count-usage
git log --oneline main..feat/go-port
git diff --stat main...feat/go-port
HOME=$(mktemp -d) TMPDIR=$(mktemp -d) npm run test:go
```

Review `docs/GO-PORT-STATUS.md` and the four findings above. If the branch is approved after review and disposable-machine validation, merge manually (the agent did not merge or push):

```sh
git switch main
git merge --no-ff --no-edit feat/go-port
```

Keep the existing Node based installation and registered heal agent in place until the safety/Windows decisions are accepted.
