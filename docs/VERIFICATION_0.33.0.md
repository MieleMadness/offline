# v0.33.0 local verification — 2026-11-16

This Offline phase adds the backend encrypted import coordinator, persistent receipts, native protocol v2, version-4 recovery and a vault writer-version gate. No import control or page-backed view is enabled.

## Passed locally

- Fresh baseline: 135 frontend tests passed before editing. The preceding v0.32.0 Windows build/native suite was already verified.
- Local verification passed using `scripts/verify-local.ps1 -BuildDesktop -OfflineRust`. After adding the final JSON-property-order regression, repeated TypeScript validation, all 170 frontend tests and `npx tauri build --no-bundle`; all passed. The unchanged native suite had passed in the full script run.
- The 35 new coordinator tests cover resume, diagnostics, version-4 recovery/downgrade refusal, native canonical envelopes, Unicode identity agreement, malformed/foreign/stale/replayed batches, duplicate positions/IDs, cancellation, quota retry, competing/overlapping sessions, legacy-checkpoint refusal, source failure, captured-generation mutation, missing fingerprints, byte bounds and vault-version migration.
- Rust reported 70 passed and 2 ignored model-inference tests. Seven generated-fixture cases return early without `OFFLINE_ACCEPTANCE_FIXTURES`; those seven were inactive. The added Rust test independently checks the same fictional Unicode record fixture consumed by the TypeScript coordinator. Existing verified-source Windows tests ran.
- `node scripts/check-preview-backup-browser.mjs`: 23 checks passed in isolated Windows Edge 157 with real IndexedDB/Web Crypto. Added coverage verifies vault v2-to-v3 migration retaining encrypted bytes, older-writer refusal, coordinator/receipt commit, version-4 recovery and downgrade refusal, completed checkpoint recovery, late-result cancellation and quota retry. Native reader responses and component native file reads are mocked; the profile contains fictional data only.
- Executable resource metadata identifies product `Offline`, product/file version `0.33.0`. Package, Cargo/lockfile, Tauri, displayed version and CI/artifact labels agree. `git diff --check` passed.

Unsigned Lite/development executable SHA-256:

```text
2471405680ed26c7a55c95805d5789c6c9375bbed00525b4e85a9d395003408f
```

## Compatibility and exclusions

Opening this version upgrades the live vault to schema 3 without rewriting ciphertext. Older executables cannot reopen it. Reader-history backup version 4 requires v0.33.0 or later; old preview and legacy-history files remain readable. No real user vault was opened or upgraded during this work.

Actual native IPC-to-coordinator import, UI lifecycle/cancellation wiring, cooperative cancellation during native hashing, page-backed browsing/search, crash/power-loss and large-archive acceptance remain pending. The same bounded single-file recovery limits apply. Native and coordinator tests do not establish complete Facebook export compatibility or production security review.

Python checks, optional generated-ZIP acceptance, new AI inference/accuracy, installer signing and new GitHub CI results were not verified. No private archive fixtures, Open Photo source/application, push, workflow dispatch or publication was involved. AI models/runtime selection and original archives are unchanged.

See [coordinator and gates](HISTORY_IMPORT_COORDINATOR.md), [formats](HISTORY_BACKUPS.md) and [roadmap](ROADMAP.md).
