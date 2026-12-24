# Offline — Product Roadmap

## Current plan · December 17, 2026

Work from the [verified 0.57.0 build](https://github.com/MieleMadness/offline/actions/runs/49968000802). The numbered priorities below supersede older phase ordering. Earlier version sections record progress at the time.

| Priority | Goal | Next acceptance checks |
| --- | --- | --- |
| 05 | [Import compatibility](IMPORT_FORMATS.md) · [#6](https://github.com/MieleMadness/offline/issues/6), [#10](https://github.com/MieleMadness/offline/issues/10) | Compare HTML and JSON layouts, Unicode, dates and split threads in preview and saved history. Explain skipped records and preserve original sources. Keep separate ZIP reconciliation in 10. |
| 06 | [Photos and videos](https://github.com/MieleMadness/offline/issues/5) | Check real device export variants, slow drives and missing-codec behavior. |
| 07 | Memories | Rediscover dated posts with On This Day, a memory calendar, life timeline and yearly highlights. Link back to originals and skip uncertain dates. |
| 08 | Favorites and collections | Save posts, photos and conversations privately. Verify isolation, reopen, backup, restore, removal and named collections without altering the ZIP. |
| 09 | Advanced search | Combine dates, people, places, media and text. Save searches privately. |
| 10 | Multiple archives | Add later exports with source tracking, reversible duplicate decisions and an archive health center for missing media, storage and gaps. |
| 11 | People | Extend encrypted face indexing to the library with corrections and links to source photos. |
| 12 | Messenger and selective export | Improve large threads and attachments. Let owners preview and export selected conversations and memories. |
| 13 | Understand Your Data | Explain exported advertising, tracking, searches, devices and account activity with field-level sources. |
| 14 | [Family profiles](https://github.com/MieleMadness/offline/issues/9) | Verify profile isolation, authentication and recovery. Enforce privacy throughout earlier work. |
| 15 | [Family Memories](https://github.com/MieleMadness/offline/issues/11) | Require explicit selection and revocation after isolation tests pass. Keep messages private. |
| 16 | Local AI discovery | Verify offline natural-language retrieval and restart on approved local models. Explore relationship history using supported records only. |
| 17 | [Accessibility and polish](https://github.com/MieleMadness/offline/issues/7) | Audit keyboard navigation, focus, contrast, window sizes and contextual help across the app. |

Use fictional fixtures throughout. Recheck [ZIP safety and scale](https://github.com/MieleMadness/offline/issues/3) and [index coverage](https://github.com/MieleMadness/offline/issues/2) as formats expand.

### 05 · Import compatibility · v0.53.0 and v0.54.0 (unreleased)

- [x] Compare [additional layouts](IMPORT_FORMATS.md#additional-layouts) in preview and saved history. Cover Unicode, split conversations, explicit offsets, ambiguous dates and resume across a 500-record page boundary.
- [x] In v0.54.0, add section and list card fallbacks, day-first English and machine dates, and warnings for unreadable post and message files. Prevent account preview limits from hiding alternate layouts.
- [ ] Add more language-specific fixtures and field-level coverage reports. Separate ZIP reconciliation stays in 10.

### 06 · Photos and videos · v0.54.0 through v0.79.0 (unreleased)

- [x] Filter exactly by an exported folder across paged results. Check both the cached directory and the fallback scan. Offer manual slideshow playback at 3, 5, 10 or 20 seconds.
- [x] Reuse bounded ZIP metadata for indexed photo reads. Verify the [10,012-photo directory and decode comparison](ACCEPTANCE.md#indexed-photo-reads), exact folder paging and source revocation.
- [x] Recognize [named JSON and HTML albums](IMPORT_FORMATS.md#local-video-and-albums) separately from folders. Search titles and filenames, preserve mixed media, show missing counts and return to the last session page.
- [x] Add [on-demand video playback](ACCEPTANCE.md#local-video-playback) in the connected gallery, albums and newly imported post and message references. Check generated MP4 and WebM in Windows, including seek, closing and source revocation. Limit whole-file reads to 64 MiB.
- [x] [Measure gallery memory](ACCEPTANCE.md#thumbnail-memory) on 72 distinct JPEGs. Use smaller thumbnails, limit concurrent reads, cancel queued work outside the preload margin and clear pixels on unmount. Cap JPEG, PNG, GIF and WebP previews at 25 megapixels before browser decode.
- [x] Check the mixed album interface, full-size viewer, video dialog and cleanup in the isolated Windows suite. Test H.264 with MOV and M4V file type markers locally.
- [x] [Stream large local videos](ACCEPTANCE.md#large-video-streaming) above 64 MiB through 4 GiB from stored and DEFLATE entries. Verify forward and backward seeking, bounded range responses and access revocation. Cover mixed albums, posts and messages.
- [x] Recognize numbered and nested album exports, HTML heading fallbacks, 3GP/3GPP video links and additional camera brands. Exercise player recovery after an undecodable clip.
- [x] Add [HEIC/HEIF still previews](IMPORT_FORMATS.md#iphone-photo-previews) with Windows codecs, input and pixel limits, in-memory JPEG output and recovery from a damaged image. Verify synthetic 12 MP portraits and gallery thumbnails.
- [x] Cache recently viewed HEIC thumbnails per connection, accept up to 16 MiB and 50 MP for HEIC/HEIF and offer playback for [possible Live Photos](IMPORT_FORMATS.md#possible-live-photos) with a matching MOV.
- [x] Match renamed HEIC or JPEG stills to MOV clips by Apple UUID, suppress duplicate video identifiers and retain separate labels for filename suggestions.
- [x] Prioritize visible cards and use embedded JPEGs for compatible HEIC thumbnails. Compare first reads with fresh verified connections and keep the full viewer independent.
- [x] Run [20,016-photo gallery checks](ACCEPTANCE.md#large-gallery-and-display-checks) with distant paging, exact folder search, indexed reads and connection revocation. Reuse directories through 32,768 entries under the 4 MiB directory limit.
- [x] Honor eight HEIC EXIF orientations when the container has no primary rotation or reflection. Label recognized HDR sources as SDR previews. Check synthetic Main 10 PQ, HLG and gain-map images in Windows.
- [x] Exercise [50,000 and 100,000 mixed-resolution photos](ACCEPTANCE.md#mixed-resolution-gallery) on Windows. Measure private bytes, distant pages, repeated scrolling and gallery teardown. Bound the additional ZIP reader to the active gallery.
- [x] Compare [WebView2 callback intervals and thumbnail readiness](ACCEPTANCE.md#gallery-frame-measurements) on the default GPU and software paths at 50,000 and 100,000 photos. Preload relative to the scrolling gallery panel.
- [x] [Share the gallery directory with the thumbnail reader](ACCEPTANCE.md#gallery-startup-and-long-paths). Compare startup at 100,000 photos with short and deeply nested paths and check fallback above the 40 MiB directory limit.
- [x] [Read thumbnails above the ZIP reader budget](ACCEPTANCE.md#thumbnails-above-the-reader-limit) for stored and DEFLATE photos. Verify deep repeated folders, page-only range lookup when names overflow, corrupt entries and source cleanup.
- [x] [Speed up unique-folder paging and searches](ACCEPTANCE.md#unique-photo-folders) by sharing parent paths and reusing the most recent results. Verify exact paths, folder changes, narrowing and clearing filters.
- [x] [Speed up unrelated deep paths](ACCEPTANCE.md#unrelated-photo-folders) using verified ZIP name positions when shared paths exceed 32 MiB. Check translated names and thumbnail identity.
- [x] [Speed up full-size gallery images and Live Photo access](ACCEPTANCE.md#full-size-images-and-live-photos) above the ZIP reader limits. Verify MOV name and identifier matching, ambiguity handling and clip integrity.
- [x] [Extend Live Photo matching](ACCEPTANCE.md#large-live-photo-collections) to 16,384 MOVs. Skip unrelated track tables, preserve read limits and test competing identifiers beyond position 2,048.
- [x] [Reduce verification and first-page indexing time](ACCEPTANCE.md#archive-opening-and-first-page). Verify full-source fingerprints, import directory reuse, buffered ZIP reads and mixed galleries with 100,000 photos.
- [x] [Reduce WebView2 memory after gallery closure](ACCEPTANCE.md#gallery-memory-after-close). Compare private memory in the GPU and renderer processes, check canvas cleanup and verify keyboard navigation through full-size photos.
- [x] [Prevent late thumbnails during extended fast scrolling](ACCEPTANCE.md#extended-fast-scrolling) in the 100,000-entry fixture. Verify 30 passes with varied images, then test 150% scaling and slower thumbnail delivery separately.
- [x] [Measure optimized startup and speed up reopening oversized galleries](ACCEPTANCE.md#reopening-oversized-galleries). Verify a 2.48 GB synthetic ZIP, current-page reads, unchanged source fingerprints and Live Photo matching after reopening.
- [ ] Run the [extended scrolling checks](ACCEPTANCE.md#mini-pc-follow-up) on a mini PC with integrated graphics. Record the actual renderer, display scale, late tiles and GPU process memory after closing.
- [x] [Speed up first indexing at the ZIP entry limit](ACCEPTANCE.md#first-indexing-at-the-zip-entry-limit). Check 250,000 unrelated folders, paths over 80 levels deep and a mixed archive with 2,049 MOVs. Keep ordinary offset rows within 8 MiB and verify fallback above budget.
- [x] [Reuse verified offsets for shared parent folders and legacy ZIPs](ACCEPTANCE.md#verifying-and-reopening-shared-and-legacy-folders) within the same 8 MiB cap. Check CP437 names over 32 MiB decoded, shared-parent Live Photos, first-page identity, folder and search results, and stale session rejection.
- [x] [Isolate verification delays and diagnose inconsistent reads](ACCEPTANCE.md#verification-diagnostics). Time the Windows read-only open, full SHA-256 pass and directory parsing separately. Reject incomplete and oversized reads. Check positional reads against independent whole-file fingerprints even after driver failure.
- [x] [Speed up fresh searches](ACCEPTANCE.md#fresh-searches-and-first-gallery-visits) with repeated folder text and legacy filenames. Compare result positions and timings against the whole-path filter. Check fresh, repeated and narrowed queries on separate connections.
- [x] Reuse the parsed ZIP during eligible Windows imports. Check cancellation, exact photo and MOV references, the 8 MiB limit and a moving file cursor during verification. The 200,000-photo first page after import took 15 ms in the [desktop comparison](ACCEPTANCE.md#desktop-measurements).
- [x] [Combine inventory and preview discovery](ACCEPTANCE.md#import-pass-comparison) while preserving full-directory validation, cancellation and history order. The paired 100,000-photo test cut median scan time from 673 to 218 ms.
- [x] [Time the complete Windows import](ACCEPTANCE.md#windows-import-results). Separate file open, verification, ZIP parsing, inventory, preview and gallery work. Reproduce the intermittent 11-second wait outside Offline on both local volumes.
- [x] Run the opt-in [first-open benchmark](ACCEPTANCE.md#first-open-benchmark) on fresh synthetic ZIPs at alternating ages, with repeats and fingerprint checks. All five fresh 200,000-entry opens waited 11.0 seconds. One of three waited at 60 seconds. The reopen after hashing waited too. With `-FirstOpenWorkspace` on D:, all four opens waited, including both at 60 seconds.
- [x] Run the [content and extension variants](ENGINEERING_HANDOFF.md#content-and-extension-variants-measured-2026-12-24) of the first-open benchmark (`-FirstOpenVariants`). Eight samples (n=2 per variant, D:) showed the wait follows ZIP content, not the `.zip` extension. The 28 script tests pass.
- [x] Fix the excerpt bugs found by `src/language-search-parity.test.ts`. Excerpts in both views now map lowercased matches back to the original text (`İ`, tr/az `I\u0307`, lt dots). They never split surrogate pairs, ZWJ or skin-tone emoji, or flag pairs (`src/search-text.ts`). Unicode tests cover large synthetic texts and pass in any host locale.
- [x] Stop lowercasing a saved-history hit a second time for its excerpt. Make benchmark cleanup errors keep the primary error and redact temporary and profile paths ([handoff](ENGINEERING_HANDOFF.md#search-and-benchmark-diagnostics-polish-2026-12-24)).
- [ ] Name the slow frontend tests from per-test durations, and shorten PBKDF2 test setup without changing the production iteration count.
- [ ] Decide the three remaining differences pinned by `src/search-field-parity.test.ts`. These are recommendations only and none is implemented:
  - Saved history also searches message source paths and data category IDs. Recommendation: stop, because `inbox` or `messages` matches every thread.
  - Only the preview matches a query spanning two joined fields. Recommendation: match each field separately, as saved history does, and leave cross-field search to multi-word search.
  - Only the preview truncates queries to 200 characters, while the input allows 250. Recommendation: remove the truncation.
- [ ] Search excerpts still lowercase the text twice: once to match the record and once to map the excerpt. A very long run without ASCII that contains `İ` is mapped one code point at a time.
- [ ] Investigate the Windows wait on a second machine and slower external storage with the [read-only control](ACCEPTANCE.md#independent-read-only-opens). The responsible Windows component is still unknown. On 2026-12-24, the content/extension variants (n=2 each, D:) showed that the roughly 11 s wait follows ZIP content, not the `.zip` extension. Same-length filler opens in about 4 ms. This points to content scanning, which is not yet confirmed. Keep the read lock and full verification.
- [ ] Reduce first-page variation after reconnect and deep-folder inventory cost. Repeat cold first-page and search tests separately from fresh import timing.
- [ ] Exercise conflicting Unicode extra fields at scale and mixed legacy encodings beyond the translated-name budget. The original v0.75.0 mismatch lacked enough evidence for a definitive diagnosis.
- [ ] Measure first displayed frames on real iPhone clips and identifier coverage with large compressed track tables. Check cold searches on slower drives with more than 32 MiB of translated names.
- [ ] Measure physical presentation and input latency in the full app with varied photo content, multiple refresh rates and integrated graphics. Profile occasional long frame intervals and cold reads across extended sessions.
- [ ] Test real device exports, HDR display fidelity, missing codecs, unusually large video metadata and slower drives. Measure initial reads for images without an embedded JPEG.
- [ ] Measure longer recordings and repeated far-apart seeks on slower drives. Test additional album layouts, camera-specific MOV and M4V files, unavailable codecs and longer scroll sessions.

### 07 · Memories · v0.54.0 (unreleased)

- [x] Offer On This Day and a calendar on the preview and saved dashboards. Link to dated posts from up to six prior years and the first post of each month in a selected activity year.
- [ ] Add richer yearly recaps and milestones based on dated records. Keep inferred life events out of the timeline.

### 08 · Favorites and collections · v0.54.0 (unreleased)

- [x] Bookmark posts, chats and photos in an unlocked encrypted profile. Assign a named collection, open an item, remove it and back up the encrypted list. Verify lock, switching, reopening, source binding and removal with synthetic profiles.
- [ ] Add multi-collection membership, bulk organization and an explicit migration path for favorites when combining multiple archives.

## On hold · December 16, 2026

- Validate additional creator engagement fields against consented, anonymized exports. Continue to show only metrics present in the archive.
- Test whole-machine memory pressure and sudden Windows power loss during catalog and vault writes in a disposable VM.
- Decide on an application license and prepare for public distribution. The [release requirements](RELEASE.md) still apply.

## 04 · Resumable history imports · v0.52.2 (unreleased)

Built on [verified 0.51.0](https://github.com/MieleMadness/offline/actions/runs/49216419141) from [restore storage](https://github.com/MieleMadness/offline/pull/61). See [using Saved history](HISTORY_IMPORT_COORDINATOR.md#using-saved-history).

- [x] Connect the protected workspace to single-batch and continuous imports. Pause after the current batch or cancel pending work. Reverify the original and reopen at the authenticated checkpoint. Count records and document-level skips and unsupported files.
- [x] Exercise a Windows restart after 500 records, resume to 10,251 fictional posts and verify every source ordinal. Keep separate warnings for malformed JSON and unsupported HTML. Check cancellation, navigation, lock, incorrect ZIPs and encrypted recovery budgets.
- [x] [Browse all saved posts](HISTORY_IMPORT_COORDINATOR.md#browsing-saved-posts) in either date order. Search saved post text and authors, filter by year or media, jump to source records and return. Test a partial import, 411 pages after restart, undated posts and a lock during decryption.
- [x] [Browse saved conversations](HISTORY_IMPORT_COORDINATOR.md#browsing-saved-conversations) by date. Join split HTML and JSON files by folder, separate identically titled chats, search message bodies and people, filter by year or attachments, open matches in context and return from the source record with focus restored.
- [x] [Search saved batches](HISTORY_IMPORT_COORDINATOR.md#searching-the-saved-library) across posts, conversations and account records in the active profile. Page every match, preserve source navigation, collapse title-only hits by conversation folder and conceal individual account results by default.
- [x] Open populated profiles on a dashboard with separate preview and saved totals, monthly activity, direct conversation and timeline links, connected photos and session-only recent shortcuts.
- [x] Compare paired HTML, JSON and mixed exports for the same fictional account. Check Unicode, missing dates, repeated content across files and provenance before reconciling duplicates.
- [x] Show [explicit post engagement](IMPORT_FORMATS.md#post-engagement-and-account-activity) for preview and saved records with coverage and highest values. Separate profile activity from post metrics.
- [x] [Design duplicate review](DUPLICATE_REVIEW.md) with source-by-source comparison, intentional repeats and unchanged dashboard totals.
- [x] Implement [read-only duplicate review](DUPLICATE_REVIEW.md) for saved posts and messages. Keep every original occurrence, compare engagement and restore the exact source on return. Dismissals last only for the open review.
- [x] [Verify interrupted imports](HISTORY_IMPORT_COORDINATOR.md#recovering-an-interrupted-import) with strict vault writes and whole-checkpoint validation. Exit the isolated Windows host during batch two and resume at record 501.
- [x] [Test low storage and independent recovery](HISTORY_BACKUPS.md#windows-recovery-checks). Force WebView2 quota errors on import and restore, inject failed native writes and resume a partial backup in a fresh profile.
- [x] Add [interruption tests](HISTORY_BACKUPS.md#interrupted-transfers) for a terminated backup writer, a bounded NTFS destination, exhausted restore quota and termination during strict vault publication. Retry with the same profile ID.
- [x] Measure [large-archive import and recovery](HISTORY_BACKUPS.md#large-archive-checks) in WebView2. Check 4 MiB text members, repeated resumes, a version 5 backup above 48 MiB and restoration into a fresh profile. Verify all 18,000 unique posts.
- [x] Raise the single-file recovery budget to 88 MiB of combined ciphertext. Check the complete saved prefix in four-page windows.
- [x] Transfer encrypted files in chunks of up to 2 MiB across the native bridge. Measure native working set separately from renderer heap and backing storage.
- [x] Stream [authenticated parts](HISTORY_BACKUPS.md#streamed-recovery) inside one version 6 file. Raise the combined recovery budget to 256 MiB. Refuse missing, mixed, extra or reordered parts before publishing the profile.
- [x] Restore a backup over 128 MiB and resume to 25,000 fictional records. Check the native process and WebView2 separately.
- [x] Run the [near-limit rehearsal](HISTORY_BACKUPS.md#near-limit-rehearsal). Interrupt and retry a 334 MiB file, recover 59,000 posts and resume to 60,000 unique posts at 254.5 MiB combined.
- [x] Show [transfer progress and storage guidance](HISTORY_BACKUPS.md#progress-and-storage) for backups and restores. Cancel in-flight transfers, clean up and retry. Protect the final save from cancellation.
- [x] [Measure restore storage](HISTORY_BACKUPS.md#restore-storage-measurements) on Windows. Write each streamed page once, protect the reserved slot and reclaim interrupted restores on startup.
- [x] Store a recovery receipt with the strict vault commit. Check startup recovery after simulated family catalog loss without overwriting existing entries.
- [x] Raise streamed capacity to 384 MiB, reuse snapshot reads and reconstruct older receipt counters in four-page windows.
- [x] Add [constrained recovery checks](HISTORY_BACKUPS.md#constrained-memory-checks) for the renderer heap and a dedicated NTFS restore drive with a bounded space reservation.
- [x] Recover a 495.9 MiB backup and verify 90,000 unique posts after simulated catalog loss with a 224 MiB renderer heap ceiling.

### Windows verification for 0.44.0

The [hosted Windows job](https://github.com/MieleMadness/offline/actions/runs/49162383312/job/151234054734) verified the portable ZIP, installed 0.3.1, upgraded to 0.44.0, launched WebView2 on both versions, checked the default uninstall and validated the unpacked MSIX. The isolated WebView2 and frontend jobs also passed. These SHA-256 values identify that unsigned CI build only. No release was published.

| Artifact | SHA-256 |
| --- | --- |
| Windows executable | `8c921af5ed948da5fd8c92e5430bccaa913896cdcfb0c883c713889c5c28f0e7` |
| NSIS installer | `2FBB7ACC879F2C822411A6CBFF2E2BBB7C854382F10D633FF4D217CF1A7C7BDC` |
| MSIX rehearsal 1.44.0.0 | `2B20B743B61C7DBF945A6EFCDF35488E14A1F72B7A32ED6B139ABEC71780E808` |

## v0.38.0 · Resume bounded photo searches (unreleased)

Built on [0.37.0 Windows verification](https://github.com/MieleMadness/offline/actions/runs/49068209785). Item 03 now covers [encrypted image recovery](LOCAL_AI_SEARCH.md#resume-a-bundled-photo-search) with the approved bundled provider. Real-model validation, full-gallery coverage and distribution remain open.

## v0.37.0 · Resume encrypted text indexing (unreleased)

Work continues from the [verified 0.36.4 integration build](https://github.com/MieleMadness/offline/actions/runs/49019850454). See item 03 and the [saved progress and recovery guide](LOCAL_AI_SEARCH.md#build-a-semantic-text-index).

## v0.36.4 · Windows temporary folder identity

[0.36.3](https://github.com/MieleMadness/offline/actions/runs/49019087201) rejected the hosted runner's short path before the workspace checks began. Compare resolved paths and require a direct temporary child with the generated fixture name.

## v0.36.3 · Isolated WebView2 test host

The [0.36.2 retry](https://github.com/MieleMadness/offline/actions/runs/49017749481) started WebView2 but the local test connection was refused on the hosted runner. Use the WebView2 controller on a separate test build with a fresh fictional profile. Run the same workspace assertions as the local harness and test the packaged release independently.

## v0.36.2 · Windows verification retry

The [first combined run](https://github.com/MieleMadness/offline/actions/runs/49016294513) passed frontend, native, portable, install, upgrade, launch, uninstall and MSIX checks. Its final debug WebView2 connection timed out. Require both Windows jobs on the new revision before declaring a baseline.

## 02 · Integrate Windows packaging and cancellation (unreleased)

- [x] Adapt [#43](https://github.com/MieleMadness/offline/pull/43) to the verified ZIP branch. Add cancellable SHA-256, inventory and preview work. Protect newer profile catalogs and retain encrypted recovery.
- [x] Exercise cancellation and immediate retry on a fictional 64 MiB ZIP through WebView2. Verify keyboard access to message history, all seven library sections and backup restore at the minimum window size.
- [x] Bring forward the portable, NSIS and MSIX checks. Generate notices against the combined npm and Cargo dependency sets.
- [x] Verify the combined revision including installation, upgrade, launch and uninstall in [one Windows workflow](https://github.com/MieleMadness/offline/actions/runs/49019850454).
- [ ] Reconcile superseded reviews and retain build hashes before closure.
- [ ] Resolve [release exclusions and attribution](RELEASE.md) before any distribution.

## 03 · Recover partial indexes after restart

- [x] Compare [earlier checkpoints](https://github.com/MieleMadness/offline/commit/7d9f1f62e75fb093f1aeaae800fcd40034d40533) with the combined workspace. The earlier component lost unfinished text batches on revision changes. Image comparison currently has no durable image index.
- [x] Preserve a completed index while saving bounded, encrypted partial batches. Bind resume to owner, archive generation, ZIP digest, text content and model revision. Two ZIPs can have identical indexed text.
- [x] Exercise pause and cold restart across isolated Windows processes with synthetic embeddings. Check lock and profile switch during inference, stale writes, owner isolation, PIN rotation, backup limits and legacy recovery.
- [ ] Verify restart with an approved real local model.
- [x] Add separate bounded image recovery. Bind progress to the verified ZIP digest, ordered member identities, preprocessing and model revision. Reconnect the original on restart. Never persist a runtime handle or reuse the saved-history cursor. Store up to 24 Float32 vectors or skip markers. Keep the eight-photo Ollama adapter query-only.

Item 04 tracks full-history import, its restart checks and remaining browsing work. Signing and release qualification remain separate.

## P1 · Original ZIP identity (unreleased)

See [connection behavior, Windows verification and exclusions](VERIFIED_MEDIA.md).

- [x] Verify reconnect against the saved SHA-256 digest. Use one held read-only file for inline images, gallery pages, face scans and both image search providers.
- [x] Close rejected replacements and revoke pending reads on lock, profile changes and reload. Keep live tokens out of saved archives.
- [ ] Verify the combined installer with the Windows packaging work from [#43](https://github.com/MieleMadness/offline/pull/43). Complete real-model and large-archive performance checks separately.

## v0.36.1 — Read-only saved-history review

- [x] Add a protected workspace view that reads one encrypted batch, displays 25 records at a time and supports within-batch and direct batch navigation.
- [x] Show authenticated source receipts and document warnings, including zero-record batches; conceal account-data records until explicitly revealed and keep markup inert.
- [x] Bind reads to workspace/revision/key, abort on unmount/lock and reject late results. Preserve legacy receipt-free batches and PIN-rotation compatibility.
- [x] Pass 190 frontend tests, the locked native suite, Windows release/debug builds and 21 real native/UI checks; inspect desktop/narrow themes and keyboard focus. See [verification and exclusions](VERIFICATION_0.36.1.md).
- [x] Connect import controls and report progress in Saved history. See item 04 for saved search coverage and remaining acceptance checks.

## v0.35.0 — Workspace operation lifetime

- [x] Replace the preview UI's shared busy flag guard with cancellable workspace leases; check after async boundaries and pass signals into snapshot writes, credential rotation and backups.
- [x] Enable locking during pending actions, cancel a pending unlock, invalidate callbacks from before lock/replacement, and reload the committed revision after cancellation.
- [x] Cover lease ownership, effect replay, independent owners, atomic snapshot/history rollback and already-committed writes with fictional tests.
- [x] Pass 185 frontend tests, 77 reported native passes, Windows release/debug builds and 15 real native/UI checks; inspect desktop light and narrow dark cancellation controls. See [verification and exclusions](VERIFICATION_0.35.0.md).
- [x] Connect lifecycle cancellation to protected history import controls.

## v0.34.0 — Cancellable verified history sources

- [x] Verify a Windows source once, retain its read-only handle and validated directory order, and bind ephemeral tokens to workspace/generation/source.
- [x] Add cooperative native cancellation, bounded active/busy reservations, renderer cleanup races and default coordinator transport reuse. Preserve encrypted resume/retry semantics.
- [x] Pass 178 frontend tests, 77 reported native passes, nine real native WebView2 checks and the Windows release build. See [verification and exclusions](VERIFICATION_0.34.0.md).
- [x] Abort pending import work on lock or navigation. Show progress and coverage in Saved history.

## v0.33.0 — Encrypted import coordination foundation

- [x] Add explicit single-batch steps using authenticated workspace/checkpoint state, strict source-position/canonical validation and atomic record/receipt/cursor writes.
- [x] Reject stale/replayed responses, protect captured session ownership, retain diagnostics across resume/recovery, and cancel commits after lock/switch signals.
- [x] Add reader protocol v2, encrypted page receipts, version-4 recovery and a vault-schema version gate preserving old ciphertext.
- [x] Pass 170 frontend tests, 70 reported native passes, 23 isolated Edge checks and the Windows release build. See [verification](VERIFICATION_0.33.0.md).
- [ ] Wire UI lifecycle controls, page-backed browsing and larger recovery. Native source cancellation/reuse and synthetic actual IPC/import acceptance landed in v0.34.0; full-history release gates remain.

## v0.32.0 — Native history reader foundation

- [x] Register a read-only Windows record-batch command with whole-ZIP SHA verification, a retained source lock and within-document continuation for JSON/inert HTML.
- [x] Bound response count/bytes, identify records stably and report malformed/unsupported/oversized candidate files explicitly; share existing preview adapters.
- [x] Pass 12 new native reader regressions, the complete existing suites and local Windows release build. See [verification](VERIFICATION_0.32.0.md).
- [ ] Connect batches to authenticated workspace checkpoints and encrypted writes, deduplicate retries, preserve diagnostics, add cooperative source cancellation/session reuse and page-backed views. No full-history import control is enabled yet. See [protocol/gates](NATIVE_HISTORY_READER.md).

## v0.31.1 — Bounded complete-history recovery

- [x] Add a separately authenticated version-3 recovery container with the original encrypted snapshot, checkpoint and every history page; preserve old preview formats.
- [x] Verify all page bindings/counts and commit recovery atomically into an empty workspace; cover corruption, downgrade, competing writers, quota rollback, cancellation and credential rotation.
- [x] Pass 135 frontend tests, 15 isolated Edge checks, restore-component visual inspection and the local Windows release build. See [verification](VERIFICATION_0.31.1.md).
- [ ] Native dialog/end-to-end WebView2 recovery acceptance, larger streaming/multipart backup, resumable native import batches and page-backed browsing/search remain pending. The importer still uses bounded previews.

## v0.30.1 — Backup completeness prerequisite

- [x] Atomically capture a current saved preview and refuse exports that would omit additional history, including incomplete runs and orphaned pages.
- [x] Preserve owner isolation, old preview backup compatibility and cancellation before native write dispatch; cover concurrency and storage failures with fictional tests.
- [x] Verify 120 frontend tests, Windows native tests/release build and real Edge IndexedDB acceptance. See [verification details](VERIFICATION_0.30.1.md).
- [x] Follow with bounded encrypted history recovery in v0.31.1. Larger recovery and resumable native record batches still precede full-history release claims.

## v0.29.0 — HTML card text compatibility

- [x] Preserve sibling body blocks, inline words and paragraph/line breaks for recognized post, message and account-data cards without duplicating nested matches.
- [x] Keep extraction iterative, plain-text-only and bounded across the entire card body; add synthetic HTML/JSON agreement and adversarial input tests.
- [x] Pass local TypeScript/frontend checks, new Windows native parser regressions and the Windows release executable build. See [verification details and exclusions](VERIFICATION_0.29.0.md).
- [ ] Interactive Windows import/re-import acceptance. Full-history import, encrypted full-library face indexing and unsupported export layouts remain unfinished.

### Next Offline work

- Connect the implemented native-source/coordinator/storage services to UI lifecycle, coverage reporting and bounded page views, then verify interruption and native recovery before claiming full-history support.
- Integrate the encrypted face-index foundation with transactional storage and a resumable scanner before expanding face search beyond the current page.
- Keep shared AI compatibility work scoped to Offline's adapters and acceptance tests. Open Photo development is outside this repository's delivery scope.

## v0.28.0 — Shared face-asset verification

- [x] Adopt the shared pinned-size/SHA verifier for readiness and exact face-model bytes sent to inference; preserve source/input/privacy boundaries and strengthen corrupt-cache regressions.
- [ ] Adopt shared model identity/loading in Open Photo and complete common public-fixture inference/CPU fallback acceptance. Shared scoring and full-library encrypted indexing remain unfinished.

## v0.27.0 — Shared AI validation adoption

- [x] Consume portable Rust vector validation in native text/image embedding handling, retaining model identities and encrypted storage boundaries.
- [ ] Adopt the contract in Open Photo, connect reviewed model/tokenizer/preprocessing identities, and verify actual shared text/image inference and CPU fallback with public fixtures.

## Full-library face index — unintegrated foundation

- [x] Separate bounded AES-GCM page codec with owner/generation/source/model/page authentication and fictional integrity/input tests.
- [x] Separate wrapped index data keys, non-extractable reopening and credential rewrap primitives that preserve encrypted pages. Atomic storage/credential integration remains pending.
- [ ] Dedicated transactional storage/checkpoints, key rotation/cleanup, full backup/restore, resumable native scanner and page-backed search.

See [foundation and integration gates](FACE_INDEX_FOUNDATION.md). This module is not connected to the app; the v0.26.0 executable is unchanged and full-library indexing remains unavailable.

## v0.26.0 — Rename a saved person

- [x] Rename all examples for one saved person, including case-only corrections, while retaining evidence and other people's references.
- [x] Reject existing normalized names, invalid names, stale person keys and mixed-source lists; preserve draft/encrypted state on failed writes and recover focus after save/cancel.
- [x] Keep individual-example moves and the existing encrypted backup format, with no new source read, inference or migration.
- [ ] Full-library encrypted people indexing/search, source-photo navigation, safe larger-photo support, native interactive acceptance and accuracy calibration remain pending.

## v0.25.0 — Correct one example's name

- [x] Inline name correction and cancellation, preserving the example's vector, identifier and source/model metadata without another ZIP read or model call.
- [x] Move into an existing name using its spelling; preserve other examples' names and remove empty source-person rows.
- [x] Validate names and scoped identifiers, reject conflicting legacy duplicates, preserve encrypted data/drafts on failed writes and restore focus after save/cancel.
- [ ] Whole-person renaming, full-library encrypted people indexing/search, source-photo navigation, native interactive acceptance and accuracy calibration remain pending.

## v0.24.0 — Individual face-example review

- [x] Review source paths and remove one selected example while preserving other references; remove the person when the last example is removed.
- [x] Show only existing current-scan crops, retain older-model labels, and keep backups free of persisted thumbnail data.
- [x] Save through existing encrypted workspace transactions; verify stale/wrong-person rejection, failed-write preservation, backup/reopen, keyboard focus and profile-switch cleanup.
- [ ] Full-library people indexing, direct relabelling, source-photo navigation, native interactive acceptance and recognition calibration remain pending.

## v0.23.2 — Multiple examples per saved person

- [x] Add examples without replacing earlier references, deduplicate identical photo/crop/model, and reject contradictory labels for the same example.
- [x] Compare ambiguity between people, preserving the current threshold and model-revision isolation.
- [x] Group saved people with example counts; forget all of one person's examples within the encrypted workspace and preserve existing preview-backup structure.
- [ ] Full-library face indexing, calibration and individual-example correction remain separate work. This feature retains current-page scanning and does not remove import caps.

## v0.22.2 — Local people candidates

- [x] Pinned public YuNet/SFace model setup, packaged CPU runtime, local detection/alignment/embeddings, conservative current-page grouping and explicit opt-in.
- [x] User-named references and forget inside owner-bound encrypted previews/backups; no durable crop cache or cross-workspace face index.
- [x] New import fingerprints, Windows read-locked source tokens, native model integrity/input gates, synthetic tests and actual WebView2 inference smoke verification.
- [x] Correct dark-mode labels and legal-asset assertions through patch increments.
- [x] Repeat actual native setup from an empty isolated model cache, reject/repair corruption, verify binary IPC and reuse verified assets after native-process restart.
- [ ] Complete first-run native download and ordinary Windows file-picker acceptance.
- [ ] Add manual group corrections, quality calibration, safe larger-photo downsampling and encrypted full-library face indexing/search. Current-page grouping is not whole-archive recognition.

See [local face grouping](LOCAL_FACES.md). Incremental history integration remains a separate unfinished phase below.

## v0.21.1 — Incremental encrypted storage

- [x] Independently encrypt bounded pages and checkpoint metadata. Commit both atomically, reject stale writers, and support cancellation/resume.
- [x] Authenticate owner/generation/run/page context, preserve pages on PIN rotation and index saves, and clean up only the replaced/deleted owner generation.
- [x] Retain legacy snapshot/backup decryption, add format-2 generation-aware preview backups, and verify actual IndexedDB migration/reload using fictional data.
- [ ] Implement cryptographically source-bound native JSON/HTML pages and within-file continuation.
- [x] Implement encrypted recovery for all saved pages within the documented backup limits.
- [ ] Connect page-backed browsing/search and session cancellation, then verify native Windows interruptions and large archives. Current preview caps remain.

See [incremental history architecture](INCREMENTAL_HISTORY.md) for storage compatibility and integration gates.

## v0.20.0 — Accurate preview coverage

- [x] Avoid reading category files after their record cap. Keep existing-thread merging available at the conversation cap.
- [x] Prioritize first Messenger pages across conversations, handle numeric part order in both formats, and exclude empty/unrecognized threads from counts and conversation slots.
- [x] Explain skipped-file reasons individually, with fictional regressions and unchanged safety limits.
- [ ] Add encrypted paginated storage and continuation within large files. Current previews still omit history after record, byte, and file-count limits; prioritizing first pages is not a complete import.

## v0.19.0 — Balanced bounded imports

- [x] Alternate posts, messages and account-data text files so ZIP directory order cannot let one category consume the entire budget before the others receive a turn.
- [x] Preserve the 1,000-file / 48 MiB total text budget, 4 MiB per-file limit, record caps, and full-directory path validation. Cover file/byte exhaustion with fictional JSON and HTML tests.
- [ ] Follow with incremental full-history imports, category-specific progress and continuation, and explicit multipart ZIP association. Balanced preview sampling is not a complete import.

**Product:** Offline — *Your memories, on your terms.*  
**Primary platform:** Windows desktop, local-only.  
**Release discipline:** Follow Open-Photo's existing rule. After a **verified green milestone**, the next feature phase increments the 0.x minor by **+0.1** (0.2.0 → 0.3.0). If a phase's build goes red, fix it with a **+0.0.1 patch** (0.3.0 → 0.3.1), not another minor jump. Keep `package.json`, Cargo, Tauri, workflow labels, docs and release tags in sync. Do not call a partial frontend check a green Windows build.

## Design principles
- **Social feed first:** Users browse posts, memories, people and dates; raw ZIP names are a secondary troubleshooting area.
- **Family ready:** Every archive belongs to one profile; private by default. Optional shared memories are opt-in.
- **Both official export formats:** HTML and JSON use distinct secure parsing adapters that populate one canonical record model.
- **Local by design:** No Meta credentials, remote services or automatic uploads; originals remain unchanged.
- **Truth over appearance:** No invented activity, friends, media, statistics or misleading support claims.
- **Accessibility:** Keyboard and assistive technology, responsive layout, light/dark, reduced motion and local font availability.
- **Fast iteration:** Local test/build first; lightweight PR checks; Windows full compile only for milestones and on-demand release gates.

## Phase 0 — v0.1.0: Desktop foundation (MERGED / VERIFIED)
- [x] Tauri/React/Rust desktop app, read-only ZIP inventory, file categories, source counts.
- [x] Native ZIP picker, synthetic tests and Windows compile.
- [x] Three design skills in `.agents/skills/`, contributor instructions and repo structure.

**Exit gate:** Full Windows tests and desktop compile green. Completed.

## Phase 1 — v0.2.0: Social-first preview (MERGED / VERIFIED)
- [x] Timeline with date grouping, post body and media-reference indicators.
- [x] Messenger-style people list and messages with sender/date.
- [x] Your Data explorer from recognized JSON records.
- [x] Read-only bounded JSON importer and light/dark responsive interface.
- [x] CI changes: fast frontend on PR; native Windows compile on demand.
- [ ] Hands-on Windows visual acceptance and representative export compatibility beyond synthetic fixtures (tracked separately; **no public installer** until passed).

**Exit gate:** GitHub Windows and frontend success; completed as technical development baseline, not a production release.

## Phase 2 — v0.3.x: Family identities and both import formats (native-verified preview)
### 2A — Product/brand contracts
- [x] Define brand, semantic palette, typography, layout, tone and family identity cues in `docs/BRAND_GUIDE.md`.
- [x] Define permissions/data ownership, sharing defaults, and actual security boundary in `docs/FAMILY_ARCHITECTURE.md`.
- [x] HTML/JSON common model and support levels in `docs/IMPORT_FORMATS.md`.

### 2B — Family profile foundations
- [x] Create, rename and switch local profiles in the family library.
- [ ] First-run personal vs family library chooser.
- [x] Per-profile archive ownership: explicit import target, no automatic cross-profile merging.
- [x] v0.14.0: Verify family profile metadata read-back before new owner creation, rename, encrypted recovery or deletion, with best-effort rollback on failed operations (manual acceptance pending).
- [ ] Migrate the profile catalog and encrypted snapshot metadata to a single atomic store, and test power-loss recovery; current dual-store commits are not atomic.
- [ ] Persist full profile-scoped indexes and guard against all stale import/search work across profile switches.
- [ ] No private data in shared global search, logs, temp files or test fixtures.
- [x] UI distinguishes organizational profiles from actual encrypted/password-protected vaults.
- [x] Profile removal uses typed confirmation, scope warning, encrypted snapshot deletion and backup guidance (pending manual Windows acceptance).

### 2C — HTML + JSON adapters
- [ ] Auto-detect HTML vs JSON inside ZIP; provide a preview of detected/unsupported sections.
- [x] Safe HTML parser (DOM/text, **never** render imported HTML in live WebView).
- [ ] Extract representative HTML posts, Messenger threads and account/activity entries with timestamps and provenance.
- [ ] Keep JSON adapter working; normalized output identical by category across formats.
- [x] Synthetic HTML/JSON ZIP generator and Rust production importer/inventory integration tests for multipart Messenger, timestamps, malformed files and local image references (native acceptance pending).
- [ ] Import health screen: what was found, imported, skipped, incompatible and why.

**Exit gate:** A family of 3+ profiles can import *different* HTML and JSON synthetic exports without data mixing; core screens populated from both. Rust/frontend tests and an on-demand Windows milestone compile green. Verified on v0.3.0 commit 9b3ea66 with three synthetic ZIPs (HTML, JSON, mixed) through the native Windows picker. Each profile showed its own post, message, account record and inventory after switching. Remaining checklist items are follow-ups.

## Phase 3 — v0.4.x: Durable local library and search (in progress)
- [x] Opt-in encrypted per-profile preview with passphrase unlock, manual lock, owner-bound writes and lock on profile switch. One snapshot per person.
- [x] Portable encrypted preview backup/restore first pass (v0.5.1, Rust compile corrected in v0.5.2): separate-file export, no-overwrite recovery, preserved owner IDs and synthetic tests (pending native Windows acceptance).
- [ ] Native recovery acceptance, large-archive/storage-loss tests, profile deletion and independent security review.
- [ ] Profile-scoped SQLite schema, migrations, backups and import/source provenance.
- [ ] Multiple ZIPs/parts per person and cross-format duplicate detection with review.
- [ ] Fast full-text search by person, content, date, source and category.
- [ ] Incremental/background import with progress, cancellation, retry and resource budgets.
- [ ] Preserve archive originals; notify if a moved/missing file affects previews.
- [ ] Strong per-profile storage/access boundaries. Formal security design before storing sensitive records persistently.

**Exit gate:** Reboot/reopen retains distinct profiles and indexes; large synthetic datasets are indexed without hangs/leaks.

## Phase 4 — v0.5.x: Rich social feed and memories
- [ ] Real images/videos from local archive with verified archive paths, MIME validation and thumbnail caching.
- [ ] Date/person/year filters, post expansion, albums, reels/stories/check-ins where present.
- [ ] Comments/reactions when exported and supported; clear provenance and missing-data messages.
- [x] v0.11.0: Local full-size photo viewer with keyboard navigation, accessible controls and focus handling (Windows manual acceptance pending).
- [ ] Slide show timing, image metadata, exported alt labels and other media UX refinements.
- [ ] Optional favorites/bookmarks and private collections; no fake social interactions.

**Exit gate:** Real synthetic ZIP media appears inside the right dated posts; rendering is safe and performant on large exports.

## Phase 5 — v0.6.x: Family completion and conversations

- [x] v0.6.0: Profile rename and removal with encryption-aware identity retention, compare-before-delete and backup guidance (pending native UI acceptance).

### Conversation work (remaining)

- [ ] Messenger conversation history complete with sender, dates, media attachments and thread parts.
- [x] Initial in-thread keyword/year and attachment filters; incremental older-message browsing (pending native UI acceptance).
- [x] In-thread participant selector and inclusive local date-range inputs with bounds checking (v0.8.0).
- [ ] Full indexed archive search and large-thread scrolling performance acceptance.
- [ ] Friend/follower/group/event relationship views from exported data.
- [ ] Conversation output (readable HTML/PDF/text) for the archive owner; no accidental sharing.
- [ ] Explicit missing encrypted-chat warnings and documented import limitations.

**Exit gate:** Large conversations remain responsive; a thread never crosses profile boundaries.

## Phase 6 — v0.7.x: Photo previews and Understand Your Data

- [x] Initial Photographs gallery from indexed ZIP paths, bounded image loading without extraction (v0.7.0, duplicate ZIP fixture constraints documented in v0.7.2; Windows and real-export acceptance pending).
- [x] Recognized local image references under supported HTML/JSON posts and Messenger messages, with safe fallbacks.
- [x] v0.12.0: Native on-demand complete ZIP photo directory pagination and filtering beyond the first 5,000 imported inventory records (synthetic Rust test, Windows/native acceptance pending).
- [ ] Additional device codecs, image decoder security and 10k+ file stress measurements.

### Understand Your Data follow-ups
- [x] Recognized exported categories shown with cautious explanations, record counts and source-file provenance (v0.9.0; not all Meta schemas are supported).
- [ ] Expand parsing coverage for ads, searches, off-platform events, account settings, devices, locations and reactions across export vintages.
- [x] Year filters, explicit source-path detail, bounded record batches and default masking of sensitive record values (v0.9.0; manual UI acceptance pending).
- [ ] Full date-range filtering and more structured decoding for individual data categories.
- [x] Initial plain-language category guidance without inventing absent Meta fields, plus source-file provenance (v0.9.0).
- [ ] Field-level explanations and richer schema-aware source interpretation.
- [ ] Data export/retention controls, privacy report and profile-specific delete/reindex.
- [ ] User-controlled summary metrics (only where computed from actual records).

**Exit gate:** The app clearly distinguishes what was supplied in the ZIP from what may exist on Meta's systems.

## Phase 7 — v0.8.x: Messenger browsing and Family Memories

- [x] v0.8.0: Search within conversations and filter by year, participant, attachments and local date range; progressive older-message display (native/UI acceptance pending).
- [ ] Thread export, larger-message virtualization, cross-export deduplication and full attachment compatibility.

### Family Memories and private vaults
- [ ] Per-profile encryption at rest and vetted key management; strong isolation even under a shared Windows account if a profile password is used.
- [ ] Family Memories view built from **explicitly selected** posts/media. Consent and revocation are mandatory.
- [ ] No automatic sharing of messages, searches, precise locations, logins or advertising activity.
- [ ] Family member roles, profile switch authentication/lock, recovery/backup guidance.
- [ ] Tests against cross-profile search results, cache leakage and sharing after revocation.

**Exit gate:** External threat review and data-isolation tests. Do not label a profile as secured until real encryption/authentication exists.

## Phase 8 — v0.9.x: Data transparency, compatibility, scale and polish

- [x] v0.9.0: Private-by-default previews for sensitive Your Data categories and global search results; source provenance and year filters (pending UI acceptance).
- [ ] More Facebook export vintages, HTML layouts and JSON schemas; multiple selected data categories; multipart ZIP.
- [x] v0.10.0 import health and safety: no accidental saved-preview replacement for unrecognized ZIPs, media-only disclosure, explicit confirmation for replacement (native acceptance pending).
- [x] v0.10.0 timestamp normalization for common Meta JSON seconds/milliseconds and common English HTML date patterns with synthetic regression tests.
- [ ] Full compatibility matrix for real-world redacted HTML/JSON export variations, import validation and source mapping.
- [x] v0.11.0: Paginate Photographs in bounded groups of 24 mounted image views, instead of indefinitely accumulating full-size decoded images.
- [x] v0.12.0: Bounded page responses and validated ZIP indices for full-directory media navigation, avoiding one full path scan per preview after page discovery.
- [ ] 10k/100k+ content performance benchmarks, native thumbnail budgets, ZIP directory caching, full-text search scale and stress tests.
- [ ] Browser-like accessibility audit, dark/light focus and contrast, 900/1280/1440 resolutions.
- [ ] Backup/restore testing, corrupted archive and crash recovery, disk-space management.
- [ ] Developer-facing instructions and end-user help for every feature.

**Exit gate:** User acceptance against representative redacted exports and offline-first security checklist.

## Phase 9 — v1.0.0: Public desktop release
- [x] v0.13.0: Opt-in unsigned **test executable artifact** with SHA-256 checksum produced by verified [Windows CI](https://github.com/MieleMadness/offline/actions/runs/43088969267); manual executable acceptance pending.
- [ ] Public Windows installer, publisher details, code signing (when available), reproducible signed release workflow and checksum.
- [ ] App license decided; third-party skill licenses and bundled runtime attribution retained.
- [ ] Manual multi-profile acceptance, HTML+JSON acceptance, security/privacy audit, accessibility and uninstall/backup tests.
- [ ] User guide, supported-format matrix, changelog and issue templates.
- [ ] Release only when GitHub and local Windows gates are green; label known limitations transparently.

## Beyond 1.0 (optional, not a prerequisite)
- Instagram export, additional social platforms, portable encrypted family backups.
- Offline-only semantic AI discovery, duplicates and contextual memory search with opt-in local models.
- Cross-device family sync only if opt-in encryption and trustworthy sharing can be built.

## Next coding order
Next, finish v0.14.0 Windows verification and exercise real family backup/restore and storage failure scenarios; reconcile #27's older text-index branch with the current v0.14.x features. Use [the integration checklist](INTEGRATION.md) before merging the stacked draft chain into main. Continue image codec/ZIP metadata performance profiling. Expand the synthetic compatibility matrix by export layout. Branch per cohesive milestone, batch dependent changes locally, keep Windows CI opt-in until release check. Issue trackers: #5 media, #6 Facebook compatibility, #7 visual acceptance.

## Prioritized v0.5.0 work

- [x] Profile-scoped, in-memory keyword search across the recognized preview with category/year filters and bounded result display. No persistent index or unparsed ZIP search yet. The first v0.5.0 fast test exposed overmatching of thread titles; v0.5.1 corrects this and updates regression coverage.

- Implemented PIN enrollment and changing the unlock secret on an unlocked encrypted workspace.
- Implemented bounded text and image relevance search using local Ollama models.
- Pending successful real inference acceptance with a model that fits available memory.
- Next extend media indexing, model setup and full-library semantic retrieval, then encrypt persisted embeddings under the workspace key.


## Pre-v1 development milestone — v0.10.0 (import reliability)

- [x] Reject archives with no recognized records or media before modifying the current preview.
- [x] Require side-by-side review and explicit confirmation before replacing existing session or encrypted saved previews.
- [x] Show import coverage and skipped-file limitations; recognize common JSON timestamp variants and English HTML date layouts.
- [ ] Complete native Windows import/replacement smoke tests, multi-export deduplication, storage-loss recovery, 10k+ media stress tests and independent security review before v1.0.


## Pre-v1 development milestone — v0.14.0 (profile and backup reliability)

- [x] Guard against blocked/silent family profile catalog writes and corrupt existing metadata; use verified owner mapping before encrypting/restoring/deleting local saved previews.
- [x] Test best-effort catalog compensation when encrypted snapshot transactions reject a write.
- [ ] Exercise real Windows IndexedDB/localStorage quota, interrupted storage, and power-loss scenarios; consolidate metadata and ciphertext into an atomic store in a future security milestone.
- [x] v0.15.0: Reconcile the older #27 encrypted workspace text-index implementation with v0.14 family/Messenger/photo/import architecture, plus index validation and owner source checks (CI/manual acceptance pending).


## Pre-v1 development milestone — v0.15.0 (local text discovery integration)

- [x] Port full-workspace local embedding index onto current v0.14.0 code while retaining import/recovery, Messenger and photographs.
- [x] Add bounded vector storage, protected backup restoration, current-profile ZIP checks and opt-in UX.
- [ ] Complete full Windows/Rust build, real local Ollama inference, reboot/unlock, storage quota, and cross-profile isolation smoke tests.
- [ ] Consider an atomic IndexedDB family-catalog migration and separate image thumbnail indexing before v1.0.


## v0.15.1 patch — Apache 2.0 EmbeddingGemma 2 selection and packaging gates

- [x] Replace obsolete Ollama model names with Apache-licensed `embeddinggemma-2:440m` for text and image similarity in the development bridge.
- [x] Record model author, provenance, complete Apache license, third-party notices and machine-readable unbundled model manifest; add compliance regression checks.
- [x] Repair missing binary PNG fixture references responsible for v0.15.0 Windows Rust test failure (targeted CI required).
- [ ] Verify v0.15.1 Windows Rust tests and executable build, then run genuine local EmbeddingGemma 2 inference acceptance.
- [ ] Bundle an independently redistribution-cleared inference runtime, pinned 440M model weights and notices, then verify an air-gapped Windows installation with **no Ollama installed**. See [AI model distribution plan](AI_MODEL_DISTRIBUTION.md).
- [ ] Perform a complete license/SBOM audit before distributing a model-equipped Windows installer; model Apache licensing is not a choice of an Offline application license.


## v0.16.0 — Air-gapped AI pack preflight

- [x] Add read-only ZIP inspection for EmbeddingGemma 2 text/vision and future browser-WASM assets, with schema, path, duplication, ratio, size, and streamed SHA-256 checks.
- [x] Expose preflight in the optional AI area, explicitly **not authenticated and not activatable**; no installation or execution.
- [x] Add fictional Rust tests for valid fake packs, modified hashes, extra entries, traversal and unsupported metadata.
- [ ] Verify full Windows CI and manual preflight; before a real offline release, pin independent model/runtime digests, bundle compatible runtime, and test completely disconnected inference.


## v0.17.0 — Embedded AI integration staging

- [x] Add MediaPipe SDK 1.2.2 and local text embedding adapter, selected only when verified bundled assets exist, with Ollama fallback in development.
- [x] Add release-only, SHA-256-pin-checked staging that clears stale weights from normal builds and never downloads a model at runtime.
- [x] Tie encrypted text-index revisions to backend identity and model digest; update license/runtime documentation and synthetic tests.
- [ ] Independently pin the official upstream 440M checkpoint, verify Windows WebView2 WASM/CPU inference and full asset redistribution terms, and build/sign a Complete installer.
- [ ] Extend the embedded backend to validated image embeddings, then test real 10k+ family archives with no Ollama and no internet.

- [ ] v0.17.1 SDK compatibility: verify actual WebView2 hardware delegate behavior; the published MediaPipe 1.2.2 option type differs from documentation prose. Do not claim CPU fallback until measured.


## v0.18.0 — Bounded embedded photo retrieval

- [x] Implement shared-space text/photo similarity using the packaged MediaPipe adapter, with separate native JPEG/PNG validation and source ZIP inventory check.
- [x] Keep native photo reads under 4 MiB, headers under 25 MP and compare at most 24 images from the first 250 candidate entries. Include progress, cancellation and per-owner session boundaries.
- [x] Preserve the existing Ollama fallback, encrypted text index and no-AI keyword search. Add deterministic native/TypeScript tests using fictional photos only.
- [ ] Pass fast/frontend and Windows native/unsigned executable checks; manually evaluate real model assets on offline Windows without Ollama.
- [ ] Follow with an incremental, encrypted full-photo vector index and pagination/metadata integration so 5,000+ photos can be searched without recomputing every vector each query.
