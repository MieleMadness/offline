# v0.32.0 local verification — 2026-11-16

This Offline change implements and registers a native read-only record-batch producer. The importer/UI are not connected to it, and normal preview caps remain.

## Passed locally on Windows

- Fresh baseline: 135 frontend tests passed before editing. The preceding v0.31.1 native tests and release build were already verified.
- Targeted native `social::` suite: 42 tests passed, including 12 new reader regressions and existing preview/HTML safety tests.
- `scripts/verify-local.ps1 -BuildDesktop -OfflineRust`: TypeScript validation, 135 frontend tests, production bundle, complete Windows Rust suite and unsigned release executable passed.
- Rust reported 69 passed and 2 ignored model-inference tests. Seven reported passes are generated-fixture cases that return early without `OFFLINE_ACCEPTANCE_FIXTURES`; those seven were inactive. The 12 new native tests ran.
- New coverage includes 3,501 JSON posts, 12,050 JSON messages, 3,105 HTML posts, account arrays/cards beyond preview caps, HTML/JSON message agreement, UTF-8 byte-bound continuation, oversized single-record refusal, cursor mismatch/position limits, stable IDs, unsafe later ZIP members, skipped-file diagnostics and candidates beyond the preview's 1,000-file budget.
- A fictional ZIP in a temporary Windows file exercises the same verified-reader helper called by the IPC command: wrong SHA is rejected, a retained source handle denies write access, the read returns the expected records, source bytes remain unchanged, and write access is available again after handle release.
- Executable metadata identifies product `Offline`, product/file version `0.32.0`. Package, Cargo/lockfile, Tauri, displayed version and CI/artifact labels agree. `git diff --check` passed.
- After final review added an explicit parser-revision field to cursor validation, repeated the complete locked/offline Rust suite and Windows executable build; both passed. The checksum below is for that final build.

Unsigned Lite/development executable SHA-256:

```text
9d16d8922f28eabd46ac8d0843dd3fbbf1cb65b4cc6f189c93fb5c53a8cec334
```

## Not established by these checks

Actual WebView2 IPC invocation, an encrypted full-history import coordinator, cancellation during hashing, crash/resume, retry deduplication, large-file performance and page-backed browsing remain pending. No existing native command was used to write history pages in this pass. Source requests currently rehash the whole ZIP and reparse one at-most-4-MiB document per batch; the [protocol and limitations](NATIVE_HISTORY_READER.md) describe the remaining gates.

The previous Edge backup/restore checks were not rerun because this change does not alter their storage/crypto implementation. Python checks, optional generated-ZIP acceptance, new AI model inference/accuracy, installer signing and new GitHub CI results were not verified. Only fictional fixtures were used; no private archive, Open Photo source/application, push, workflow dispatch or publication was involved.
