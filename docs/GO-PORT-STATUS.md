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
- [x] Stage 7 — `internal/update` ZIP/checksum/Ed25519/atomic swap/state/cache + payload embedding
- [ ] Stage 8 — `cmd/ccu` CLI wiring, README untested warning, full gate and report

## Findings needing a design decision

- **JS syntax validation in `validatePackageDir`:** Node compiles the two
  runtime JS files with `vm.Script` before applying an update, so a package with
  syntactically invalid `wrapper-runtime.js` or `ccu-update.js` is rejected
  before the extension swap. The Go standard library has no JavaScript parser,
  so `internal/update.ValidatePackageDir` verifies the files are readable but
  cannot reject syntax errors up front. Release signatures still gate who can
  produce an update package. Options: accept and document this narrow parity
  difference, allow a Go JS parser dependency, or add a Node/doctor preflight
  check in a later stage.

## Carryover notes

- Stage 7 completed the Stage 3 carryover: `internal/patch/user_runtime.go`
  ports `installUserRuntime`, `readHealRuntimeHelpers` and the self-copy
  realpath guard using `internal/update` path/apply helpers.
- Windows-specific code paths (rename retry, UTF-16LE extension IDs and update
  paths) are build-tagged and cross-compile cleanly, but remain untested on
  real Windows hardware.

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

### Stage 7

- Added `internal/update`: ZIP reader/extractor (stored + raw deflate, no
  ZIP64, encrypted/traversal/size rejection), SHA-256 + Ed25519 update
  verification, package validation, atomic extension/runtime swap with
  rollback, ordered state JSON read/write, settings migration, service-worker
  cache clearing, and HTTPS download with host allowlist/redirect/size/timeout
  guards and injectable transport.
- Added `internal/patch/user_runtime.go` and Node-parity tests for
  `readHealRuntimeHelpers` / `installUserRuntime` (fresh install, replace with
  `.old` rollback tree, self-copy guard via realpath and symlink alias, heal
  helper copy, missing helper, null version).
- Added embedded payload package `payload/` (39 files, byte-identical to
  `scripts/build-package.js` `buildInstallerEntries`) plus generator
  `cmd/genpayload` and Node-oracle payload manifest test.
- Gate: `gofmt -l` clean; `go vet` clean for darwin/amd64 and windows/amd64 on
  `./internal/... ./payload ./cmd/...`; cross-builds ok for darwin arm64/amd64
  and windows amd64/arm64; `go test -count=1 ./...` ok; old go-parity command
  58 `--- PASS` lines; `node --check` 96 JS files (including payload copies);
  `npm test` exit 0 with temp HOME/TMPDIR; real ClaudeCountUsage and
  LaunchAgents before/after listings identical.
