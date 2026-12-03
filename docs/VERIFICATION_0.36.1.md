# v0.36.1 local verification — 2026-11-17

This Offline phase adds a read-only Saved history view for encrypted batches. Normal imports, timeline, conversations, account-data sections and search still use bounded previews. No full-history import control is enabled.

## Passed locally

- Fresh baseline: all 185 frontend tests passed before editing. Corrected `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` passed TypeScript, all 190 frontend tests, production frontend, locked native tests and Windows release build.
- Five added tests cover one-checkpoint record/receipt/manifest reads without data-key exposure, receipt-free legacy pages, message sender/thread/Unicode/source fields, concealed account title/body/date/source, malformed legacy values, invalid dates, bounded strings and plain-text markup handling.
- The native suite reported 77 passes and two ignored model-inference tests. Seven optional generated-fixture cases were inactive without `OFFLINE_ACCEPTANCE_FIXTURES`; the reported pass count includes those seven. Existing native HTML/JSON parser regressions ran.
- Release and hidden-window debug acceptance builds passed. After keyboard-focus and toolbar refinements, TypeScript/production bundling and both Windows builds passed again. The native/parser code and dependency versions are unchanged.
- `./scripts/verify-native-history.ps1 -Executable <debug/offline.exe> -NodeExe <node.exe> -WorkspaceLifecycle -ScreenshotDirectory <owned-output-directory>` passed 21 actual native/UI checks in an isolated fictional WebView2 profile. The original nine history IPC checks and six workspace-lock/PIN checks still pass. Six new checks cover keyboard opening, a 25-row DOM limit and record paging; native 500+1 records/source receipts surviving PIN rotation with direct batch navigation; late-decryption cancellation on lock; an independent empty owner; explicit account reveal/reset with inert markup; and an empty invalid-JSON diagnostic batch.
- The UI history fixture comes from real native JSON IPC and coordinator commits. Separate manually encrypted consumer fixtures exercise hidden account records, legacy-shaped values, literal markup and warning presentation; these do not establish new native parsing coverage. Web Crypto, IndexedDB, PIN rotation and the packaged React renderer are real. Only scheduling is gated to expose cancellation races.
- Inspected desktop light and 600-pixel dark screenshots. Saved history keeps Backup and Lock in its header, supports reduced motion and keeps Lock within the viewport. Batch changes focus the new source heading. Narrow capture waits for the responsive sidebar transition to settle and checks the pane for horizontal overflow.
- Keyboard-driver attempts initially omitted Enter's character payload; another harness selector omitted the timeline's numeric badge. Correcting these harness details reached the actual new view. There was no application failure behind those harness stops.
- Product/file metadata is `Offline` / `0.36.1`. Package, Cargo/lockfile, Tauri, displayed version and workflow labels agree. `git diff --check` passed.

## Patch discipline

Unsigned Lite/development Windows release executable SHA-256:

```text
66c7f82eea34735bfcd7d2e0443f3c29d5cdad4062f478d6109776ac44661b44
```

The planned v0.36.0 run passed 190 frontend tests, then native `--locked` verification refused Cargo.lock. A broad version replacement had altered dependency entries equal to the old app version. Restored the committed dependency entries, changed only package `offline` to v0.36.1, retained `--locked` and reran verification. The final lockfile diff changes exactly that package version. Added an explicit repository instruction against global version replacement in dependency lockfiles.

## Scope and limits

The view decrypts one stored page of at most 500 records / 1 MiB encoded record data, plus its bounded receipt/envelope, and mounts 25 rows. Previous/next records stay within that page; batch navigation loads one other page. This is bounded paging, not streaming parsing or a large-library memory benchmark. Records remain in source order; dates are shown where available. The viewer has no full-history search, media loading, chronological timeline or conversation grouping.

Account details require explicit reveal and hide again after paging. Owner/revision/key binding hides obsolete results immediately; unmount/lock aborts reads and late results cannot publish content. Decryption already running may finish in memory. No new plaintext persistent store or encryption/backup format is introduced. Stored-record metadata and original ZIP files retain their existing privacy limitations.

Source warnings describe only the selected batch. No warning for one batch does not prove complete decoding, and scan exhaustion does not prove lossless Meta compatibility. Legacy generic fields that lack a supported text shape are not rendered as raw objects. HTML/JSON layout, text clipping and source-file limits remain.

Full-history import lifecycle/progress, aggregate coverage, integration with the usual views/search, native backup/recovery dialogs, crash/power-loss handling, large-archive memory/performance, independent security review and a signed installer remain pending. Current single-file backup limits and schema-3 downgrade restrictions still apply.

No real archive or existing user vault was opened. No Open Photo source/application, model/runtime changes, push, workflow dispatch or publication was involved. Python/optional generated-fixture checks, new AI inference/accuracy and new GitHub CI results were not verified.

See [acceptance](ACCEPTANCE.md), [storage](INCREMENTAL_HISTORY.md), [coordinator](HISTORY_IMPORT_COORDINATOR.md) and [roadmap](ROADMAP.md).
