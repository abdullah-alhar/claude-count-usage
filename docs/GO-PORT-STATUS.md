# Go port status

Branch: `feat/go-port` from `main` at `e3e806e`. Do not merge, push, or run live
install/uninstall/heal/enable-heal/launchctl/schtasks/codesign/xattr against the
real machine.

## Stage checklist

- [x] Stage 0 — plan and status docs, reviewed baseline (`docs/GO-PORT-PLAN.md`, this file)
- [x] Stage 1 — `internal/asar` + `internal/integrity` with Node parity tests
- [x] Stage 2 — `internal/locate` with per-platform path/install tests
- [x] Stage 3 — `internal/patch` byte-for-byte patch/unpatch/extension/runtime tests
- [x] Stage 4 — `internal/platform` darwin/windows process, signing, integrity, download, install helpers
- [x] Stage 5 — `internal/heal` runner, lock, logger, scheduler, status, agent management
- [x] Stage 6 — `internal/doctor` read-only output/redaction parity
- [ ] Stage 7 — `internal/update` ZIP/checksum/Ed25519/atomic swap/state/cache + payload embedding
- [ ] Stage 8 — `cmd/ccu` CLI wiring, README untested warning, full gate and report

## Findings needing a design decision

- (none yet)

## Carryover notes

- Stage 3 mapped `installUserRuntime` / `readHealRuntimeHelpers` from
  `desktop-injector.js`; they depend on updater paths (`internal/update`) and
  are finished alongside Stage 7 so `internal/patch` does not duplicate path
  helpers.

## Stage gate log

### Stage 0 (`af4af14`)

- `docs/GO-PORT-PLAN.md`, `docs/GO-PORT-STATUS.md` committed.

### Stage 1 (`21378e8`)

- `internal/asar` and `internal/integrity` tests pass against the Node oracle;
  old `tests/go-parity` harness unchanged.

### Stage 2 (`8e5a418`, path-literal fix `3a9fb3d`)

- Locator tests pass. Replaced local home-path literals in `internal/locate/locate_test.go`
  so `npm test` security scan passes on tracked files.

### Stage 3 (`cfb1173`)

- Patch/extension tests pass byte-for-byte against Node `reference.js repack`;
  full gate green, real-directory before/after listings identical.

### Stage 4 (`2b5f4af`)

- Platform probe/helper tests pass; full gate green (58 `--- PASS` lines in
  `go test -count=1 -v tests/go-parity/*_test.go`, `node --check` clean, `npm test`
  exit 0, four cross-build targets ok, real directories identical).

### Stage 5 (`f4562a4`)

- Added `internal/heal`: lock/logger/runner decision engine, plist/schtasks
  builders and registration, status inspector/formatter, preview builder, and
  heal-agent install/rollback/self-check/disable flows. Added
  `platform.RunOptions`/`OptionRunner` for isolated self-check execution.
- Tests: `internal/heal` unit + Node parity tests pass (dry-run output, log
  bytes/timestamps, lock metadata, notify escaping/args, scheduler plist bytes
  and command calls, status formatting healthy/degraded/stale/missing, preview
  output and file copy plan for darwin/win32, agent enable/disable/purge,
  self-check rollback, Windows untested refusal). Windows status appends the
  required "Windows support is untested on real hardware." warning.
- Gate: `gofmt -l` clean; `go vet` clean for host, darwin/arm64, win32/amd64;
  cross-builds ok for darwin arm64/amd64 and windows amd64/arm64;
  `go test -count=1 ./...` ok; old go-parity command 58 `--- PASS` lines;
  `node --check` 61 JS files; `npm test` exit 0 with temp HOME/TMPDIR;
  real ClaudeCountUsage and LaunchAgents before/after listings identical.

### Stage 6

- Added `internal/doctor`: read-only doctor with Node-parity lines, tilde home
  replacement, redaction regex order, latest crash filename, 50 log lines,
  macOS-only unsupported message (win32 appends the untested warning).
- Tests: six Node-oracle parity tests (healthy, degraded, unavailable probes +
  damaged archive, crash/log redaction, unsupported platforms, missing-ASAR
  default locator) pass. Also fixed a tracked-doc wording so the security home
  path scan passes.
- Gate: `gofmt -l` clean; `go vet` clean for host, darwin/arm64, win32/amd64;
  cross-builds ok for darwin arm64/amd64 and windows amd64/arm64;
  `go test -count=1 ./...` ok; old go-parity command 58 `--- PASS` lines;
  `node --check` 61 JS files; `npm test` exit 0 with temp HOME/TMPDIR;
  real ClaudeCountUsage and LaunchAgents before/after listings identical.
