# Encrypted history backups — v0.52.2

The Saved history importer saves reader receipts and encrypted batches. Backup and Restore preserve both partial and completed imports. Version 0.39.0 tracks encrypted page sizes and file diagnostics in the authenticated manifest and reconstructs the counters from existing receipts when appending to earlier checkpoints.

## Progress and storage

When saving a large history, choose a destination in **Backup**. Offline shows the estimated file size and free space on that drive when available. The counter shows bytes written. The percentage tracks completed parts for version 6 and bytes for older formats. A small final part counts as one part. Choose **Cancel backup** to discard the unfinished file and pick a different drive.

In **Restore**, choose a file to see its size and suggested free space before entering the original PIN or passphrase. Allow roughly twice the file size for recovery, including temporary encrypted pages. This planning estimate varies with the database, encryption format and device. Offline uses the lower of the Windows app drive reading and remaining WebView2 quota when both are available. Windows and WebView2 may report estimates, and other programs can use storage during a transfer. If space is unknown or looks low, the guidance still permits a retry.

Restore shows bytes read during verification. **Cancel restore** clears the secret and removes temporary pages. Enter the secret again to restart from the beginning. Canceling a file read lets you select another file. Operations without a known total display a stage label. Cancellation can take until the current file or encryption operation finishes. After verification the final save cannot be canceled using the transfer controls. Wait for confirmation before disconnecting the drive.

## Formats and authentication

Preview-only workspaces retain versions 1 and 2. Offline still opens legacy version 3, reader version 4 and compact version 5 backups. The app uses version 6 for large histories and checkpoints without byte counters. Smaller reader histories within the 48 MiB budget, including 16,400 bytes reserved for the manifest, normally use version 4. Version 6 files require Offline 0.48.0 or later. Use 0.52.2 or later for files above 352 MiB or combined ciphertext above 256 MiB.

Version 3 retains legacy history; version 4 carries reader receipts. Each encrypts a recovery capsule with the workspace key and a fresh AES-GCM nonce. Additional authenticated data uses separate `offline.history-backup.v3` / `.v4` domains and binds owner, generation, capsule revision, credential label and salt. Downgrading a version-4 header to version 3 or 2 fails authentication. Profile metadata, including the name, remains visible; only the owner ID is an authentication boundary, as with earlier backups.

Version 5 uses the same authenticated fields in its own `offline.history-backup.v5` domain. The capsule contains a big-endian 32-bit length and a UTF-8 JSON header up to 1,024 bytes. It binds the original snapshot revision, run ID, head revision, page count and reader flag. A sequence of binary frames carries the snapshot, manifest and ordered pages. Each frame holds a big-endian 32-bit ciphertext length, a 12-byte IV and the exact stored ciphertext. The reader rejects bad lengths, trailing bytes and mismatched reader metadata. It derives the owner and epoch from the authenticated envelope and checks the run and page index during decryption. Only the outer JSON needs base64 encoding.

For versions 3–5, the capsule contains the original encrypted snapshot, encrypted manifest and every encrypted page. Reader pages include an encrypted import receipt with input cursor, document position and any diagnostic. The manifest retains the wrapped page key, resume cursor and reader revision. No plaintext history key is returned by capture/checkpoint APIs. Original page bytes are preserved. Snapshot/page authentication, owner, generation, run, position, page/record counts, reader receipts and source fingerprints must agree before recovery writes.

For versions 3–5, capture checks the saved revision and history checkpoint and reads pages in one bounded read-only transaction. A competing checkpoint change rejects capture. A successful file is a coherent point-in-time copy; later writes are not included. Missing pages, orphaned runs, mismatched owner metadata and corrupted data reject the whole export.

## Streamed recovery

**Keep the complete `.offlinevault` file.** Offline handles the parts inside this one file. Select it in Restore, provide the original PIN or passphrase and leave room for temporary encrypted pages. A failed restore can be restarted from the same file. A partial history resumes from its last saved import batch after you reconnect the original ZIP. A restore interrupted midway starts again at the beginning of the backup.

The version 6 file starts with `OFFLINE6 ` followed by a JSON header and a newline. Only the header is needed for the credential prompt. The authenticated descriptor names the original snapshot revision, length and IV, the encrypted history head, run ID and page count. Each following line contains a fresh 12-byte IV and ciphertext in base64. The snapshot uses slices of up to 1 MiB. Each subsequent part holds one original page IV and ciphertext. AES-GCM additional data binds the version, owner, epoch, new export revision, credential type, salt and a big-endian four-byte part number. The descriptor uses number zero. A different export of the same checkpoint has its own revision. The reader verifies the selected header again, every part and exact end of file. Visible profile metadata, file size and part boundaries are observable.

The exporter rechecks the checkpoint between four-page windows and validates owner counts at both ends. A private temporary file is flushed and linked without replacing an existing destination only after validation finishes. Cancellation removes the temporary file. On Windows the writer marks the file for deletion on handle close until the data has been flushed.

An exclusive Web Lock serializes streamed restores and startup cleanup. A strict transaction confirms an empty profile slot and records a reservation in the history head store under a reserved array key. Profile keys in that store are strings. Offline writes each authenticated encrypted page once, using its final owner, run and sequence key. Each transaction requests strict durability. No preview or history checkpoint can be opened yet. Normal snapshot saves, removals and competing restores check the reservation.

After checking the entire file, the final strict transaction verifies the reservation, run and owner counts, installs the snapshot and checkpoint, saves a catalog recovery receipt and removes the reservation. An interrupted staging run leaves a marker. At startup or the next streamed restore, Offline removes only that run's pages after checking that no snapshot or checkpoint was published. It also reclaims old scratch rows from versions 0.48 through 0.50. A full disk can delay cleanup. Free space and reopen Offline before retrying. Version 6 keeps the preview and decoded contents in memory while processing history pages incrementally.

## Atomic recovery

Recovery verifies the complete contents before publishing profile data. For history versions 3–5, a write transaction spanning snapshots, history heads and history pages checks that the target owner has no saved snapshot, checkpoint or pages, then adds the entire bundle. A competing restore, quota/write failure or cancellation aborts the transaction, including any already queued snapshot/head/page additions. Recovery never overwrites an occupied or orphaned owner slot.

The family catalog remains in localStorage. Its writes and IndexedDB cannot commit atomically. For version 6 restores completed with 0.51.0 or later, the vault also retains the original visible family profile metadata and run ID in a receipt. This contains no secret or post content. On startup, Offline can add a missing profile if the snapshot and matching checkpoint still exist. Existing names and selections take priority. Deleting or replacing the saved history removes its receipt. Repair will not overwrite a malformed or full catalog. A crash before the vault commits can leave an empty profile name. Restore the same backup again to reuse that ID. No original Facebook ZIP or independent backup is changed.

## Single-file limits

- Version 6 allows up to 384 MiB combined ciphertext for the original snapshot, history manifest and pages. The preview is capped at 90 MiB. The encoded file is capped at 528 MiB.
- At most 4,096 history pages, each retaining the 500-record / 1 MiB record-array limit. Reader receipts add at most 16 KiB; stored page envelopes have a separate 1 MiB + 32 KiB bound.
- Version 3 and 4 payloads retain the 72 MiB inner JSON limit. Version 5 allows 90 MiB for the encrypted capsule, including frame metadata and authentication. Version 5 retains its 88 MiB combined budget. The native limit for versions 1–5 remains 128 MiB.

The original ZIP can be much larger. Saved history stops before committing a batch above either recovery limit. Earlier batches remain available. The separate preview parser and vector index budgets are unchanged. The native bridge passes at most 2 MiB of file content per message and checks byte offsets and the final length. A single transfer owns the native buffer. Cancellation or a workspace reload discards an unfinished transfer. Publication still uses a flushed temporary file and an atomic no-overwrite link. Only versions 1–5 assemble the complete encoded file in memory.

Backups contain neither original ZIPs nor media binaries. The original ZIP is still required for media access and future verified-source import continuation. Lock/unmount cancels pending export preparation; cancellation between transfer chunks discards the buffered file. A final native write already dispatched can finish.

Vault schema 3 prevents older executables from rewriting receipt-bearing live history. It preserves existing ciphertext but blocks older binaries from reopening the upgraded vault. Preview versions 1/2 and legacy history version 3 remain readable; version-4 files require v0.33.0 or later. Keep an independent backup before testing an upgrade if downgrade access matters.

## Interrupted transfers

If a backup stops before publication, check for the destination file before retrying. Offline never replaces an existing backup. On Windows, ending the process during a write closes the handle and discards the temporary data. An interruption after the flush, while creating the final link, or an OS power loss may still leave an encrypted temporary file. Offline never sweeps the destination folder for files matching a pattern.

If a restore stops, keep the backup, make room on the app drive and retry Restore from the beginning. The profile name may already be listed if the app stopped between saving the catalog and committing the vault. Retry the same file without deleting or recreating the profile. The existing ID is reused if the vault is empty. If the preview already exists, open it to check what was saved. Staging cleanup can itself fail on a full device. The next streamed restore tries again under the exclusive lock.

- The Windows Rust suite exits a child process after 24 MiB of synthetic writes. The parent checks the previous backup, verifies no extra file survived and retries the same name.
- The [hosted check](../scripts/verify-full-volume.ps1) creates a fixed 64 MiB NTFS virtual disk on a disposable GitHub Windows runner. It verifies the mounted volume before a bounded write, requires a storage-full error, checks cleanup and retries a small backup. Never fill a workstation drive to reproduce this.
- The frontend suite injects quota errors after three staged pages, during cleanup and during the final save. The Windows suite separately limits the isolated WebView2 origin. A quota override cannot simulate hardware loss or all filesystem failures.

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

Vault writes request strict IndexedDB durability and progress follows transaction completion. The suite models an application exit and storage limits. Physical power loss, hardware write caches, physical exhaustion of the WebView2 drive and independent loss of catalog writes remain outside these checks.

## Large archive checks

Use `-InProcess -LargeOnly` in place of `-InProcess -RecoveryOnly` above or run the full Windows suite. The [benchmark](../scripts/check-large-history.mjs) uses six disposable processes. Twenty-five 4 MiB JSON members contain 1,000 fictional posts each. A final member exceeds 4 MiB by one byte.

1. Save a preview, pause at 12,000 posts and exit.
2. Reopen the vault and resume to 14,000, 16,000, 17,000 and 24,000 posts in separate sessions. Write a version 6 file above 128 MiB.
3. Start restoring in a fresh WebView2 profile. Exit the disposable test process after eight staged pages, with zero visible snapshots or heads.
4. Reopen with a one-byte origin quota. Require a storage failure without installing the profile. Remove the quota, retry and exit while the strict transaction is still active after the snapshot and checkpoint requests succeed and the catalog is staged.
5. Reopen that profile, verify no saved snapshot or head, restore the same file and verify one snapshot, one head and exactly 120 pages. Remove the isolated localStorage profile list and selection to model loss of those writes.
6. Launch a new process. Verify automatic recovery of exactly one profile and its saved checkpoint before resuming. Reconnect the ZIP and finish at 25,000 posts. Reopen the completed import. Check every source ordinal and post body, distinct IDs, one skipped member and unchanged input hashes.

The harness samples WebView2 JavaScript heap and backing storage approximately every 125 ms when the renderer responds. PowerShell samples the native host working set every 250 ms. These independent samples can miss short peaks, especially during synchronous encoding. Garbage collection can move allocations into a later phase. Report each metric separately. No timing or memory threshold determines pass or fail.

### Restore storage measurements

For the same fictional 145.2 MiB backup, the sampled WebView2 IndexedDB directory peaked at 211.7 MiB with 0.50.0 and 111.7 MiB with 0.51.0. Both runs retried after terminating the host during publication. The earlier run started the retry with 99.2 MiB of abandoned data. The new run had already reclaimed it on startup, leaving 2.9 MiB. The conservative free-space recommendation remains 290.4 MiB.

In the 0.51.0 near-limit run, a 334.0 MiB file restored 59,000 posts in 20.4 seconds. The sampled database peaked at 250.9 MiB. After the harness removed the catalog and selection, the next application process recovered one profile and 295 history pages. The import finished with 60,000 distinct posts and one skipped member.

The harness sums logical file lengths in the isolated IndexedDB directory about every 125 ms, including logs and blobs. Samples can miss short peaks. They exclude the source file, other WebView2 data, filesystem allocation overhead and other applications. One test machine cannot establish a safe minimum. These tests simulate interrupted writes and catalog loss. The constrained rehearsal below uses an isolated database drive. A real power cut and system-wide memory pressure still require a disposable VM.

### Local Windows sample for 0.48.0

The version 6 backup held 24,000 posts in 120 pages. Its encoded size was 145.2 MiB. After interrupting the first restore, the new process found eight scratch pages and no visible profile. Retrying recovered the expected 120 pages with no scratch rows left. Reconnecting the ZIP yielded 25,000 distinct posts across 126 batches, including one skip diagnostic.

| Operation | Elapsed seconds | Sampled JS heap high in MiB | Sampled backing storage high in MiB |
| --- | ---: | ---: | ---: |
| Save 24,000-post backup | 8.42 | 85 | 52 |
| Restore after interruption | 11.24 | 69 | 99 |
| Resume to 25,000 | 4.05 | 69 | 106 |
| Reopen completed history | 1.05 | 55 | 109 |

The sampled native host working set peaked at 52 MiB in the resume and export process and 47 MiB in the retry and completion process. These figures cover separate processes and a larger fixture than the previous run. They do not measure total memory or guarantee a particular reduction on another device.

### Constrained memory checks

Use the Windows example above with `-InProcess -NearLimit -LimitedHeap`. Only the disposable host receives the 128 MiB old-generation setting. Each phase checks the reported JavaScript heap limit is at most 224 MiB. External backing stores, browser processes, native allocations and operating system caches are separate. The standard workload is available with `-LimitedHeap` alone.

A local Windows run saved 89,000 posts in 445 batches. The 495.9 MiB file took 25.8 seconds to export. After interruptions during staging and publication, retry restored the checkpoint in 40.7 seconds. The sampled restore peaks were 49.9 MiB of JavaScript heap, 59.6 MiB of backing storage and 372.6 MiB of logical IndexedDB files. The app suggested 991.7 MiB free. A fresh process recovered the lost catalog entry and finished at 90,000 distinct posts in 451 batches including the oversized member diagnostic. The ZIP and backup hashes were unchanged.

Some WebView2 runtimes ignore the heap flag. The constrained run fails if the observed limit exceeds the ceiling. Run the independent disk check with normal renderer settings.

The hosted Windows pressure check creates a fixed 1,536 MiB NTFS virtual disk and places its disposable WebView2 profile and synthetic files there. After eight pages commit, a temporary file reserves all but about 16 MiB of the remaining space. Require a storage error before publication, release the reservation, reopen the same profile and repeat the recovery checks. This exercise never targets a workstation or the runner system drive.

### Near-limit rehearsal

Run `./scripts/verify-native-history.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -InProcess -NearLimit` after building the test host. This optional local run replaces the standard workload with 90,000 fictional posts, plus the oversized member. Use the example path for your Cargo target directory. Allow several GiB of free temporary space for the ZIP, backup and disposable profiles.

The earlier 0.48.0 local debug run saved 59,000 posts in a 334.0 MiB file in 13.1 seconds. The interrupted restore left eight scratch pages and no installed profile. Retry recovered 295 pages in 23.4 seconds. Reconnecting the ZIP took another 9.0 seconds to finish. All 60,000 IDs and document positions were distinct. The preview and final page ciphertext occupied 254.5 MiB plus the small manifest. The count and contents were unchanged on reopening.

| Operation | Sampled JS heap high in MiB | Sampled backing storage high in MiB |
| --- | ---: | ---: |
| Export | 84 | 50 |
| Restore | 74 | 83 |

The sampled native process working set peaked at 51 MiB during resume and export, and 47 MiB during restore and completion. The run used normal Windows host memory. A constrained-memory environment and actual power loss remain untested.

### Earlier 0.47.0 local Windows sample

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
