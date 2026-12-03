# v0.35.0 local verification — 2026-11-17

This Offline phase protects the existing preview UI's asynchronous operation lifetime. It does not enable full-history import controls or page-backed browsing.

## Passed locally

- Fresh baseline: 178 frontend tests passed before editing. `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` then passed TypeScript, all 185 frontend tests, the production bundle, native tests and Windows release build.
- Four new lease tests cover overlap refusal, invalidation after completion/lock, an old completion failing to finish newer work, unmount/effect replay and independent family workspaces.
- Three new snapshot-write tests cover pre-aborted saves, in-flight replacement rollback preserving its old encrypted history and another owner, and late cancellation leaving a committed write intact.
- The unchanged native suite reported 77 passes and two ignored model-inference tests. Seven optional generated-fixture cases were inactive without `OFFLINE_ACCEPTANCE_FIXTURES`; the reported count includes them.
- A separate hidden debug acceptance build passed. Run `./scripts/verify-native-history.ps1 -Executable <debug/offline.exe> -NodeExe <node.exe> -WorkspaceLifecycle -ScreenshotDirectory <owned-output-directory>`, after building with `npx tauri build --debug --no-bundle --config scripts/native-history-qa.tauri.json`.
- The harness uses an isolated temporary WebView2 profile and fictional ZIP. Its nine real native history IPC/encrypted-commit checks passed again. Six additional checks drive the actual packaged Offline UI: locked startup; cancelled unlock unable to reveal records or finish a newer pending attempt; a fresh unlock opening the correct workspace; locking during credential derivation preserving the saved revision; successful PIN rotation/reopening; and family switching hiding records and requiring another unlock on return. Only Web Crypto derivation scheduling is gated; derivation/decryption/storage use their real implementations.
- Desktop light and 600-pixel dark screenshots were inspected. The first render exposed inherited dark text on the Cancel unlock control. The theme-token correction was followed by new release/debug builds and acceptance with a 4.5:1 text-contrast assertion and viewport-bound checks. Existing layout and motion are preserved.
- Executable product/file metadata is `Offline` / `0.35.0`; package, Cargo/lockfile, Tauri, displayed version and workflow labels agree. `git diff --check` passed.

Unsigned Lite/development Windows release executable SHA-256:

```text
0d1babd42f2752c8d2e3a99baeb48aafcb8eec8ae868324789a5df55ae3b125d
```

## Guarantees and limits

Lock/unmount invalidates the active UI lease and late results; a completed old action cannot clear a newer action's busy state. Callbacks retained from before lock/replacement cannot start work. Snapshot writes and replacement-history cleanup share one abortable IndexedDB transaction. Credential rotation and backup preparation receive the lease signal through their existing guards. A transaction already committed cannot be undone; locking reloads the actual saved revision before another unlock.

Cancellation cannot stop an already-running Web Crypto operation, close a dispatched native dialog, or preempt legacy native preview hashing/parsing. Those calls may finish in memory, but cancelled UI work cannot publish results or dispatch subsequent writes. An encrypted native backup-file write already dispatched may finish. This phase does not provide OS process/memory isolation or encrypt the original ZIP; saved content continues to require an owner-bound AES-GCM key. Profile selection alone is not authentication.

No vault/recovery format changes: live schema 3 and version-4 reader backups remain. Older executables cannot reopen an upgraded live vault. Full-history services remain separate from these normal preview controls: import progress/coverage, bounded history views/search, native recovery/crash acceptance, large-archive memory/performance and independent security review remain pending.

No private archive or existing user vault was opened. No Open Photo application/source, AI model/runtime changes, push, workflow dispatch or publication was involved. Python/optional generated-fixture checks, fresh model inference, installer/signing and new GitHub CI results were not verified.

See [security boundaries](SECURITY.md), [acceptance](ACCEPTANCE.md) and [roadmap](ROADMAP.md).
