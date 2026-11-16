# Encrypted history backups — v0.31.1

This is a recovery prerequisite for full-history importing. The encrypted history store can now be backed up and restored through the existing Backup and Restore actions. The Facebook importer and feed/message/data views still use bounded previews; they do not produce or browse full-history pages yet.

## Formats and authentication

Preview-only workspaces retain backup versions 1 (legacy) and 2. When additional history is detected, export uses version 3 instead of silently omitting it. Older Offline versions cannot open version-3 files; they remain compatible with preview-only files produced by this release.

Version 3 encrypts a recovery capsule with the existing workspace key and a fresh AES-GCM nonce. Its additional authenticated data has a separate `offline.history-backup.v3` protocol domain and binds the owner, archive generation, capsule revision, credential label and derivation salt. Changing version 3 to version 2 cannot turn the capsule into a valid old-format vault snapshot. The visible profile metadata remains outside the ciphertext, including the profile name; only the owner ID is an authentication boundary, as with earlier backups.

The capsule contains the original encrypted snapshot, encrypted history manifest and every encrypted page. The manifest retains the wrapped page key and resume cursor inside its original ciphertext. No plaintext history key is returned by the capture/checkpoint APIs. Original page bytes are preserved. The original snapshot and every history page are authenticated independently; owner, generation, run, position, page count, total record count and available source fingerprints must agree before a recovery write.

Capture checks the saved revision and history checkpoint and reads pages in one bounded read-only transaction. A competing checkpoint change rejects capture. A successful file is a coherent point-in-time copy; later writes are not included. Missing pages, orphaned runs, mismatched owner metadata and corrupted data reject the whole export.

## Atomic recovery

Recovery verifies the outer capsule and its complete contents before persistence. A write transaction spanning snapshots, history heads and history pages checks that the target owner has no saved snapshot, checkpoint or pages, then adds the entire bundle. A competing restore, quota/write failure or cancellation aborts the transaction, including any already queued snapshot/head/page additions. Recovery never overwrites an occupied or orphaned owner slot.

The family catalog remains in localStorage. Its existing verified staging and best-effort compensation surround the IndexedDB operation; localStorage and IndexedDB are not one atomic store. Power-loss recovery across that catalog boundary and native interactive acceptance remain limitations. No original Facebook ZIP or independent backup file is modified.

## Single-file limits

- At most 48 MiB combined ciphertext for the original snapshot, history manifest and pages.
- At most 4,096 history pages, each retaining the existing 500-record / 1 MiB decoded page limits.
- At most 72 MiB encoded inner recovery payload. The existing 128 MiB native file boundary remains.

These are recovery-file memory/safety limits, not new archive import caps or truncation rules. A larger bundle is refused as a whole. Preview-only formats retain their existing limits. Streaming/multipart recovery is still needed for larger histories; this release does not establish unlimited or production-ready full-history import.

Backups contain neither original ZIPs nor media binaries. The original ZIP is still required for media access and future verified-source import continuation. Lock/unmount cancels pending export preparation; an encrypted native write already dispatched can finish.

## Repeat verification

Run `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` with cached dependencies. Run `node scripts/check-preview-backup-browser.mjs` for isolated Windows Edge storage/crypto checks and restore-component smoke coverage using mocked native reads. Set `OFFLINE_EDGE_PATH` for another Edge location and `OFFLINE_BACKUP_SCREENSHOT` for an optional screenshot path. The script creates a fresh fictional browser profile, uses only its own localhost origin and closes it afterward. It never selects an existing user profile.

See [verified results and exclusions](VERIFICATION_0.31.1.md) and [native acceptance](ACCEPTANCE.md). Independent security review and native end-to-end recovery acceptance remain pending.
