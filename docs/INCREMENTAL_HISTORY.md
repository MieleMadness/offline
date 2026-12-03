# Incremental encrypted history

## v0.21.1 storage foundation

The history store is implemented and tested. A backend coordinator now uses it for explicit batch steps, but the interactive ZIP importer and feed/message views **do not yet use it**, so their preview caps remain. This does not claim full-history UI importing.

`HistoryStore.open(owner, snapshot, key, signal)` authenticates the supplied snapshot key and checks the current saved revision. Each `append` accepts one page of at most 500 records and 1 MiB of encoded JSON, together with a source SHA-256 and continuation cursor. There is no total-history record cap in this storage API. Actual disk quota still applies.

Pages use AES-GCM with a random per-import data key. The data key is wrapped inside the encrypted checkpoint using the workspace key. Owner, archive generation, import run and page position are authenticated as additional data. The checkpoint encrypts the source digest, record/page counts, cursor and wrapped data key. The public checkpoint API never returns the data key. Stored owner IDs and random generation/run IDs are metadata; ciphertext sizes and page keys are not padded or hidden.

A page and its next checkpoint commit in one IndexedDB transaction. Stale revisions, competing appenders and repeated checkpoints are rejected. A failed or aborted transaction preserves the prior checkpoint without leaving an orphan page. Callers must abort their session signal when locking or unmounting a workspace; new import/UI code must wire this explicitly before enabling background imports.

`rotateCredentials` rewraps the checkpoint data key and replaces the snapshot in one transaction. It preserves encrypted page bytes. The current PIN/passphrase change flow uses this path for new-format snapshots. A failed rotation leaves the previous credential and history intact. Ordinary same-generation text-index saves preserve pages but invalidate old store handles; callers reopen with the new snapshot revision. Archive replacement or owner deletion removes the corresponding pages in the same transaction as the snapshot change.

## Storage and backup compatibility

- The existing database name remains `offline.profile-vaults.v1`; v0.33.0 advances its IndexedDB schema to version 3 to block older writers that do not preserve reader receipts. Existing ciphertext is not rewritten merely by opening it. Older executables cannot reopen the upgraded live vault.
- Legacy snapshots retain their original AES-GCM additional data and still decrypt. New snapshots also authenticate a random archive generation (`epoch`). A legacy snapshot must be saved in the new format before a history run can begin.
- New-generation preview backups use backup format version 2, including the authenticated generation. Legacy version-1 backups remain readable. **Older Offline executables cannot open the upgraded IndexedDB database or new version-2 backups.** Preserve an earlier backup before testing an upgrade if downgrade access matters.
- Live Backup preserves version-1/2 preview files, version-3 legacy history and version-4 receipt-bearing reader history. Bounded recovery includes the original ciphertext, encrypted checkpoint, every page and its encrypted receipt, verified before one atomic IndexedDB commit. Oversized or inconsistent bundles are refused without omission. See [formats and limits](HISTORY_BACKUPS.md).
- The Windows native reader verifies the actual ZIP against its expected digest. The v0.33.0 coordinator can connect its responses to encrypted storage, but is not called by UI controls yet. This storage module validates digest format and prevents mixing digests within a run; it does not hash an original ZIP itself. Reader receipts authenticate cursor/diagnostic context with each page and the manifest binds the reader revision.

## Remaining integration

1. The [Windows native reader](NATIVE_HISTORY_READER.md) now implements read-only JSON/HTML document windows, continuation, cryptographic checks and cancellable verified-source reuse. A selected path or matching inventory alone remains insufficient authentication. Measure large-archive costs before enabling imports.
2. Connect the [coordinator](HISTORY_IMPORT_COORDINATOR.md) to UI lifecycle and coverage reporting. Its authenticated cursor, generation/source checks, position-derived identity validation and atomic commits are implemented; synthetic actual native IPC/encrypted-import acceptance passes in v0.34.0. Crash recovery and lock/unmount UI wiring remain pending.
3. Complete native recovery acceptance and larger streaming/multipart backup before enabling durable full-history imports. Bounded version-3 history recovery, wrapped-key preservation and atomic restore are implemented in v0.31.1.
4. v0.36.1 adds the read-only Saved history pane, showing 25 records from one authenticated encrypted batch with its source receipt. Integrating the normal feed, Messenger, account-data sections and search remains pending. Preserve family isolation without loading all pages into a single React object.
5. Exercise interrupted imports, large real-world layouts, quota exhaustion and migration in native Windows WebView2. Complete independent security review before production claims.

## Verification

- v0.30.1 adds 10 preview export guard tests and opt-in real Edge IndexedDB acceptance: `node scripts/check-preview-backup-browser.mjs`. The script creates an isolated temporary browser profile containing fictional data only, uses a localhost test origin and never selects an existing user profile. Set `OFFLINE_EDGE_PATH` if Edge is installed elsewhere. This verifies storage operations, not native dialog/visual acceptance. See [current verification](VERIFICATION_0.30.1.md).

- TypeScript and 78 frontend tests pass, including 13 history-store tests using pinned `fake-indexeddb` 6.2.8.
- Tests cover concurrent writers, checkpoint replay/source mismatch, failed-write rollback, cancellation during encryption, per-page UTF-8 bounds, ciphertext relabelling across owners/generations/runs/pages, credential rotation and rollback, owner deletion, same-generation saves and legacy database/backup compatibility.
- An isolated headless Microsoft Edge profile verifies real IndexedDB v1-to-v2 migration, preview backup round-trip, exclusive concurrent append, resume after browser reload, encrypted checkpoint metadata, stale-revision rejection, credential rotation retaining pages, replacement cleanup and deletion. Only fictional content was used.
- The first planned v0.21 TypeScript check rejected an invalid color literal in a fictional test profile. It was corrected and the patch version advanced to v0.21.1. No production type checks were bypassed.
- The v0.21.1 baseline did not implement full-history recovery. Bounded recovery is now verified in v0.31.1; full-history importing, larger recovery and interactive native WebView2 acceptance remain pending. Existing native parser tests do not establish these features.
