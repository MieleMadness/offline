# Encrypted history backups — v0.47.0

The Saved history importer saves reader receipts and encrypted batches. Backup and Restore preserve both partial and completed imports. Version 0.39.0 tracks encrypted page sizes and file diagnostics in the authenticated manifest and reconstructs the counters from existing receipts when appending to earlier checkpoints.

## Formats and authentication

Preview-only workspaces retain backup versions 1 (legacy) and 2. Through 48 MiB of combined ciphertext, legacy history uses version 3 and reader history uses version 4. Larger histories use version 5 and require Offline 0.47.0 or later. Export never silently omits additional history. Files requiring newer page formats are rejected by older applications; preview-only files remain compatible.

Version 3 retains legacy history; version 4 carries reader receipts. Each encrypts a recovery capsule with the workspace key and a fresh AES-GCM nonce. Additional authenticated data uses separate `offline.history-backup.v3` / `.v4` domains and binds owner, generation, capsule revision, credential label and salt. Downgrading a version-4 header to version 3 or 2 fails authentication. Profile metadata, including the name, remains visible; only the owner ID is an authentication boundary, as with earlier backups.

Version 5 uses the same authenticated fields in its own `offline.history-backup.v5` domain. The capsule contains a big-endian 32-bit length and a UTF-8 JSON header up to 1,024 bytes. It binds the original snapshot revision, run ID, head revision, page count and reader flag. A sequence of binary frames carries the snapshot, manifest and ordered pages. Each frame holds a big-endian 32-bit ciphertext length, a 12-byte IV and the exact stored ciphertext. The reader rejects bad lengths, trailing bytes and mismatched reader metadata. It derives the owner and epoch from the authenticated envelope and checks the run and page index during decryption. Only the outer JSON needs base64 encoding.

The capsule contains the original encrypted snapshot, encrypted manifest and every encrypted page. Reader pages include an encrypted import receipt with input cursor, document position and any diagnostic. The manifest retains the wrapped page key, resume cursor and reader revision. No plaintext history key is returned by capture/checkpoint APIs. Original page bytes are preserved. Snapshot/page authentication, owner, generation, run, position, page/record counts, reader receipts and source fingerprints must agree before recovery writes.

Capture checks the saved revision and history checkpoint and reads pages in one bounded read-only transaction. A competing checkpoint change rejects capture. A successful file is a coherent point-in-time copy; later writes are not included. Missing pages, orphaned runs, mismatched owner metadata and corrupted data reject the whole export.

## Atomic recovery

Recovery verifies the outer capsule and its complete contents before persistence. A write transaction spanning snapshots, history heads and history pages checks that the target owner has no saved snapshot, checkpoint or pages, then adds the entire bundle. A competing restore, quota/write failure or cancellation aborts the transaction, including any already queued snapshot/head/page additions. Recovery never overwrites an occupied or orphaned owner slot.

The family catalog remains in localStorage. Its existing verified staging and best-effort compensation surround the IndexedDB operation; localStorage and IndexedDB are not one atomic store. Power-loss recovery across that catalog boundary and native interactive acceptance remain limitations. No original Facebook ZIP or independent backup file is modified.

## Single-file limits

- At most 88 MiB combined ciphertext for the original snapshot, history manifest and pages.
- At most 4,096 history pages, each retaining the 500-record / 1 MiB record-array limit. Reader receipts add at most 16 KiB; stored page envelopes have a separate 1 MiB + 32 KiB bound.
- Version 3 and 4 payloads retain the 72 MiB inner JSON limit. Version 5 allows 90 MiB for the encrypted capsule, including frame metadata and authentication. The native file limit stays at 128 MiB.

The original ZIP can be much larger. Saved history stops before committing a batch above either recovery limit. Earlier batches remain available. The separate preview parser and vector index budgets are unchanged. The native bridge passes at most 2 MiB of file content per message and checks byte offsets and the final length. A single transfer owns the native buffer. Cancellation or a workspace reload discards an unfinished transfer. Publication still uses a flushed temporary file and an atomic no-overwrite link. Export and restore still assemble a complete file in memory. Larger histories need streaming or multipart recovery.

Backups contain neither original ZIPs nor media binaries. The original ZIP is still required for media access and future verified-source import continuation. Lock/unmount cancels pending export preparation; cancellation between transfer chunks discards the buffered file. A final native write already dispatched can finish.

Vault schema 3 prevents older executables from rewriting receipt-bearing live history. It preserves existing ciphertext but blocks older binaries from reopening the upgraded vault. Preview versions 1/2 and legacy history version 3 remain readable; version-4 files require v0.33.0 or later. Keep an independent backup before testing an upgrade if downgrade access matters.

## Windows recovery checks

The [recovery harness](../scripts/check-import-recovery.mjs) uses disposable WebView2 data folders and 1,003 fictional posts. On Windows with project dependencies installed, run these steps from the repository root using Cargo’s default target directory. If you set `CARGO_TARGET_DIR`, use its debug example path.

```powershell
npm run build
if ($LASTEXITCODE) { throw "Frontend build failed" }
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --example workspace_qa
if ($LASTEXITCODE) { throw "Test host build failed" }
./scripts/verify-native-history.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -InProcess -RecoveryOnly
```

Omit `-RecoveryOnly` for the full suite. Run the Rust tests before building this example, as a later Cargo test build can replace the bundled test host with a development build.

1. Commit 500 records and save a version 4 file using the native writer. After the next page and manifest requests succeed, hold the transaction open with reads. Exit the test host before commit. The parent requires the expected exit code and test marker.
2. Reopen the original vault in another process. Verify the same checkpoint and record order. Set a one-byte storage quota for this isolated app origin. Require a quota error, zero progress updates and no extra page. Remove the quota and finish with exactly 1,003 unique record IDs.
3. Read the backup through native IPC into a separate, empty WebView2 profile. Re-derive the key with the fictional passphrase. Force a restore quota failure and confirm the snapshot, head and page stores remain empty. Retry without the override. The restore finishes before the importer receives the ZIP path. Resume and check all ordinals and IDs. Opening the completed import again must leave three pages.
4. Compare the ZIP and backup fingerprints. Native tests separately inject disk-full errors after a partial temporary write and a quota error before publication. Both cases must leave the destination and temporary folder empty and permit a retry.

Vault writes request strict IndexedDB durability and progress follows transaction completion. The suite models an application exit and storage limits. Physical power loss, hardware write caches, a genuinely full filesystem and failures between the catalog and vault writes remain outside these checks.

## Large archive checks

Use `-InProcess -LargeOnly` in place of `-InProcess -RecoveryOnly` above or run the default full Windows suite. The [benchmark](../scripts/check-large-history.mjs) uses three disposable processes. Eighteen 4 MiB JSON members contain 1,000 fictional posts each. A nineteenth member exceeds 4 MiB by one byte. The ZIP remains read-only.

1. Save a preview and pause after 12,000 records. Exit the first process.
2. Reopen the vault, resume to 14,000, 16,000 and 17,000 records in separate sessions and export a version 5 file.
3. Restore in a fresh profile with just the file and passphrase. Reconnect the original ZIP, finish at 18,000 records, and reopen the completed import. Verify each document, ordinal and post body, 18,000 distinct IDs, one skipped file and unchanged input hashes.

The harness samples WebView2 JavaScript heap and backing storage approximately every 125 ms when the renderer responds. PowerShell samples the native host working set every 250 ms. These independent samples can miss short peaks, especially during synchronous encoding. Garbage collection can move allocations into a later phase. Report each metric separately. No timing or memory threshold determines pass or fail.

### Local Windows sample

These results come from one debug WebView2 run on fictional data. The 17,000-record backup held 80.6 MiB of preview and page ciphertext plus a small manifest. The resulting file was 107.4 MiB. Completion brought the preview and pages to 84.6 MiB. The archive had 91 batches including the oversized member diagnostic.

| Operation | Elapsed seconds | First saved batch in seconds | Sampled JS heap high in MiB | Sampled backing storage high in MiB |
| --- | ---: | ---: | ---: | ---: |
| Start through 12,000 | 23.89 | 2.14 | 59 | 78 |
| Resume through 14,000 | 5.26 | 2.36 | 42 | 83 |
| Resume through 16,000 | 5.78 | 2.62 | 62 | 112 |
| Resume through 17,000 | 3.65 | 2.38 | 71 | 77 |
| Save backup | 4.57 | — | 217 | 58 |
| Restore in fresh storage | 7.80 | — | 324 | 326 |
| Resume through 18,000 | 3.98 | 2.47 | 325 | 302 |
| Reopen completed history | 0.87 | — | 68 | 103 |

The sampled native host working set peaked at 61 MiB for the initial import, 143 MiB for the process that resumed and exported, and 174 MiB for restore and completion. An earlier run with the same synthetic workload and a single whole-file message reached 1,003 MiB for resume and export and 786 MiB for restore and completion. The native figures exclude the renderer. The renderer still holds substantial memory for JSON, cryptography and atomic restore. These are engineering measurements from separate runs, with no guarantee of performance or total system memory use on another device.

## Repeat verification

Run `scripts/verify-local.ps1 -BuildDesktop -OfflineRust` with cached dependencies. Run `node scripts/check-preview-backup-browser.mjs` for isolated Windows Edge storage/crypto checks and restore-component smoke coverage using mocked native reads. Set `OFFLINE_EDGE_PATH` for another Edge location and `OFFLINE_BACKUP_SCREENSHOT` for an optional screenshot path. The script creates a fresh fictional browser profile, uses only its own localhost origin and closes it afterward. It never selects an existing user profile.

See [verified results and exclusions](VERIFICATION_0.31.1.md) and [native acceptance](ACCEPTANCE.md). Independent security review and interactive file-picker testing remain pending.
