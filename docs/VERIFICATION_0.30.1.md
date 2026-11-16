# v0.30.1 local verification — 2026-11-15

This change is in Offline (`MieleMadness/offline`). It adds a completeness/revision guard to the actual Backup action. It does not implement full-history backup/restore or enable full-history imports.

## Passed locally on Windows

- Fresh v0.29.0 baseline: 110 frontend tests passed before editing; that baseline's native tests and release build were verified in the preceding development pass.
- TypeScript validation and 120 frontend tests passed, including 10 new synthetic preview-backup regressions. Coverage includes persisted ciphertext round-trip, stale revisions/generations/deletion, completed and incomplete history, other owners, orphaned/mislabelled records, null checkpoints, cancellation, storage failure, queued writers and legacy database migration.
- `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` passed: type check, frontend tests, production bundle, Windows Rust suite and unsigned Windows release executable. A subsequent `cargo test --offline --locked --manifest-path src-tauri/Cargo.toml` passed with the committed native lockfile.
- Rust reported 57 passed, 2 ignored. Seven reported passes are environment-gated generated-fixture cases that return early when `OFFLINE_ACCEPTANCE_FIXTURES` is unset; those seven were inactive here. The two ignored tests require local Ollama inference. Existing synthetic in-memory ZIP parser tests ran.
- `node scripts/check-preview-backup-browser.mjs` passed eight checks in a fresh headless Microsoft Edge 157 profile with real IndexedDB and Web Crypto. It verified no plaintext social text in exported content, encrypted recovery, owner isolation, history omission refusal without changing pages, stale revision rejection, replacement cleanup, cancellation and primary-key detection of a mislabelled orphan page. It used only fictional data and its own localhost origin. The harness waits for the owned secure page before loading the probe; initial harness startup attempts required a localhost sandbox exception and a readiness correction, not application changes.
- Executable metadata identifies product `Offline`, product/file version `0.30.1`. Package, Cargo/lockfile, Tauri, displayed version and CI/artifact labels agree. `git diff --check` passed.

Unsigned Lite/development executable SHA-256:

```text
037a5ce1577070de0fe20c61cc8a167efc48d896abf7719fcb1058df13e8c405
```

No private archive fixtures were used. No Open Photo source/application was changed or opened. No push, GitHub workflow or installer publication occurred.

## Failed check and patch discipline

The planned v0.30.0 fast/frontend checks passed, but native verification failed before compilation because Cargo attempted a registry lookup and could not resolve `index.crates.io`. The patch advanced to v0.30.1. The existing resolved native dependency graph was retained in `src-tauri/Cargo.lock`, local/CI native tests now require that lockfile, and the local verification script supports `-OfflineRust`. That flag requires dependencies/toolchains already cached; it is not an offline dependency installer. It restores the caller's previous Cargo offline setting on exit. Generated Tauri schemas are ignored.

## Remaining checks and boundaries

- Interactive native save-dialog flow, profile switching while a dialog is open, error-announcement/visual acceptance and manual backup restore are pending. The Edge test exercises storage/crypto, not the Tauri dialogs or native file writer. Existing native backup-file tests ran with the Rust suite.
- Cancelling a session prevents later preparation/write dispatch. An encrypted native write already dispatched can finish; cancellation cannot retract it.
- A successful backup is a coherent point-in-time preview copy. Writes committed afterward are not included. Additional history is refused, not silently truncated or deleted. The guard uses bounded existence probes and does not decrypt or enumerate history pages.
- Python fixture/compliance checks, generated external-ZIP acceptance, fresh AI setup/inference, model accuracy, air-gapped model-pack operation, installer signing and new GitHub CI results were not verified in this pass.
- Full-history backup/restore, resumable native import batches, page-backed browsing/search and encrypted full-library face indexing remain unfinished. Current preview import limits remain.

See [acceptance](ACCEPTANCE.md), [incremental history](INCREMENTAL_HISTORY.md) and [roadmap](ROADMAP.md).
