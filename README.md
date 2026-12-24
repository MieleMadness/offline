# Offline

The optional native photo worker can reuse completed results when desktop, individual or background requests include the same photo. It rechecks each archive member and keeps up to eight results in memory. Switching archives or unloading the model clears them.

The [Windows desktop verification command](docs/NATIVE_PHOTO_ADAPTER.md) checks CPU search results against eight generated Open Photo images. It measures repeated cancellation, restart, memory use and model release under a chosen background load. It fails if a run exceeds the committed time, CPU or memory limits. The report shows how long each photo spends in decoding, preprocessing, vision and the final image calculation. The `batchRecognitionCpuPercent` limit applies to time spent processing photos. Pair it with `batchRecognitionMs` to catch slowdowns. With background workers enabled, the report also shows how much work those tasks completed per second across each test process. It omits media names and local paths. The `recognitionMs` limit flags a slow individual photo. The optional native worker checks that the ZIP is still connected during model loading without locking the registry for every model read. The timing report separates these checks from file access delays.

A [Windows comparison test](docs/NATIVE_PHOTO_ADAPTER.md) can measure graphics memory and recognition speed with synthetic photos. The test splits image processing into smaller groups and keeps large intermediate calculations on the graphics processor. The launcher continues to use the CPU. The shared engine builds the BPE tokenizer from the verified bytes. It reads the merge pairs in order and frees the JSON before building the lookup tables. When streaming CPU weights, the loader reuses the verified graphs and small constants during setup. It uses one external range per graph for the 146 text and 113 vision projection matrices. The desktop report can flag slow model verification during a restart as well as a full search. Each matrix is still decoded only when needed. Use `-CpuOnly -StartupOnly` in the Windows benchmark to measure loading and release separately. The comparison script reports timing variation for tokenizer setup and the text and vision graphs. To compare vision scheduling under CPU load, run the [synthetic benchmark](docs/NATIVE_PHOTO_ADAPTER.md) with `-CpuOnly` and then with `-CpuOnly -LargerVisionBlocks`. The report separates startup, recognition and the complete first search. The CPU benchmark can compare the existing allocator with per-image buffer reuse using `-CpuOnly -PerImageArena`. Only synthetic test builds enable this experiment. See the [timing comparisons](docs/NATIVE_PHOTO_ADAPTER.md) for the results and log reader. Its search worker decodes compressed model weights as needed and processes groups of patches to limit temporary memory. Each patch still has access to the entire image. On mains power with energy saver off, a foreground search on a four-thread CPU configuration can prepare the graphs and tokenizer together after it verifies the model. Background loads and smaller configurations keep sequential setup. On Windows, it asks the system to return unused memory when it unloads a search model. The comparison test measures memory immediately and again after five seconds. Pass `-BackgroundWorkers 8` to the Windows measurement script to simulate competing CPU work. Add `-CpuOnly` to measure the normal processor path without graphics counters. The report separates CPU time and average utilization for vision and the complete image calculation. During an explicit search on eligible Windows systems, the worker temporarily raises the priority of its three existing helpers for vision and then the coordinator for the final calculation. Background photos still yield. The desktop report tracks how many helpers changed priority and can check total vision time and CPU time separately.

The [optional desktop launcher](docs/NATIVE_PHOTO_ADAPTER.md) releases full-size photos after preparing them for search and returns temporary model memory between calculations. Each time it loads the model, the search worker chooses one CPU thread on systems with fewer than eight available logical processors and two on larger systems. On Windows with at least twelve available logical processors, it uses four for vision and three for text when plugged in with energy saver off. The larger pool speeds up distinct photos at the cost of more total CPU time. To reduce that cost the worker skips empty padding at the end of each image input, keeping every real patch at the original model resolution.

In the optional desktop photo search, Stop works during the ZIP scan, while reading individual photos and during model calculations. The worker checks cancellation between chunks as it reads and decompresses each ZIP entry. An operating system read, image decoding or a model construction step already in progress can still take time to finish. Offline skips opening unrelated files when looking for photos.

The optional desktop photo search keeps its model warm between nearby searches. After five minutes of inactivity it frees the model and cached image vectors. The next search reloads the model automatically.

Photo comparisons in the optional desktop launcher continue on a dedicated worker even when the window is busy. You can stop a search while waiting for progress.

The [optional desktop launcher](docs/NATIVE_PHOTO_ADAPTER.md) reads large ZIP directories in blocks. It can skip repeated image analysis even on the first search when files have the same dimensions and pixels after orientation. Each file keeps its own place in the results. Offline checks each file again and keeps up to eight image vectors in memory only. Switching archives clears them.

The [optional desktop launcher](docs/NATIVE_PHOTO_ADAPTER.md) connects **Local AI search → Search images in ZIP** to the native CPU worker. It checks up to eight JPEG or PNG photos from the active archive. You can see progress, stop and retry without installing Ollama. The standard launcher keeps its existing providers.

Large archive photos now stay in their original compressed format on the way to the opt-in native worker. Preview and desktop AI responses keep their existing format.

The opt-in native photo worker now has a [cross-app test](docs/NATIVE_PHOTO_ADAPTER.md) for rotated and mirrored JPEGs and a transparent PNG in a verified archive.

**Local native photo experiment.** The [opt-in adapter](docs/NATIVE_PHOTO_ADAPTER.md) can replace cancelled requests and switch verified archives on one dedicated worker without reloading the model while discarding stale search results. Direct searches and requested photos can take the place of a queued background photo. A search waiting when a background photo finishes decoding can run before image analysis. The desktop app continues to use its existing search backend.

**Offline** — *Your memories, on your terms.*

**Photo scrolling (v0.74.0, unreleased).** The gallery gives visible photos priority and loads nearby rows earlier. If you quickly scroll back, it can reuse thumbnails from the current page for 400 milliseconds. Leaving the gallery clears those tiles. [Windows scrolling tests and limitations](docs/ACCEPTANCE.md#extended-fast-scrolling).

**Large galleries and iPhone display (v0.64.0, unreleased).** An open gallery can reuse eligible ZIP directories with up to 120,000 entries. Windows prepares smaller JPEG thumbnails before display. Compatible HEIC photos follow EXIF rotation and reflection when the container does not specify its own transform. The viewer labels recognized HDR sources and shows a standard-range JPEG. [Photo compatibility](docs/IMPORT_FORMATS.md#iphone-photo-previews).

**Live Photos and quicker first previews (v0.62.0, unreleased).** Open a **Live Photo** in the gallery or an album, then choose **Play Live Photo**. Offline matches Apple identifiers even when the MOV has a different name or folder. **Possible Live Photo** remains a filename suggestion. Visible photos move ahead of queued preloads. Compatible HEIC cards can use a smaller embedded JPEG. [Matching and scan limits](docs/IMPORT_FORMATS.md#possible-live-photos).

**Camera roll (v0.61.0, unreleased).** Revisit HEIC thumbnails from a bounded in-memory cache. Open an image marked **Possible Live Photo** and select **Play matching video** to see the MOV from the same folder. The filename match is a suggestion. Both originals remain visible separately.

**iPhone photo previews (v0.60.0, unreleased).** Connect the original ZIP and open **Photos & videos**. Offline uses Windows HEIF and HEVC support to show compatible HEIC and HEIF stills in the gallery, albums and new post and message links. [Preview limits and compatibility](docs/IMPORT_FORMATS.md#iphone-photo-previews).

**Camera videos and albums (v0.59.0, unreleased).** Reconnect the ZIP to see newly recognized numbered and nested albums, 3GP and 3GPP clips and additional MOV, MP4 and M4V variants. Playback depends on the video tracks and available Windows codecs. Older saved posts and messages keep their original links. [Supported layouts and limits](docs/IMPORT_FORMATS.md#local-video-and-albums).

**Large video playback (v0.58.0, unreleased).** Connect the original ZIP, open **Photos & videos** and choose **Videos** or **Albums**. Clips over 64 MiB through 4 GiB show **Stream** and play directly from the verified ZIP. The same player opens supported video links in posts and messages. No extraction or upload is needed. Seeking can take longer in compressed files, especially when rewinding. Escape closes the player and releases the stream.

**Smaller gallery previews (v0.57.0, unreleased).** Photos and album covers now use still thumbnails up to 512 pixels along the longest edge. Offline reads up to two thumbnails at a time and clears previews as they move beyond the visible area and its preload margin. Open a photo in the gallery for the full resolution or animation. The 4 MiB and 25 megapixel preview limits apply to the original image. The [Windows comparison](docs/ACCEPTANCE.md#thumbnail-memory) covers three pages of different photos.

**Videos and albums (v0.56.1, unreleased).** Connect the original ZIP and open **Photos & videos**. Choose **Albums** to find named albums by title or filename, open mixed collections and see missing items. Choose **Videos** to search the entire ZIP for supported filenames. Play clips in a separate viewer with Windows controls, or press Escape to return. New imports also link videos in supported posts and messages. Earlier saved records keep their existing references.

The player reads clips up to 64 MiB in full and requests larger clips in chunks of up to 1 MiB. MP4, M4V, MOV and WebM require a [recognized container and a compatible Windows decoder](docs/IMPORT_FORMATS.md#local-video-and-albums). Playable formats vary by device. Video transcoding and internet streaming remain outside the player.

**Lower gallery memory use (v0.73.0, unreleased).** Square photo tiles now draw just the centered area you see. Full-size viewing and rectangular previews keep their original framing. In a [Windows test with 100,000 synthetic photos](docs/ACCEPTANCE.md#gallery-memory-after-close), WebView2 used 34% less private memory 15 seconds after the gallery closed. Memory varied across repeated openings and took several seconds to drop in a longer test.

**Importing large archives (v0.79.0, unreleased).** Offline now finds post, message and account files while it checks the ZIP inventory. Preview starts only after the whole directory passes validation. The app still reads the full archive to verify it. On some Windows runs, opening the file alone added about 11 seconds. [See the import measurements](docs/ACCEPTANCE.md#import-timing-and-windows-file-opens).

**Searching large galleries (v0.78.0, unreleased).** Photos can reuse repeated folder text during a search, including in older ZIPs with accented names. On Windows, importing a large photo collection can also prepare its gallery index before you first open Photos. This adds work to import and keeps up to 8 MiB of photo index data in memory while the archive is connected. [See the measurements and limits](docs/ACCEPTANCE.md#fresh-searches-and-first-gallery-visits).

**Returning to a large gallery (v0.77.0, unreleased).** When you leave Photos and come back, Offline can now reuse the index for folders that share a parent and for many older ZIPs with accented filenames. The index stays in memory while the same verified ZIP is connected on Windows. Reconnecting checks the whole file again. [See the Windows checks and limits](docs/ACCEPTANCE.md#verifying-and-reopening-shared-and-legacy-folders).

**Large photo folders (v0.76.0, unreleased).** Offline checks how much space folder names need before copying them when it needs a separate path index. The reusable photo table now fits 250,000 ordinary entries in 8 MiB. Translated names and unusually large directory offsets can still exceed that budget. In a [Windows test with 250,000 unrelated folders](docs/ACCEPTANCE.md#first-indexing-at-the-zip-entry-limit), first indexing took 1.35 seconds, down from 1.97 seconds. This excludes ZIP verification.

**Faster gallery reopening (v0.75.0, unreleased).** On Windows, archives with many unrelated folders can reuse verified photo positions while the same ZIP stays connected. The first visible photos returned in 164–180 ms in a [2.48 GB synthetic test](docs/ACCEPTANCE.md#reopening-oversized-galleries). The photo table has an 8 MiB reuse limit. Video metadata has separate limits. Closing the gallery clears the current page and search results. Disconnecting the ZIP clears the reusable index after outstanding reads finish.

**Faster archive opening (v0.72.0, unreleased).** Offline still verifies the entire original ZIP with SHA-256. On Windows it uses the system provider when available. Inventory and preview share one ZIP directory during import. The gallery reads nearby headers together and skips unnecessary MOV name checks. [Windows startup measurements](docs/ACCEPTANCE.md#archive-opening-and-first-page).

**Faster gallery reads (updated in v0.71.0).** Indexed photographs reuse the ZIP directory on the verified connection when the archive has up to 32,768 entries and at most 4 MiB from the start of its directory to the end of the file. While the photo gallery is open, larger directories through 120,000 entries and 40 MiB can also be reused. The gallery and thumbnail reader share one verified directory, even when photos are nested many folders deep. Closing the gallery releases this extra metadata after outstanding reads finish. Both limits count all ZIP entries, including non-photos. Above either limit, the gallery shares repeated folders and their parent paths within a 32 MiB path budget. This keeps page changes fast even when every photo has its own folder under a common parent. Indexed galleries remember the last search while open. Paging through results reuses that list, and narrowing the text within the same folder checks only earlier matches. When unrelated folder paths exceed the budget, the gallery remembers where their names appear in the verified ZIP. It can jump directly to another page and read names in blocks for new searches. Names translated by the ZIP reader use a separate spelling only where needed. If those translations alone exceed 32 MiB, page changes still require a directory scan. Eligible thumbnails and full-size gallery images load directly from verified positions in the ZIP. The gallery also remembers positions for up to 16,384 MOVs within a 2 MiB movie-name budget. The [Live Photo lookup](docs/ACCEPTANCE.md#large-live-photo-collections) skips unrelated track data so more identifiers fit in the metadata budget. Read limits can end the search earlier. This speeds up Live Photo matching and video access. Uncached clips and incomplete sets of MOV metadata can still require a directory lookup. [Viewer measurements](docs/ACCEPTANCE.md#full-size-images-and-live-photos). These are on-disk directory limits, not RAM limits. [Large-directory thumbnail checks](docs/ACCEPTANCE.md#thumbnails-above-the-reader-limit).

**Rediscover your archive (v0.54.0, unreleased).** In **Photos & videos**, choose a folder from the current page to see matching files throughout the connected ZIP. Open a picture to start a slideshow. Arrow keys step manually and pause playback. Escape closes the viewer. Folder names come from the ZIP and may differ from album titles.

The **Dashboard** offers past posts by calendar date and year. Choose an activity year to open the first post from a month. The memory calendar selects the latest post per anniversary for up to six previous years. It uses local dates and skips undated posts.

Unlock an encrypted profile with a verified source fingerprint to bookmark posts, conversations and photos. Open **Favorites and collections** on the dashboard, choose **Organize**, enter a name and save. Clear the name to leave the item only in Favorites. Click the bookmark again to remove it. Each of up to 500 favorites belongs to one optional collection. The list is included in encrypted backups. Photos require reconnecting the original ZIP. Replacing the archive removes its favorites, so back up first.

**Import compatibility (v0.53.0, unreleased).** New imports recognize more [post and Messenger layouts](docs/IMPORT_FORMATS.md#additional-layouts) and explicit time zones in JSON. Existing saved records stay as imported. Keep this version or later to resume a new import.

**Larger saved histories (v0.52.2, unreleased).** Streamed backups now support up to 384 MiB of encrypted workspace data and 4,096 batches. Keep this version or later for backups above the old 256 MiB budget. [Capacity and recovery checks](docs/HISTORY_BACKUPS.md#constrained-memory-checks).

**Large restores (v0.51.0, unreleased).** Offline writes each encrypted history page once. At startup it reclaims interrupted writes and checks for missing family profile entries after a completed restore. Keep your independent backup until you have reopened the profile. [Storage measurements and recovery limits](docs/HISTORY_BACKUPS.md#restore-storage-measurements).

**Interrupted backups (v0.50.0, unreleased).** On Windows, closing the app during a backup write discards the unfinished data. If a restore stops, free space and select the original backup again. [Recovery steps and limitations](docs/HISTORY_BACKUPS.md#interrupted-transfers).

**Backup and restore progress (v0.49.0, unreleased).** Follow the transfer, check available storage and cancel before the final save. Restore estimates include room for temporary encrypted pages. [How progress and storage estimates work](docs/HISTORY_BACKUPS.md#progress-and-storage).

**Streamed recovery (v0.48.0, unreleased).** **Backup** keeps large histories in a single `.offlinevault` file with individually authenticated parts. Files within the original size limits remain readable with Offline 0.48.0 or later. Allow extra local disk space for temporary encrypted pages and reconnect the original ZIP to continue a partial import. [Capacity and Windows measurements](docs/HISTORY_BACKUPS.md#large-archive-checks).

**Interrupted imports (v0.46.0, unreleased).** Reopen the same encrypted profile, choose **Saved history → Resume import** and select the original ZIP. Offline verifies every saved batch before continuing. If storage fills up, free space and retry. Keep the original ZIP and an independent encrypted backup. [Recovery steps](docs/HISTORY_IMPORT_COORDINATOR.md#recovering-an-interrupted-import).

**Duplicate review (v0.45.0, unreleased).** Open **Saved history → Review possible duplicates** to compare repeated posts and messages across files in one import. Inspect the source and engagement for each occurrence. **Keep separate** dismisses a suggestion for this visit, with **Undo** available. All originals and dashboard totals are preserved. [Matching rules and limits](docs/DUPLICATE_REVIEW.md).

**Post engagement (v0.44.0, unreleased).** When imported JSON posts include explicit counts, Dashboard shows views, likes, comments, shares and reactions. Each metric shows how many posts reported it and the highest single-post value. Select the highest count to open the exact post, or use **View timeline** to browse individual post counts. The profile’s account interactions appear separately. [Supported fields and limits](docs/IMPORT_FORMATS.md#post-engagement-and-account-activity).

**Profile dashboard (v0.43.0, unreleased).** Open a profile with an archive to see its preview totals. Pick a year to explore monthly activity, jump to that year’s posts or open one of the most active conversations. Shuffle photographs when the original ZIP is connected. In an unlocked workspace, choose **Saved batches** to count the imported history separately. Partial imports are labeled.

**Pick up where you left off** keeps up to three shortcuts in memory, including filtered timelines, conversations, gallery pages and searches. Search text and account details stay off the dashboard. Clear the list at any time. Locking, changing profiles, replacing the archive or closing the app clears it.

**Search the saved library (v0.42.0, unreleased).** Unlock an encrypted profile and choose **Search library → Saved library**. Press **Ctrl K** to search saved posts, messages, conversations and account records together. Filter by type or year, change date order and open any matching source. Account details stay hidden until you reveal one result. [Search scope and privacy](docs/HISTORY_IMPORT_COORDINATOR.md#searching-the-saved-library).

**Saved conversations (v0.41.0, unreleased).** In an unlocked profile open **Messages → Saved messages** to read all committed conversations, including messages beyond the preview. Switch between oldest and newest first, filter by year or attachments, search across saved chats and jump to the exact source record. [Browsing saved conversations](docs/HISTORY_IMPORT_COORDINATOR.md#browsing-saved-conversations).

**Saved timeline (v0.40.0, unreleased).** Open **My timeline → Saved posts** in an unlocked profile to browse every saved post, including posts beyond the preview. Choose newest or oldest first, filter by year or media, or search by author and post text. **View source** opens the exact batch and record. **Back to saved post** returns to your place. [How the timeline works](docs/HISTORY_IMPORT_COORDINATOR.md#browsing-saved-posts).

**Resumable history import (v0.39.0, unreleased).** Unlock an encrypted profile, open **Saved history** and choose **Start history import** or **Import one batch**. Select the original ZIP. Pause after a batch or cancel work in progress. Return with the same ZIP to resume where you left off. The separate Your data view still uses your preview. See [limits and recovery](docs/HISTORY_IMPORT_COORDINATOR.md#using-saved-history).

**Resume photo search (v0.38.0, unreleased).** With the approved bundled model, **Pause photo search** saves progress in a protected profile. Reopen the profile, reconnect the original ZIP when prompted and resume with any phrase. The ordinary preview uses Ollama and has no persistent photo index. See [image search and limits](docs/LOCAL_AI_SEARCH.md#image-search-experimental).

**Resume text indexing (v0.37.0, unreleased).** In **Search library → Local AI search**, choose **Pause indexing** and wait for the saved section count. Reopen the same encrypted profile and choose **Resume text index**. Unsaved profiles keep progress in memory. [How progress and recovery work](docs/LOCAL_AI_SEARCH.md#build-a-semantic-text-index).

**Cancellable imports (unreleased).** Follow verification, inventory and preview progress after selecting a ZIP. Cancel import keeps the previous preview. Reopen Offline before editing profiles if another window changed the family list. See the [Windows rehearsal and remaining checks](docs/RELEASE.md).

**Verified media connections (unreleased).** Gallery, inline photos, face scans and image search share the original ZIP that Offline verified for this profile. A renamed byte-for-byte copy works. A different download with matching filenames and sizes does not. See [reconnecting a saved preview](#reconnecting-photos).

**v0.36.1 saved history review:** Unlocked encrypted workspaces now have a read-only Saved history section for stored batches, with 25 visible records at a time, source details and per-batch warnings. Account-data records stay hidden until revealed. Locking or leaving the view cancels its reads. Version 0.39.0 adds import controls here. See [scope and verification](docs/VERIFICATION_0.36.1.md).

**v0.35.0 workspace cancellation:** Locking is available during pending workspace actions, including credential changes. Cancel unlock discards a pending attempt; late results cannot reopen the preview or finish a newer action. Snapshot writes can be aborted with their associated history cleanup. The saved revision is reloaded after locking. See [verification and remaining limits](docs/VERIFICATION_0.35.0.md). Saved history now uses these cancellation boundaries.

**v0.34.0 cancellable history sources:** The encrypted import coordinator now verifies a source once, retains its read-only Windows handle and ZIP directory order between batches, and sends cancellation to native workers. Nine isolated native WebView2 checks passed, including real IPC/encrypted commits, verification cancellation and handle release. An active document parse may finish before cancellation takes effect. See [verification and limits](docs/VERIFICATION_0.34.0.md).

Native face-model setup now has [repeatable Windows acceptance](docs/LOCAL_FACES.md#repeat-native-model-setup-acceptance) for fresh downloads, damaged-cache repair and reuse after restart. The interactive first-run UI remains pending.

A privacy-first Windows desktop application for exploring downloadable social history, starting with Facebook. Offline turns exported posts into a chronological feed, organizes Messenger conversations by participant and date, and shows the account/activity records actually found in the files. No account login or cloud uploads.

> **Development preview v0.52.2.** Includes encrypted saved previews, PIN/passphrase protection, local search, photo viewing and import safeguards. The v0.12.0 milestone passed frontend, Rust tests and the [Windows executable build](https://github.com/MieleMadness/offline/actions/runs/43086713466), and its fictional HTML/JSON native parser checks passed [targeted Windows Rust acceptance](https://github.com/MieleMadness/offline/actions/runs/43088188723). There is no public installer yet.

**v0.33.0 encrypted import coordinator foundation:** A one-batch service authenticates the saved workspace/checkpoint, validates native context and source-position identities, then atomically commits records, an encrypted diagnostic receipt and the next cursor. It resumes without replaying committed batches and ignores late results after cancellation. Reader receipts use version-4 recovery; older preview/history formats remain readable. Saved history uses this service from v0.39.0. See [coordinator and remaining gates](docs/HISTORY_IMPORT_COORDINATOR.md) and [verification](docs/VERIFICATION_0.33.0.md).

**Vault compatibility:** v0.33.0 upgrades the live vault to schema 3 without rewriting ciphertext. Older executables cannot open that upgraded vault; keep an independent backup before testing if downgrade access matters. Version-4 recovery files require v0.33.0 or later.

**v0.32.0 native history reader foundation:** A registered Windows command reads resumable HTML/JSON record batches from a SHA-256-verified, read-locked original ZIP. v0.33.0 adds explicit document/record positions in protocol v2 for coordinator validation. Each response retains the 500-record / 1 MiB encoded-record limit. Normal import controls still use bounded previews. See [current protocol and integration gates](docs/NATIVE_HISTORY_READER.md) and [original verification](docs/VERIFICATION_0.32.0.md).

**v0.31.1 encrypted history recovery:** The authenticated version-3 container preserves legacy history; v0.33.0 uses version 4 for receipt-bearing reader history. Both carry the original encrypted preview, checkpoint and every page. Restore verifies the complete bundle and commits it atomically into an empty workspace; existing data is never replaced. Preview-only workspaces keep version-1/2 backups. Single-file recovery has explicit size limits and fails without omission. See [current formats and limits](docs/HISTORY_BACKUPS.md) and [original verification](docs/VERIFICATION_0.31.1.md).

**v0.30.1 backup completeness safeguard:** The preview-only codec captures the current saved revision and checks for additional history in one read-only transaction, refusing to silently omit pages. The Backup action follows that guard with the appropriate authenticated history format when needed. Other family members' history does not block your backup. See [original guard verification](docs/VERIFICATION_0.30.1.md).

**v0.29.0 HTML text compatibility:** Recognized post, message and account-data cards retain sibling text blocks, paragraph/line breaks and words split across inline formatting. Extraction omits script/style and other non-content subtrees and shares one 8,000-character budget across each card body. Saved previews need re-importing to recover text omitted by older versions. This does not expand supported HTML layouts or remove preview limits. See [local Windows verification and remaining checks](docs/VERIFICATION_0.29.0.md).

**Development acceptance:** See the [Windows, privacy and archive smoke-test checklist](docs/ACCEPTANCE.md) before using private archives or releasing an installer.

**v0.28.0 local faces:** Photographs offers opt-in face grouping for the current gallery page, with names supplied by you. Save examples from different photos under the same name without replacing earlier ones; saved people show example counts, Rename person updates all their example labels, Review examples lets you correct a name or remove one reference, and Forget removes all examples for that person from the current workspace. Named reference vectors stay in the unlocked workspace's encrypted preview and backups; other detections/crops remain transient. Setup downloads approximately 37 MiB of pinned public models once, then inference runs locally. Older previews require re-import to establish a verified source fingerprint. This is not full-library people indexing or verified identification. See [features, privacy boundaries and verified limits](docs/LOCAL_FACES.md).

**v0.21.1 storage development:** Independently encrypted history pages and resumable checkpoints are implemented, including atomic PIN changes that preserve pages. Bounded history recovery is available since v0.31.1; saved library search is available since v0.42.0. The original foundation introduced schema 2; current schema-3 compatibility is described above. See [architecture, compatibility and next integration](docs/INCREMENTAL_HISTORY.md).

The v0.19.0 importer alternates posts, Messenger and account-data files before applying its shared 1,000-file / 48 MiB text budget. This prevents a message-heavy ZIP from exhausting that budget before later post files receive a turn. All record and per-file limits still apply; this remains a bounded preview. Multipart ZIP merging and incremental full-history imports remain planned.

The v0.20.0 follow-up stops reading category files after their record cap, prioritizes first Messenger pages across threads before later numbered parts, and counts only conversations containing imported messages. The import warnings now distinguish record caps, size/read budgets and invalid content. A shorter conversation list can reflect removal of empty placeholders; it does not mean all conversations or messages were imported.

**Branch integration:** See the [draft PR dependency order and release gates](docs/INTEGRATION.md); the separate text-index PR must be reconciled with this newer app baseline.

**Unsigned Windows test executable:** Read the [portable development build and SHA-256 verification guide](docs/TEST_WINDOWS_PREVIEW.md). Builds are temporary GitHub Actions artifacts, not public installers; test fictional archives only.

**Privacy-safe acceptance fixtures:** Generate [fictional HTML, JSON, media-only, malformed and 10k-photo ZIPs](docs/SYNTHETIC_FIXTURES.md) without an account or internet access.

## Family profile storage reliability (v0.14.0 development)

Offline now verifies that family profile metadata can be stored and read back **before** creating a profile, renaming it, restoring an encrypted backup or deleting a saved preview. This helps prevent encrypted data from being written under an owner ID that disappears after restarting. A failed write triggers best-effort restoration of the previous profile catalog and a visible error instead of pretending the operation succeeded.

Backup restore still requires the original PIN/passphrase and verifies authenticated contents before changing saved data. Profile removal still requires typed confirmation. The source Facebook ZIP and independent `.offlinevault` backup are never modified.

**Important limitation:** Browser localStorage and IndexedDB are independent stores; they do not share an atomic transaction. This mitigation protects common storage failures but does not solve abrupt power loss between separate commits. Keep encrypted backups outside Offline, and do not treat a green automated build as completed Windows recovery acceptance.

The prior [v0.13.0 Windows build](https://github.com/MieleMadness/offline/actions/runs/43088969267) successfully produced a temporary unsigned test executable and SHA-256 file.

## Full-workspace local text index (v0.15.0 development)

**Search library** provides profile-scoped keyword search without a model. The optional **Local AI search** panel in Preview builds embeddings for recognized nonempty text using a verified packaged MediaPipe model when available, or a local Ollama installation with `embeddinggemma-2:440m`. Text is split into overlapping 450-character sections, embedded in 16-section batches, with resumable checkpoints for encrypted profiles. The index is tied to its source content and local model digest; changing either requires a rebuild.

For **encrypted saved profiles**, the vector index is included inside the same owner-bound AES-GCM encrypted snapshot, using the existing revision-check storage guard. Ordinary session previews keep their index only in memory. Switching profiles or locking removes active index/search data from the visible view. Each workspace supports at most 20,000 text sections and 48 MiB of encoded index data. Older archives without indexes remain readable.

**AI image search** compares up to 24 JPEG/PNG photos with a verified packaged model or up to eight with the Ollama fallback (4 MiB and 25 megapixels each). Image search uses the current verified connection or asks for the original ZIP. Local model files may need to be downloaded once through Ollama; archived data is not intentionally uploaded to the Internet. Real-model indexing/performance and Windows privacy acceptance remain pending.

See the [local AI guide](docs/LOCAL_AI_SEARCH.md) and [release/integration gates](docs/INTEGRATION.md).

## EmbeddingGemma 2 and third-party model notices

We selected **Google DeepMind EmbeddingGemma 2** (Apache-2.0) as the text-and-vision embedding model for Offline. The v0.15.1 development bridge uses the local **`embeddinggemma-2:440m`** model through Ollama and now ranks photo similarity directly, without a separate Moondream model. **This build does not yet include a bundled AI runtime or model weights.** A future Complete Windows installer will provide both after verified air-gapped testing.

The exact Apache 2.0 license text and required model attribution are included in [third_party/licenses/Apache-2.0.txt](third_party/licenses/Apache-2.0.txt) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The [complete offline installer and compliance plan](docs/AI_MODEL_DISTRIBUTION.md) lists remaining requirements. Apache licensing applies to the **model**, not automatically to Offline's application source.

## The experience

| Area | What you'll see |
| --- | --- |
| My Timeline | Preview or saved posts, with month groups, year and media filters, saved-post search and source links |
| Messages | Preview or saved conversations, with date ordering, message search, source links and recognized local images |
| Photographs | Lazy photo gallery from the selected ZIP (JPEG, PNG, GIF and WebP up to 4 MiB and compatible HEIC/HEIF stills up to 16 MiB) |
| Your Data | Categorized previews of account, advertising, searches, devices, locations and other exported activity |
| Search library | Keyword search across the preview or saved batches with type and year filters, date ordering, concealed account details and source links |
| Archive Files | Read-only ZIP inventory for original filenames, sizes and metadata |
| Encrypted backup and recovery (preview) | Back up an unlocked saved preview to a local encrypted file and restore it using the original secret; existing saved copies cannot be overwritten |
| Family Profiles (preview) | Create, rename and switch between local family members; remove a profile with typed confirmation and backup guidance |

**Import both Facebook export formats:** ZIP bundles with **JSON** or **HTML** content are recognized and routed to format-specific parsers that populate the same views. This is *initial preview support*, not universal compatibility with every Meta export variation. The import summary explains what was scanned or skipped.

## Complete photo-directory paging (v0.12.0 development)

When you connect the original ZIP, **Photos & videos** can now browse supported images from anywhere in its directory, including beyond the first **5,000 imported file records**. The gallery requests only 24 filenames at a time, with a count for the currently searched images. Search operates across all eligible ZIP image paths, and Next/Previous can reach photos beyond the saved inventory. The selected photo's exact ZIP entry index is checked when loading its bytes, reducing repeat directory searches.

Without a connection, the gallery lists only the saved inventory (up to 5,000 file records) and withholds image bytes. While connected, the gallery uses a bounded in-memory directory or scans on demand for very large sets. Image previews keep the 4 MiB limit. Indexed reads can reuse the connected ZIP directory.

The import path also restores a missing in-flight operation guard found in code review, preventing overlapping file-picker/import work from proceeding simultaneously.

## Bounded photograph gallery and full-size viewer (v0.11.0 development)

The **Photos & videos** gallery now shows **24 images per page**, rather than indefinitely adding mounted images as you browse. Use Previous/Next to move between pages, or use filename search to narrow the selection. Click a photo to open the dedicated full-size viewer. Within the viewer, use the arrow keys or side controls to navigate, **Escape** to close, and the close button to return to the library. The viewer traps keyboard focus until closed, restores focus after closing, and opens one image at a time.

Every image continues to be read on demand from the selected original ZIP, not extracted or cached as a persistent copy. Pagination limits how many encoded images are held by the mounted gallery, but this is **not** a thumbnail generator, global memory budget, virtualized index, or 10,000-item performance guarantee. Unsupported or damaged image bytes receive an honest preview-unavailable placeholder.

## Import safety and coverage (v0.10.0 development)

Choosing a Facebook HTML or JSON ZIP now runs a conservative **import coverage check** before any data changes. A ZIP with no readable post, message, account data or recognizable media is rejected; your current preview remains intact. A ZIP with only media is allowed as a *media/file inventory*, not presented as decoded social history. The import header reports posts, messages, recognized account data, indexed media and skipped text files; expand **Import scope and limitations** for more detail.

If you already have a preview, Offline does **not** combine imports or silently overwrite it. Instead, you see a review of the existing and selected ZIPs. You can keep your current preview or explicitly replace it. Replacing an encrypted saved copy additionally requires typing **REPLACE** and warns you to make an independent encrypted backup first. Replacement uses a transactional snapshot revision check. Original ZIP files are never modified or deleted.

Numeric Meta timestamps are accepted as Unix seconds, named millisecond fields or unambiguous 13-digit millisecond values; numeric strings are supported. Common human-readable HTML timestamps are also recognized. Ambiguous or invalid timestamps remain undated instead of being guessed.

## Understanding your data (v0.9.0 development)

The **Your Data** explorer now explains each recognized data category in plain language, filters actual downloaded records by year, reveals source file provenance on demand and paginates long record lists. Searches, locations, login/device details, connected-app activity and account/profile values start concealed in this panel. You can explicitly reveal their contents. Sensitive data matches in **Search library** are concealed too, and return to hidden whenever the search or filter changes.

These are **display privacy controls**, not extra encryption or an authentication barrier: the data remains in memory while the profile is unlocked, and other views, such as messages and optional local AI searches, can still reveal information. Always lock the profile before sharing your screen. The category guidance describes what was found, not everything Meta holds.

## Conversation exploration (v0.8.0 development)

Inside a Messenger conversation, search the thread's own messages, choose a year (including unknown dates), limit the view to messages with attachments, and use **More filters** for a participant and inclusive local start/end dates. Messages load in recent batches of 250 with a **Show older messages** action; the reading position is preserved as older history appears. These controls operate only on the current family profile and do not fetch missing or end-to-end encrypted Messenger history.

## On-demand photo previews (development preview)

Open **Photos & videos** after importing a Facebook HTML or JSON ZIP to see supported local images. Recognized post photos and Messenger images can also appear inline. Supported previews include JPEG, PNG, GIF and WebP up to 4 MiB and compatible HEIC/HEIF stills up to 16 MiB each. No photos are extracted to disk or uploaded. Windows HEIF and HEVC support is required for HEIC previews.

### Reconnecting photos

Choose **Connect photos** and select the ZIP you originally imported. Offline checks the entire file against the saved SHA-256 fingerprint. This may take time on large archives. Windows prevents changes or deletion while the connection holds the file open. Locking, switching profiles, replacing the preview or leaving the app ends the connection. A read already running can finish before the file is released.

Older previews without a fingerprint still open for text browsing. Back up your preview before re-importing the original ZIP to enable media. Replacing a saved preview replaces its history. Keep the ZIP separately because encrypted preview backups exclude original media.

## Family profile management (development preview)

Use **Manage family profiles** in the family switcher to rename a profile without changing its owner identity or encryption. Removing a profile first deletes its saved encrypted preview from this installation, then removes its local profile record and in-memory session preview. The original Facebook ZIP and any exported backup files remain untouched. Deletion requires typing the profile name and acknowledging that saved data will be lost. Recover from an independent encrypted backup if needed. A shared Windows account does not protect anyone's local profile metadata or saved encrypted blobs from deletion by another OS user.

## Portable backup and recovery (development preview)

Unlock a saved profile and select **Backup** to write a .offlinevault file to a location you choose. The original ZIP and media binaries are not part of the encrypted preview backup. The file contains the already encrypted snapshot plus visible profile name and accent metadata. Store its file and PIN/passphrase separately: losing the secret means it cannot be decrypted.

Select **Restore encrypted backup** from the sidebar, including when you have no profiles on a fresh installation. Choose the backup, enter the original PIN or passphrase, and confirm. Offline validates the decrypted preview before saving and never silently overwrites an existing encrypted snapshot. Recovery recreates the profile ID so the owner-bound ciphertext stays readable.

Backups use a no-overwrite file operation; some filesystems without hard-link support cannot complete it. Keep the original ZIP separately; this is not a complete backup of Facebook media. Native restore acceptance and independent security assessment remain pending.

## Important family privacy distinction

Ordinary imports stay in memory until you close Offline. Anyone using the app can select an ordinary profile. To keep a preview, choose **Save encrypted copy**, set a unique passphrase, and retain your original ZIP. Offline immediately locks the saved copy. Unlocking allows browsing or replacing that profile’s saved preview. Use **Lock preview** before handing over the device. Switching profiles and reopening the app also require unlocking again.

Profile names and colors remain visible. The original ZIP has its original Windows file permissions. The passphrase protects the saved snapshot only. Losing the passphrase means reimporting the ZIP into another profile. Clearing WebView app data removes saved previews. Keep independent backups.

Individual archives remain read-only. Offline never requests Facebook credentials or uploads ZIP content.

## Local development on Windows

Prerequisites: Node.js 22+, Rust 1.92+ (MSVC), Visual Studio C++ Build Tools, and the Tauri 2/WebView2 Windows prerequisites. Use a stable Rust toolchain meeting that minimum; see [toolchain requirements and verification](docs/RUST_TOOLCHAIN.md).

Clone the [v0.18.2 integration preview branch](https://github.com/MieleMadness/offline/tree/codex/integrate-v0.18.1-audit-fixes) and check the package version before starting the app.

```powershell
git clone --branch codex/integrate-v0.18.1-audit-fixes https://github.com/MieleMadness/offline.git
cd offline
npm pkg get version
npm install
npm run tauri dev
```

The version check should print `"0.18.2"` for this preview.

Local validation (recommended after each cohesive change):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1
```

When a milestone requires a Windows binary:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1 -BuildDesktop
```

GitHub runs lightweight frontend checks on pull requests. The full Windows compilation is opt-in for milestone verification via manual workflow dispatch or a temporary `[windows]` PR title marker. Keep package, Tauri, Cargo, CI and release versions synchronized. Advance a verified green feature by one minor version and use a patch for failed-build corrections.

## Current safety and limitations

- Only local ZIP imports, never unzip/export to disk or execute imported HTML/JavaScript.
- HTML is parsed as inert text/DOM; exports with unrecognized HTML layouts may show empty/missing sections.
- JSON and HTML file reading is bounded to protect memory; current limits are 1,000 candidate files, 4 MiB per text file, and 48 MiB text data per archive, with additional post/message/record caps.
- UTF-8 HTML is supported; HTML using other encodings may be skipped with a warning.
- Media referenced by a post is not yet decoded or displayed.
- Some export timestamps are ambiguous; timezone-less HTML dates are approximate, and unsupported dates remain undated.
- Some encrypted Messenger history may not appear in a standard Facebook export.
- Each profile can keep one encrypted snapshot. Backup/restore, passphrase changes, scheduled locking, multipart reconciliation and indexed search remain open.
- Only synthetic data should be used in tests, issues and CI logs.

## Project guide

- [Brand, fonts, palette and interface style](docs/BRAND_GUIDE.md)
- [Complete phased roadmap](docs/ROADMAP.md)
- [Family architecture and protection requirements](docs/FAMILY_ARCHITECTURE.md)
- [HTML and JSON import strategy](docs/IMPORT_FORMATS.md)
- [Security boundaries](docs/SECURITY.md)
- [Required three design skills](docs/DESIGN_SKILLS.md)
- [Changelog](CHANGELOG.md)

The application's open-source license is still to be selected. Bundled third-party skill files retain their own licenses.

## Workspace PIN and local AI search

v0.5.1 includes a PIN option for encrypted workspaces, instant keyword search across each active profile’s parsed preview, and optional bounded local AI search for text and images through installed Ollama models. See [setup, scope and verification](docs/LOCAL_AI_SEARCH.md). Real inference acceptance remains pending because the installed model failed to load on this computer.


## Synthetic ZIP importer integration verification

The [fictional archive fixture guide](docs/SYNTHETIC_FIXTURES.md) now includes optional native Rust importer tests. The Windows milestone workflow generates synthetic ZIPs and runs the production parser on them, in addition to the regular Rust unit, frontend and Python tests. No personal Facebook exports are uploaded to GitHub. A fictional fixture is not evidence that every Meta export layout is supported.


### Future offline model-pack preflight

An upcoming preflight can inspect a candidate .offlineai model pack from disk or USB and check its ZIP structure, file sizes and self-declared SHA-256 values without extracting or executing them. **A pack passing these checks is not publisher-authenticated or installable.** See [the model pack specification](docs/OFFLINE_AI_PACK.md).


### v0.17.1 — Embedded AI runtime staging (not a Complete installer)

A pinned MediaPipe Universal Embedder adapter can perform text embeddings from **verified same-origin packaged files**, without requiring Ollama or a cloud service. The ordinary development build deliberately **does not contain the model or WASM weights** and continues to support Ollama as an optional fallback. Enabling a Complete build fails closed until independent model SHA-256/revision approval and real Windows model inference acceptance. See [embedded AI development instructions](docs/EMBEDDED_AI.md).


### v0.18.0 — Embedded photo similarity (development)

The approved, packaged EmbeddingGemma 2 text-and-vision adapter now supports **image embeddings** alongside text. For the current family's selected original ZIP, the app verifies its imported inventory before reading up to **24 JPEG/PNG photos per search**, bounded to 4 MiB and 25 megapixels each by a separate Rust AI-input gate. Images are compared to a text query using locally computed 768-dimensional vectors with progress and stop controls. Media is not extracted to disk or sent to a cloud inference service. The separately installed Ollama development fallback still supports up to eight photos.

**This does not yet bundle actual weights or prove offline inference:** the default preview contains no approved model, and the MediaPipe path needs a vetted 440M asset, real WebView2 runtime tests, scaling and a signed air-gapped installer. See the [embedded AI acceptance plan](docs/EMBEDDED_AI.md).

### Developer verification

The [native photo adapter](docs/NATIVE_PHOTO_ADAPTER.md) exercises Open Photo’s pinned CPU engine with synthetic ZIP inputs. It is outside the default desktop build and leaves existing family libraries unchanged.
