# Go port status

Branch: `feat/go-port` from `main` at `e3e806e`. Do not merge, push, or run live
install/uninstall/heal/enable-heal/launchctl/schtasks/codesign/xattr against the
real machine.

## Stage checklist

- [ ] Stage 0 — plan and status docs, reviewed baseline (`docs/GO-PORT-PLAN.md`, this file)
- [ ] Stage 1 — `internal/asar` + `internal/integrity` with Node parity tests
- [ ] Stage 2 — `internal/locate` with per-platform path/install tests
- [ ] Stage 3 — `internal/patch` byte-for-byte patch/unpatch/extension/runtime tests
- [ ] Stage 4 — `internal/platform` darwin/windows process, signing, integrity, download, install helpers
- [ ] Stage 5 — `internal/heal` runner, lock, logger, scheduler, status, agent management
- [ ] Stage 6 — `internal/doctor` read-only output/redaction parity
- [ ] Stage 7 — `internal/update` ZIP/checksum/Ed25519/atomic swap/state/cache + payload embedding
- [ ] Stage 8 — `cmd/ccu` CLI wiring, README untested warning, full gate and report

## Findings needing a design decision

- (none yet)

## Stage gate log

Record test counts, cross-build targets, and real-directory comparison for each
stage here as it passes.
