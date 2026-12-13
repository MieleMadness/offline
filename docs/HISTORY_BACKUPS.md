# Encrypted history backups — v0.33.0

The Saved history importer saves reader receipts and encrypted batches. Backup and Restore preserve both partial and completed imports. Version 0.39.0 tracks encrypted page sizes and file diagnostics in the authenticated manifest and reconstructs the counters from existing receipts when appending to earlier checkpoints.

## Formats and authentication

Preview-only workspaces retain backup versions 1 (legacy) and 2. Legacy history uses version 3; receipt-bearing reader history uses version 4. Export never silently omits additional history. Files requiring newer page formats are rejected by older applications; preview-only files remain compatible.

Version 3 retains legacy history; version 4 carries reader receipts. Each encrypts a recovery capsule with the workspace key and a fresh AES-GCM nonce. Additional authenticated data uses separate `offline.history-backup.v3` / `.v4` domains and binds owner, generation, capsule revision, credential label and salt. Downgrading a version-4 header to version 3 or 2 fails authentication. Profile metadata, including the name, remains visible; only the owner ID is an authentication boundary, as with earlier backups.

The capsule contains the original encrypted snapshot, encrypted manifest and every encrypted page. Reader pages include an encrypted import receipt with input cursor, document position and any diagnostic. The manifest retains the wrapped page key, resume cursor and reader revision. No plaintext history key is returned by capture/checkpoint APIs. Original page bytes are preserved. Snapshot/page authentication, owner, generation, run, position, page/record counts, reader receipts and source fingerprints must agree before recovery writes.

Capture checks the saved revision and history checkpoint and reads pages in one bounded read-only transaction. A competing checkpoint change rejects capture. A successful file is a coherent point-in-time copy; later writes are not included. Missing pages, orphaned runs, mismatched owner metadata and corrupted data reject the whole export.

## Atomic recovery

Recovery verifies the outer capsule and its complete contents before persistence. A write transaction spanning snapshots, history heads and history pages checks that the target owner has no saved snapshot, checkpoint or pages, then adds the entire bundle. A competing restore, quota/write failure or cancellation aborts the transaction, including any already queued snapshot/head/page additions. Recovery never overwrites an occupied or orphaned owner slot.

The family catalog remains in localStorage. Its existing verified staging and best-effort compensation surround the IndexedDB operation; localStorage and IndexedDB are not one atomic store. Power-loss recovery across that catalog boundary and native interactive acceptance remain limitations. No original Facebook ZIP or independent backup file is modified.

## Single-file limits

- At most 48 MiB combined ciphertext for the original snapshot, history manifest and pages.
- At most 4,096 history pages, each retaining the 500-record / 1 MiB record-array limit. Reader receipts add at most 16 KiB; stored page envelopes have a separate 1 MiB + 32 KiB bound.
- At most 72 MiB encoded inner recovery payload. The existing 128 MiB native file boundary remains.

These are recovery-file memory/safety limits, not new archive import caps or truncation rules. A larger bundle is refused as a whole. Preview-only formats retain their existing limits. Streaming/multipart recovery is still needed for larger histories; this release does not establish unlimited or production-ready full-history import.

Backups contain neither original ZIPs nor media binaries. The original ZIP is still required for media access and future verified-source import continuation. Lock/unmount cancels pending export preparation; an encrypted native write already dispatched can finish.

Vault schema 3 prevents older executables from rewriting receipt-bearing live history. It preserves existing ciphertext but blocks older binaries from reopening the upgraded vault. Preview versions 1/2 and legacy history version 3 remain readable; version-4 files require v0.33.0 or later. Keep an independent backup before testing an upgrade if downgrade access matters.

## Repeat verification

Run `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` with cached dependencies. Run `node scripts/check-preview-backup-browser.mjs` for isolated Windows Edge storage/crypto checks and restore-component smoke coverage using mocked native reads. Set `OFFLINE_EDGE_PATH` for another Edge location and `OFFLINE_BACKUP_SCREENSHOT` for an optional screenshot path. The script creates a fresh fictional browser profile, uses only its own localhost origin and closes it afterward. It never selects an existing user profile.

See [verified results and exclusions](VERIFICATION_0.31.1.md) and [native acceptance](ACCEPTANCE.md). Independent security review and native end-to-end recovery acceptance remain pending.
