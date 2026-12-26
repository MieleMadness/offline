# Encrypted history import coordinator · v0.48.0

## Using Saved history

1. Import a ZIP and save an encrypted copy. Unlock that profile and open **Saved history**.
2. Choose **Start history import** for a continuous scan or **Import one batch** for a single step. Offline uses the connected ZIP if available. Otherwise select the original export. Offline verifies the ZIP contents even if the filename changed.
3. **Pause import** finishes the current batch. **Cancel import**, locking or leaving Saved history interrupt pending work and keep committed batches. A write that finishes just before cancellation is visible when the view reopens.
4. Open the same profile and choose **Resume import**. Select the original ZIP if prompted. Offline authenticates the checkpoint before reading further. If another window changed the workspace, lock and reopen the profile.
5. Use the batch number and record buttons to browse saved results in source order. Each page of the view shows up to 25 records. Choose **View saved timeline** or **View saved conversations** for chronological browsing. Choose **Search saved library** to search across the committed batches. The separate Your data view still uses the preview.

Each encrypted batch contains up to 500 recognized records or 1 MiB of encoded records. A batch can contain only a diagnostic. Skipped files include oversized text and malformed JSON. Unsupported files include unsupported HTML encodings and files with no recognized records. These are file counts. The number of lost records in a file that could not be read is unknown. Scan completion means every candidate file was visited. Unsupported layouts, clipped fields and absent source material remain possible.

The import stops before the encrypted preview, history metadata and pages exceed 256 MiB combined or 4,096 batches. If you reach this limit, preserve the saved work with **Backup**. Freeing disk space helps with a storage quota error but does not increase these recovery limits. Older preview-only profiles without a ZIP fingerprint need a fresh verified import. Back up the profile before replacing its preview. Existing legacy batches remain readable.

## Recovering an interrupted import

1. Unlock the original profile. In **Saved history**, check how many records were saved. If the first batch never committed, choose **Start history import**. Otherwise choose **Resume import** and select the same ZIP. A completed import needs no retry.
2. If storage is full, free space on the device and retry. Keep the ZIP, saved profile and backup. The last committed batch remains the starting point even when the app closed before the count appeared.
3. If Offline cannot verify the saved batches, lock and reopen the profile. If the error persists, preserve the current profile. Use **Restore encrypted backup** in an empty library with the original PIN or passphrase. A partial backup needs the original ZIP to continue. Without a usable backup, you can import the original ZIP into a separate profile.

At the first step of each import session the app checks the encrypted snapshot, manifest, page positions, receipts and totals using the same bounded checks as [complete history backup](HISTORY_BACKUPS.md). It reads at most four encrypted history pages at once, checks the checkpoint between groups and verifies both page counts at the beginning and end. Time still increases with the saved history size. Each subsequent batch checks that the previous revision still matches. A competing write stops the session. No temporary backup file is created by this check.

## Reviewing possible duplicates

Open **Saved history → Review possible duplicates** after saving at least one batch from a verified import. The button is available when importing is paused or finished. You can review without reconnecting the ZIP. Choose a match to see the shared text and each source. **View source** opens the individual saved occurrence. **Back to comparison** returns to its button.

**Keep separate** dismisses a group for the current review. **Undo** restores the most recent dismissal. Leaving the review clears all dismissals. Nothing is merged or deleted. A partial import can gain more matches after resuming. See [comparison rules and memory limits](DUPLICATE_REVIEW.md).

## Browsing saved posts

In an unlocked profile choose **My timeline → Saved posts**. **Preview** returns to the original sample. **Partial import** means more source material remains to be scanned. You can browse the committed batches before resuming. Text works without reconnecting the ZIP. Use **Connect photos** to see supported local images.

- Choose **Newest first** or **Oldest first**. Dates and years use this computer’s local time. Equal timestamps keep the original batch and record order. Missing or invalid dates appear last in either direction. Choose **Undated** to see only those posts.
- Search with **Ctrl K**. Search checks saved text and authors across all batches, including text beyond a displayed excerpt. Combine it with the year and media filters. **Posts with media** includes references even when a photo cannot be displayed. **Show full post** reveals the saved text. The importer may have clipped the original field.
- Use **Next**, **Previous** or a page number. **View source** opens the matching record in Saved history. **Back to saved post** restores the result and keyboard focus. Copies in separate source files remain separate.
- Changing the search rescans encrypted batches. The view reads one authenticated batch at a time against a fixed checkpoint. It keeps dates, positions and media flags in memory, then reads only batches needed for the visible 25 posts. A changed checkpoint requires a refresh. Locking or leaving the view cancels reads. No timeline index or search terms are written to disk.

## Browsing saved conversations

Open **Messages → Saved messages** in an unlocked profile. **Preview** switches back to the original sample. **Partial import** means you can read the batches already committed and resume the rest later.

- Conversations appear in order of most recent activity. Each entry shows its folder and message count. Use the arrows above the list to browse more than 25 conversations. Offline combines files only within the same export folder in this profile. Identical titles can belong to different chats. Older messages without reliable folder information remain in **Saved history**.
- Messages start with the oldest. Switch to **Newest first**, choose a year or **Undated**, or turn on **Attachments**. Missing dates appear last in either direction. Equal timestamps keep their source order. Dates use local time. Use the page number to jump through long conversations in groups of 25.
- Press **Ctrl K** to search all saved chats in this profile. A sender or text match narrows the chat to matching messages. If only the chat name, folder or participant matches, the whole chat is available. Choose **Show in conversation** to clear the search and filters and focus that message in its surrounding conversation.
- **View source** opens the matching saved record. **Back to saved message** returns to it with focus, sort and filters restored. **Connect photos** verifies the original ZIP for supported images. Text works without the ZIP.
- Search rereads encrypted batches one at a time. The in-memory directory stores conversation labels and message positions, dates and attachment flags. Only the selected page loads message bodies for display. Locking or leaving cancels reads. No persistent message index is created. The export can omit encrypted chats or repeat messages across files.

## Searching the saved library

In an unlocked profile choose **Search library → Saved library**. Press **Ctrl K** and enter a name, phrase or source file name. **Preview** retains the original sample and optional local AI tools. Saved library uses local keyword matching without a model. It works without reconnecting the ZIP.

- **Everything** searches saved post text and authors, message text and senders, conversation titles and participants, account titles, categories and details, and post and account source paths. Message folder names and internal account category IDs are excluded. Each phrase must occur in a single field. A conversation name or participant match shows one summary per folder when no individual message in that thread matches the selected year. Separate folders with identical titles stay separate.
- Choose **Posts**, **Messages** or **Your data**, pick a local year or **Undated**, and switch the date order. Equal timestamps keep batch and row order. Undated results come last. Use a page number or **Previous** and **Next** to browse all matches in groups of 25.
- Account titles, excerpts, dates and source paths are hidden by default. **Reveal details** opens one verified record. **Hide details**, another reveal, changing the query, filter, order or page, leaving the view or locking clears the disclosure. Matching counts and year filters can still indicate that a record exists.
- **View source** opens the record in Saved history, where account content requires a separate reveal. **Back to search results** restores the query, filters, page and keyboard focus with account details hidden.
- The reader checks the source and encrypted checkpoint throughout a scan. It retains compact match positions and date and grouping information in memory. A new query rereads batches. The search creates no persistent index. Results cover committed fields, including during a partial import. Omitted, clipped and unsupported portions of an export cannot be searched.

## Coordinator and storage

```ts
const session = await HistoryImportSession.open(owner, snapshot, key, controller.signal);
const progress = await session.step(originalZipPath);
```

The Saved history controls own a foreground loop and a workspace operation. Each run uses a new reader and closes it on exit. Profile changes and backups are disabled during import. Lock and navigation remain available. Each step receives the original filesystem path; the default transport binds its first path and rejects retargeting. Paths and native tokens are not persisted in receipts or cursors.

The default transport reserves an ephemeral context-bound native source, verifies it once and reuses its locked handle/directory order across windows. Abort signals send native cancellation even during verification; late reservations are released without opening a file. Errors and EOF release the source. A failed encrypted EOF commit can reopen and verify again for retry. Once committed, a completed session closes its transport. Callers must abort abandoned sessions, including after validation/storage failures, before leaving their workspace.

Cancellation is cooperative: checks surround 1 MiB hash reads, native I/O, directory entries, 16 KiB decompressed chunks and record visits. An OS call or one bounded 4 MiB JSON/HTML parse must finish before its next check. Four reservations may exist at once; cancelled busy jobs retain capacity until the worker exits. Context-bound tokens protect routing, not saved-data access: the workspace encryption key is still required.

## Authentication and retry safety

Opening authenticates a private copy of the saved snapshot, validates its archive schema and verified source fingerprint, and binds the store to that saved revision/generation. Mutating the caller's snapshot cannot retarget a session. A profile ID alone is insufficient; the owner-bound workspace key is required. No encryption key is sent to the native reader.

Each step reads an authenticated checkpoint and uses exactly its cursor. Existing generic history or another reader revision is refused without conversion/deletion. Responses must match owner, generation, source, parser, logical document position, candidate count and valid forward continuation. Canonical post/message/data shapes, timestamps, member paths, count and UTF-8 size bounds are checked before storage.

The native paired-export test compares three in-memory ZIPs for the same fictional account. Each contains 501 posts, four messages across two documents and two account records. The test reopens the ZIP at each cursor and compares the full history to the preview and across HTML, JSON and mixed inputs. It checks Unicode, line breaks, missing dates, repeated content and exact member and ordinal attribution. Equal content keeps distinct identities, including across formats.

Native protocol v2 supplies raw record ordinals and logical document indexes. The coordinator checks ordered source positions and recomputes every top-level record ID from parser revision, source digest, ZIP entry, member path and ordinal. A shared fictional Unicode fixture is checked independently by Rust and TypeScript. This protects source-position identity and retries; it does not implement semantic duplicate reconciliation across different exports.

Records, their diagnostic receipt and next cursor commit in one IndexedDB transaction with the expected checkpoint. Overlapping calls on one session are refused; competing sessions cannot both commit the same checkpoint. Failed writes preserve the previous cursor/page set, so retry starts at the same source position. A completed candidate walk does not request more native data.

## Persistent receipts and recovery

Newly imported JSON posts may also contain an optional validated `engagement` object, and structured engagement data records may contain an optional `interaction` tag. The v2 member order, identity inputs, cursor positions and source ordinals remain unchanged. Existing encrypted pages need no migration. An older page without these fields supplies no post counts. The dashboard reports coverage by metric and never adds the preview to saved history. See [engagement scope](IMPORT_FORMATS.md#post-engagement-and-account-activity).

Reader pages encrypt `{version: 2, records, receipt}`. Receipts include parser revision, exact input cursor, candidate/document position, ZIP member metadata and any diagnostic. The manifest authenticates the reader revision. Generic append cannot bypass an established reader checkpoint. Legacy array pages remain readable.

Social-record counts exclude receipts. Record arrays remain capped at 500 records and 1 MiB UTF-8 JSON. Receipts have a separate 16 KiB limit and stored page envelopes are bounded to 1 MiB + 32 KiB. `HistoryStore.receipt(page)` reads one authenticated receipt with the same workspace checks as page reads. Diagnostic codes remain encrypted at rest and survive resume/recovery; they must be presented in future import coverage reporting.

Smaller receipt-bearing backups use version 4. Larger ones use [streamed version 6](HISTORY_BACKUPS.md#streamed-recovery). Existing versions 1–5 remain readable. The combined limit is 256 MiB and 4,096 pages. The encrypted preview remains subject to its own 90 MiB ceiling.

Vault schema 3 is a writer-compatibility gate. It preserves existing ciphertext and the old encryption namespace, but older executables cannot reopen the upgraded live vault. This prevents older PIN-change/import code from dropping authenticated reader metadata. Keep an independent backup before testing if downgrade access matters. The family catalog remains a separate localStorage store with existing staged/compensated updates, not a cross-store atomic transaction.

## Not enabled or verified yet

- Paired-export comparisons and read-only duplicate review are implemented. Persistent reconciliation and large-library performance testing remain open.
- Native cooperative cancellation and verified-source reuse are implemented. Each window still reparses its bounded source document; large-archive performance/memory acceptance remains pending.
- [Windows recovery checks](HISTORY_BACKUPS.md#windows-recovery-checks) cover application interruption and a new vault. Abrupt OS power loss, full physical media, native dialog automation and independent security review remain open.
- Cursor exhaustion means the candidate walk ended, not universal decoding of every source field. Existing text-file, clipping/layout limits and explicit skipped-file diagnostics still apply.

See [current verification](VERIFICATION_0.34.0.md), [coordinator foundation verification](VERIFICATION_0.33.0.md), [native protocol](NATIVE_HISTORY_READER.md), [recovery formats](HISTORY_BACKUPS.md) and [roadmap](ROADMAP.md).
