# v0.34.0 local verification — 2026-11-16

This Offline phase adds cancellable cached native history sources and makes the session transport the encrypted coordinator's default. Import controls and page-backed views remain unwired.

## Passed locally

- Fresh baseline: all 170 frontend tests passed before editing.
- `scripts/verify-local.ps1 -BuildDesktop -OfflineRust`: TypeScript, 178 frontend tests, production frontend bundle, native suite and Windows release executable build passed. No failed application build required a patch increment.
- Rust reported 77 passed and two ignored model-inference tests. Seven generated-fixture cases return early without `OFFLINE_ACCEPTANCE_FIXTURES`; those seven were inactive. Seven added native tests cover deterministic hash cancellation, traversal checkpoints, context/overlap rejection, busy-slot retention, cached 500+1 record reading and Windows handle release after EOF/cancel/verification errors.
- Eight new transport tests cover token reuse, EOF retry, late reservations, cancellation during opening/reading, retargeting refusal, overlap/error cleanup, explicit close and pre-aborted signals.
- Build a separate hidden-window debug acceptance executable with `npx tauri build --debug --no-bundle --config scripts/native-history-qa.tauri.json`; this build passed. Run `./scripts/verify-native-history.ps1 -Executable <debug/offline.exe> -NodeExe <node.exe>`. The helper creates an isolated temporary WebView2 profile and 67,128,568-byte fictional ZIP, then cleans up its owned process/files. Never point it at a user vault.
- Nine real native WebView2 checks passed: isolated profile, wrong-SHA rejection/cleanup, encrypted 500-record first commit retaining the source lock, second commit reaching 501 records/two pages using one open and two read commands, EOF handle release, cross-workspace cancellation refusal, cancellation racing verification, bounded four-slot cleanup and unchanged original bytes. The observed verification opening was actually cancelled. The harness uses the real transport factory with a command observer forwarding every request to real Tauri IPC; no native response is mocked. Stored pages/receipts are decrypted and checked through the real coordinator/store with Web Crypto/IndexedDB.
- Two acceptance-harness attempts exposed startup timing and Tauri's immutable internal invoke property. The final harness waits for the application document and observes through the existing injectable transport. These were harness corrections; application checks/builds stayed green.
- Product metadata is `Offline`, product/file version `0.34.0`. Package, Cargo/lockfile, Tauri, displayed version and CI/artifact labels agree. `git diff --check` passed.

Unsigned Lite/development Windows release executable SHA-256:

```text
7338a16e125c32f610336c4f91dcec26cdc888992f27bd8010f479e32088cde9
```

## Limits and exclusions

Cancellation is cooperative. It cannot preempt an OS call or one bounded 4 MiB JSON/HTML parse; checks run around parsing, during I/O/hash/decompression, directory entries and record visits. Sorting and other bounded work complete before the next check. A cancelled busy source retains its registry slot until its worker exits. The source handle and validated directory order are reused, but each window reparses a bounded document. Legacy `read_history_page` remains uncancellable and is no longer the default coordinator transport.

UI ownership of lock/switch/replacement cancellation, progress/coverage reporting, page-backed browsing/search, interactive native recovery, crash/power-loss handling, large-archive performance/memory and independent security review remain pending. Existing HTML/JSON parser limits and diagnostics remain; cursor exhaustion does not establish lossless Meta export compatibility. Current actual-IPC fixture is JSON; HTML compatibility remains covered by native parser regressions, not a new interactive import check.

No vault/recovery format changes: schema 3 blocks older writers without rewriting ciphertext; version-4 reader backups require v0.33.0 or later. No real vault or private archive was opened. Source tokens are not encryption credentials. Existing workspace AES protection remains required.

Python checks, optional generated-fixture acceptance, new model inference/accuracy, installer signing and new GitHub CI results were not verified. No Open Photo source/application, push, workflow dispatch or publication was involved. AI model/runtime selection is unchanged.

See [source protocol](NATIVE_HISTORY_READER.md), [coordinator](HISTORY_IMPORT_COORDINATOR.md), [acceptance](ACCEPTANCE.md) and [roadmap](ROADMAP.md).
