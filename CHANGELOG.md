# Changelog

## Unreleased · Native photo search on Offline 0.79

- Combine the optional native photo worker with the current gallery, import and saved photo index. Show Stop for native searches and Pause for the packaged model.
- Enforce [resource limits](docs/NATIVE_PHOTO_ADAPTER.md#resource-limits) in the Windows desktop check, including a ceiling that flags a model verification stall.
- Confirm that current Open Photo code regenerates the same reference results, and add a [ZIP open timing script](docs/ACCEPTANCE.md#what-affects-the-delay).

## Unreleased · Native photo search

- Reuse verified results across desktop, individual and background requests for the same archive. Keep recently matched photos when a batch changes.
- Interrupt active recognition when an individual or background photo ticket is cancelled.

## Unreleased · Recognition CPU measurements

- Added optional limits for CPU use during vision and total recognition, along with total recognition time and CPU time.
- Measured throughput of synthetic background tasks across each desktop test. Search scheduling stays unchanged.

## Unreleased · CPU vision under load

- Reduced waiting for matrix multiplication and attention during explicit desktop searches on eligible Windows systems. The optional worker uses its existing four-thread vision pool. In local tests, searches finished faster and took less CPU time, with higher CPU utilization during processing.
- Added batch vision timing limits and per-image helper counts to the synthetic desktop report.

## Unreleased · Per-image CPU recognition

- Shortened the final image calculation in local tests under CPU load by temporarily adjusting the optional Windows worker’s priority. The change applies on mains power with energy saver off and at least 12 available logical processors.
- Added per-photo stage timings and an optional limit on the slowest recognition to the synthetic desktop test.

## Unreleased · CPU model loading

- The optional native worker now reuses the verified graph and constant bytes during streamed CPU setup, avoiding four file opens per load.
- The synthetic desktop check validates how many bytes the loader copies and accepts optional verification limits across startup and restarts.

## Unreleased · Model verification under contention

- Stop acquiring the ZIP registry lock before and after every model read. Preserve cancellation, revocation and all model integrity checks.
- Pin shared library 0.1.21 and attribute verification delays to host callbacks, path checks, opening files, tokenizer capture, closing and residual work. Older timing reports remain readable.

## Unreleased · Desktop verification under CPU load

- Run ZIP interruption, source switching, seven consecutive restarts and full reference comparisons in one CPU check. Report startup, memory and cancellation timings with optional resource limits.
- Time out stalled measurement processes, check that every restart finished and track gaps between memory samples.

## Unreleased · Native ZIP search cancellation

- Stop a pending photo read during ZIP directory parsing and extraction. Keep cancellation separate from unreadable images and let the next request reuse the verified handle.
- Pin shared library 0.1.20 for diagnostic verification timings. Add reproducible archive and inference cancellation modes to the Windows measurement script.

## Unreleased · CPU tokenizer initialization

- Pin shared library 0.1.19. Parse merge pairs directly from the verified tokenizer bytes and release the input before building the lookup tables. Report median and slowest tokenizer initialization in the Windows comparison script.

## Unreleased · CPU vision graph initialization

- Pin shared library 0.1.18. Load 65 vision constants together and share one external range across 113 projections. Report median, sample standard deviation and slowest vision graph startup in the Windows comparison script.

## Unreleased · CPU text graph initialization

- Pin shared library 0.1.17. Reduce the number of external tensors the text model opens at startup. Report median, standard deviation and slowest text graph initialization in the Windows benchmark reader.

## Unreleased · CPU model startup

- Pin the shared 0.1.16 loader. It reads the verified BPE tokenizer directly, reducing temporary allocations and startup CPU time. Add an isolated startup test and separate CPU, memory and component timings to the Windows comparison tools.

## Unreleased · First CPU search under load

- Pin private library 0.1.15. Compare larger dynamic work blocks in four-thread CPU vision. Report startup, whole-search and recognition variability separately in the local benchmark reader.

## Unreleased · CPU recognition measurements

- Pin private engine 0.1.14. Add a test-only option to reuse temporary memory within one CPU vision call. Keep the existing launcher policy. Compare timing variation across repeated first searches and identical photos with a local log reader.

## Unreleased · CPU search startup

- Pin private engine 0.1.12. Overlap verified CPU setup on eligible four-thread desktop searches. Preserve the original thread policy during recognition, model admission and idle release. Add cumulative load timings to native search tests.

## Unreleased · CPU-only photo recognition

- Pin private native library 0.1.11. Reduce peak CPU working memory in the optional desktop worker and report recognition CPU seconds and average active logical processors in the Windows sampler.

## Unreleased · CPU use during photo search

- Pin shared library 0.1.10 in the optional native adapter. Decode compressed weights on demand for CPU photo and query processing. Keep the existing priority, archive checks and idle cleanup. The measurement script now supports `-CpuOnly` without graphics counters.

## Unreleased · Search under CPU contention

- Keep the inherited Windows priority for explicit desktop photo searches. Restore normal scheduling after lower-priority background jobs. Add optional competing CPU work to the Windows memory test.

## Unreleased · Memory after photo search

- On Windows, the optional native launcher asks the default heap to return unused pages after unloading a search model. Add separate immediate and delayed memory readings to the synthetic CPU and GPU tests.

## Unreleased · GPU image recognition transfers

- Pin private library 0.1.8 in the optional test adapter. Add four-session memory measurements, handle stops that land after vision completes and check cancellation during the final image calculation. The launcher continues to use CPU.

## Unreleased · Graphics memory during image recognition

- Pin the test adapter to private library 0.1.7. Compare graphics and process memory for one photo batch or repeated archive switches with the new Windows measurement script. The normal launcher keeps its CPU settings.

## Unreleased · Graphics processor comparison for image recognition

- Add Windows test coverage for the private 0.1.6 image encoder. Measure first searches, CPU use, memory, ranking, interruption and restart with synthetic photos. Keep the desktop launcher on CPU.

## Unreleased · Active CPU use in desktop photo search

- Use three threads for text when the optional worker uses four for vision. Keep smaller configurations unchanged. Look for ready search results at 450 ms in addition to the existing early checks.

## Unreleased · Less padding in photo search

- Skip trailing padding in the optional desktop model while keeping all real image patches. The eight-photo test removed 7.3% of input positions. CPU savings depend on image shape and machine load.

## Unreleased · Faster processing of distinct photos

- The optional Windows desktop photo search can use four CPU threads when at least 12 logical processors are available and the PC is plugged in with energy saver off. It checks again whenever the model reloads. This reduces search time at the cost of additional CPU work.

## Unreleased · Stop during ZIP scanning

- Let Stop cancel the initial ZIP scan in the optional desktop launcher. Skip opening unrelated files when selecting photo candidates.

## Unreleased · First photo search

- Skip repeated image analysis for files with identical oriented pixels and dimensions, even when their metadata differs. Keep every file in the results.
- Read large ZIP directories in blocks during optional desktop photo searches.

## Unreleased · Desktop photo search performance

- Reduce memory held between searches in the optional desktop launcher. Use two CPU threads for photo inference when at least eight logical processors are available, with a single-thread fallback.

## Unreleased · Faster photo search restarts

- Interrupt a running model calculation when you stop a search, change archives or close the active source in the optional desktop launcher. A delayed Stop for an older search leaves the new search running.

## Unreleased · Native search cancellation

- Send Stop during a pending progress request and ignore late results or errors from that request.

## Unreleased · Desktop search memory

- Release the optional desktop model and in-memory image cache after five idle minutes. Keep an open archive connected and reload on demand.

## Unreleased · Desktop photo comparison

- Compare the selected photos sequentially on the worker without a round trip to the interface between images. Reduce progress checks during long operations and interrupt the wait on Stop or a change of archive.

## Unreleased · Desktop photo search

- Reuse up to eight successful image embeddings for repeated searches and duplicate photos in the same active archive. A source change discards the cache.

## Unreleased · Desktop photo comparison

- Add a separate native launcher for local photo search with the pinned model. Keep the standard provider selection and saved text indexes intact.
- Show progress, stop and retry controls. Clear stale results on archive changes and put search results above model pack inspection.
- Run the dedicated Windows photo thread below normal priority when available. Keep one worker through source changes and release model memory after the active archive closes.

## Unreleased · Archive image reads

- Validate photo dimensions directly on the JPEG or PNG bytes from the archive. The native worker skips one Base64 encoding and two decodings per photo. Desktop previews and desktop AI still receive the same MIME type and Base64 content.

## Unreleased · Switching photo archives

- Reuse a loaded CPU model when switching registered archives in one worker. Cancel existing tickets, reject old members and release the model when the active source closes.

## Unreleased · Photo archive comparisons

- Compare decoded pixels and all image and query vector components with Open Photo for three generated images. This developer test leaves the desktop search engine and existing indexes unchanged.

## Unreleased · Native photo worker

- Let one pending search use the existing CPU session between background decoding and image analysis. Keep the decoded photo, cancellation and source ownership intact.
- Prioritize direct queries and photos over queued background photos in the opt-in adapter. Report displaced work to the caller.
- Switch registered sources on one thread, reclaim cancelled queue slots and compare a generated 24 MP archive photo with Open Photo.

- Run the opt-in photo adapter on a dedicated thread. Reject excess work, validate query limits before loading, and invalidate pending results when a ticket, source or worker is dropped or closed.

## Local engineering verification

- Add a separate, opt-in native photo search adapter for generated cross-app checks. The standard backend and saved indexes are unchanged. See [adapter scope](docs/NATIVE_PHOTO_ADAPTER.md).

## v0.79.0 · Import time and Windows file opening (unreleased)

- Collect preview document positions during inventory and reuse normalized names. Keep directory validation, cancellation, preview limits and saved history order intact.
- Add [repeatable import and Windows file-open comparisons](docs/ACCEPTANCE.md#import-timing-and-windows-file-opens). Opt-in native timings separate opening, hashing, parsing, inventory, preview and gallery preparation.
- Keep read-only sharing and full-file verification. Independent Windows opens reproduced intermittent waits with both default and sequential access.

## v0.78.0 · Fresh gallery searches and import indexing (unreleased)

- Reuse matching folder text during each gallery search, preserve exact path and Unicode behavior, and decode ASCII blocks in legacy names together.
- Prepare a bounded photo index during eligible Windows imports while the verified ZIP directory is still available. Preserve on-demand validation when the optional index cannot be retained.
- Verify ZIPs using explicit byte positions, check for premature EOF or extra bytes and test a moving file cursor.
- Add [paired search comparisons and desktop measurements](docs/ACCEPTANCE.md#fresh-searches-and-first-gallery-visits) across new connections.

## v0.77.0 · Reopening large photo folders and verifying ZIP reads (unreleased)

- Reuse the verified photo index on Windows even when many folders share a parent. Keep the 8 MiB limit, exact path and ZIP entry checks, and Live Photo references.
- Read consistent single-byte folder names directly from the ZIP without storing a second decoded path for every photo. Keep exact parser spellings for conflicting substitutions.
- Reject incomplete and oversized verification reads. Add [independent ZIP checks and timing diagnostics](docs/ACCEPTANCE.md#verifying-and-reopening-shared-and-legacy-folders) to the synthetic Windows tests.

## v0.76.0 · First indexing in large photo folders (unreleased)

- Validate gallery paths without creating temporary Windows paths. Calculate shared-folder storage before allocating the packed index.
- Fit up to 250,000 ordinary verified photo positions within the 8 MiB reopening budget. Preserve exact 64-bit positions for wide directories, translated names, thumbnail identity and movie matching.
- Add [optimized Windows checks](docs/ACCEPTANCE.md#first-indexing-at-the-zip-entry-limit) for very deep paths and the ZIP entry limit. Independently verify each synthetic file before and after the gallery run.

## v0.75.0 · Faster reopening of large galleries (unreleased)

- Reuse verified photo positions on the same read-locked Windows ZIP when unrelated folder names exceed the packed index limit. Keep the photo table within 8 MiB for reuse and preserve separate MOV limits.
- Check visible tiles against their validated page to avoid rereading each filename from the ZIP directory. Keep exact checks for off-page photos and skip the fallback scan when the table succeeds.
- Add [optimized Windows measurements](docs/ACCEPTANCE.md#reopening-oversized-galleries) for first display, repeated visits, large stored payloads, fresh import and Live Photo matching.

## v0.74.0 · Faster gallery scrolling (unreleased)

- Start loading gallery rows earlier and reuse completed thumbnails on quick direction changes. Keep the two-read limit and release pending work when a tile moves away.
- Add [extended scrolling checks](docs/ACCEPTANCE.md#extended-fast-scrolling) with 72 varied synthetic photos, simulated read delays, display scaling and an optional failure on any late visible tile.
- In a matched Windows test with 30 ms of added delay, fast scrolling across 45 round trips needed four thumbnail requests, down from 720. All 24 tiles on the current page can briefly stay ready.

## v0.73.0 · Lower gallery memory use (unreleased)

- Draw only the centered area visible in square gallery tiles and request software-backed canvases for these thumbnails. Keep full-size images and rectangular previews unchanged.
- Track WebView2, renderer and GPU process memory through repeated gallery closures. Add synthetic Windows checks for full-size viewing and keyboard focus.
- In the matched six-pass test with 100,000 synthetic photos, [WebView2 private memory](docs/ACCEPTANCE.md#gallery-memory-after-close) fell from 566 to 371 MiB at 15 seconds after close. Longer sessions still need testing.

## v0.72.0 · Faster archive opening and gallery indexing (unreleased)

- Verify the complete source with Windows SHA-256 when available, retaining the portable fallback and cancellation checks.
- Reuse a parsed ZIP directory for inventory and social preview, and retain small verified directories for subsequent media access. Buffer nearby reads without relying on a shared file cursor.
- Inspect metadata without creating image decompressors. Filter impossible MOV siblings before exact matching and preserve Apple identifier lookup across folders.
- Test initial profile import separately from reconnecting a saved profile in the Windows gallery harness.

## v0.71.0 · Larger Live Photo collections (unreleased)

- Look for matching Apple identifiers in up to 16,384 MOV entries per verified connection. Suppress duplicates found across the inspected set, including those after position 2,048.
- Skip unrelated QuickTime track data within movie boxes. Keep the existing metadata and decompression limits and resolve long names by entry number when the name cache fills.
- Extend the synthetic Windows checks to late matches, duplicate identifiers and stored clips with large track tables.

## v0.70.0 · Full-size photos and Live Photo access (unreleased)

- Use verified photo ranges for full-size gallery requests as well as thumbnails in oversized ZIP directories.
- Reuse verified MOV positions to match paired photos and open clips. Keep exact filename checks, separate possible matches from Apple identifier matches and suppress duplicate identifiers.
- Check stored and compressed clip integrity and run the Windows gallery benchmark with synthetic paired and renamed movies.

## v0.69.0 · Paging across unrelated photo folders (unreleased)

- Jump directly to verified photo names when unrelated paths exceed the gallery’s 32 MiB string budget. Read directory names in blocks for new searches and reuse the latest matches across pages.
- Preserve translated ZIP filenames and check the exact path and entry number before using a thumbnail range. Keep all positions local to the open gallery.
- Extend the 100,000-photo disjoint-folder checks to narrowing, replacing a query, repeated scrolling and reopening.

## v0.68.0 · Faster gallery pages and search (unreleased)

- Share parent paths across distinct photo folders so more galleries can jump directly to distant pages under the existing path budget.
- Reuse the latest filtered positions in both gallery indexes. Narrowing a query in the same folder checks previous matches. Broader searches and folder changes start from all photos.
- Exercise deep sibling folders and unrelated paths separately in the 100,000-photo Windows checks.

## v0.67.0 · Thumbnails in oversized ZIP directories (unreleased)

- Read eligible stored and DEFLATE thumbnail sources by verified byte range when the gallery cannot retain the full ZIP directory. Check the exact path, entry index, compressed extent, output size and CRC before image decoding.
- Share repeated folder prefixes while keeping exact folder filtering and Unicode search. If paths overflow the 32 MiB budget, keep ranges only for the current page.
- Keep the usual ZIP lookup for potential Live Photo pairs. Preserve the existing full-size viewer and archive verification.

## v0.66.0 · Gallery startup and deep folders (unreleased)

- Share a verified ZIP directory between the first gallery page and thumbnails. Keep eight bytes of index data per eligible photo and borrow names from that directory.
- Reuse gallery directories through 120,000 entries and 40 MiB while open. Larger directories still use bounded paging. Collect the requested page during the first scan even when the independent path index overflows.
- Exercise startup, exact folder search, repeated opens, source revocation and unchanged ZIP fingerprints with synthetic nested paths.

## v0.65.0 · Photo scrolling (unreleased)

- Preload thumbnails relative to the scrolling Photos panel. Give visible cards priority over the next row and clear distant canvas pixels.
- Add opt-in WebView2 measurements for steady and fast scrolling, including callback intervals, incomplete cards, renderer detection and Windows 3D engine counters. Keep the app's automatic graphics selection.

## v0.64.0 · Large photo galleries (unreleased)

- Reuse a verified ZIP directory while browsing up to 120,000 entries within a 12 MiB directory budget. Detach the extra reader on gallery close or replacement.
- Pack searchable photo paths into one bounded buffer. Share lowercase names with their search keys.
- Scale eligible JPEG thumbnails of at least one megapixel in Windows before sending them to WebView2. Keep browser fallback and full-size JPEG access.
- Add opt-in Windows checks for 50,000 and 100,000 mixed-resolution photos, rapid scrolling, memory and cleanup.

## v0.63.0 · Large galleries and HEIC display (unreleased)

- Reuse the ZIP directory for up to 32,768 entries within the 4 MiB directory limit. Add a 20,016-photo Windows benchmark.
- Apply EXIF rotations and reflections to HEIC previews when the container has no primary transform.
- Recognize common HDR metadata and label the viewer’s standard-range preview. Avoid conflicting embedded previews for transformed and HDR sources.

## v0.62.0 · Renamed Live Photos and first previews (unreleased)

- Match Apple UUIDs from HEIC/HEIF or JPEG photos to MOV metadata across folders. Keep filename suggestions separate and suppress ambiguous identifiers.
- Prioritize visible cards and try suitable embedded JPEG previews for HEIC/HEIF thumbnails. Keep the primary image for the viewer and fall back to the original decode when necessary.

## v0.61.0 · Camera roll previews (unreleased)

- Reuse up to 128 recently viewed HEIC thumbnails per connection within an 8 MiB encoded data budget.
- Allow HEIC and HEIF sources through 16 MiB and 50 megapixels. Keep viewer JPEGs within 4 MiB and 4096 pixels on the long edge.
- Show a possible Live Photo when a still has one matching MOV in its folder. Play that video from the viewer and return to the still. Both originals remain available.

## v0.60.0 · iPhone photo previews (unreleased)

- Preview compatible HEIC and HEIF still photos from a connected ZIP in the gallery, albums and new post and message links with Windows HEIF and HEVC support.
- Generate bounded JPEG thumbnails and viewer previews in memory. Keep the original ZIP unchanged and exclude HEIC from JPEG/PNG-only AI paths.
- Test malformed images, format and dimension limits, player recovery and a generated 12 MP portrait on a codec-equipped Windows host.

## v0.59.0 · Camera videos and album discovery (unreleased)

- Recognize 3GP and 3GPP in the gallery, albums and new post and message links. Accept additional camera file type markers and extended-size headers. Track playback depends on Windows.
- Discover numbered JSON and HTML albums, nested collections and photo or video entries. Fall back to a secondary heading or page title if the main heading is missing.
- Exercise the Windows player after a damaged phone clip. Keep the same ZIP, size and reference checks.

## v0.58.0 · Stream large archive videos (unreleased)

- Play supported MP4, M4V, MOV and WebM entries above 64 MiB through 4 GiB in the gallery, albums, timeline and messages. The player uses the connected ZIP without extracting a video or starting a server.
- Read at most 1 MiB per request, seek directly in stored entries and use a forward decoder for DEFLATE entries. Rewinding compressed clips can require replaying decompression.
- Release stream access on closing the player and on ZIP disconnection. Verify range handling, integrity checks, damaged headers, profile isolation and Windows playback with synthetic ZIPs.

## v0.57.0 · Lower gallery memory use (unreleased)

- Draw small still thumbnails for archive cards and reserve original resolution and animation for the full-size viewer. Limit concurrent thumbnail reads to two, cancel queued cards on navigation and clear canvases as they leave the preload area or unmount.
- Apply the existing 25 megapixel photo check before sending image data to the browser. Keep the 4 MiB file limit. Show a specific message for photos over the pixel limit.
- Align videos with neighboring photos in mixed albums. Verify album covers, photo viewing, video playback and cleanup in the isolated WebView2 test.

## v0.56.1 · Windows image restart verification (unreleased)

- Let the isolated image restart test load components that import stylesheets. The packaged window already loads the styles. The 0.56.0 run passed video playback before the image test bundle failed.

## v0.56.0 · Video playback and album recognition (unreleased)

- Added paged Videos and Albums views to Photos & videos. Find named JSON and HTML albums independently of folders, review missing items, and reopen the last media page from the dashboard during the current session.
- Added on-demand local playback from the connected ZIP and supported links in newly imported timeline and conversation records. The player checks paths, member identity, size and container structure, then leaves decoding to Windows. Closing the viewer releases the temporary media URL.
- Added synthetic tests for missing, repeated and unsafe references, oversized and damaged members, mixed albums, binary video playback and closed connections. HEIC and streaming large clips remain open.

## v0.55.0 · Indexed photo reads (unreleased)

- Reuse ZIP directory metadata for bounded indexed gallery reads on one verified source. Keep per-image name, size, path and type checks. Do not cache decoded photos or extracted files.
- Test reuse, oversized directory fallback, interleaved seeks and closed sources. Record a fictional 10,012-photo comparison in the acceptance checklist.

## v0.54.0 · Rediscover your archive (unreleased)

- Count unreadable post and Messenger files in preview warnings. Apply the correct preview limits to alternate layouts. Support additional HTML cards, day-first English dates and machine timestamps.
- Filter photographs by exact exported folder. Play a timed slideshow that pauses on manual navigation or loss of focus. Load people tools when the gallery opens.
- Link to previous anniversaries and monthly first posts from the dashboard for both preview and saved batches.
- Keep up to 500 post, chat and photograph favorites per encrypted archive, each with an optional collection name. Preserve them through backup and restore. Warn before replacing the library.
- Check profile switching, reopening, removal and encrypted backup recovery with generated data.

## v0.53.0 · Import compatibility (unreleased)

- Read additional post filenames and JSON wrappers, unnumbered Messenger pages, string participant names and timezone-qualified timestamps. Preserve the original ZIP and source ordinals.
- Pin layout selection in the history cursor. Existing version 2 checkpoints keep their original document classification and array selection on resume.

## v0.52.2 · Restore verification (unreleased)

- Keep database failures separate from credential errors, including synchronous failures when starting a transaction.

## v0.52.1 · Independent disk-pressure check (unreleased)

- Run the hosted NTFS restore test independently of the optional renderer heap constraint. The 0.52.0 hosted WebView2 runtime reported its default heap size even with the flag set. The local constrained run remains separately verified.

## v0.52.0 · Larger histories and constrained recovery (unreleased)

- Raise the streamed workspace budget to 384 MiB and the encoded file ceiling to 528 MiB. Keep the preview, batch, bridge and legacy format limits.
- Reuse the verified snapshot read and validate the streamed preview during authentication. Rebuild older checkpoint totals four pages at a time.
- Exercise a constrained JavaScript heap and an isolated NTFS drive under restore pressure. Distinguish failed database writes from incorrect credentials.

## v0.51.0 · Large restore storage and restart recovery (unreleased)

- Stage encrypted history pages directly at their final keys under a reservation. Publish the verified snapshot and checkpoint together without copying the history again.
- Reclaim abandoned pages on startup. Repair missing family catalog entries for committed version 6 restores when a matching snapshot and checkpoint remain.
- Measure WebView2 database files during interrupted restores and test a fresh application process after simulated catalog loss.

## v0.50.0 · Interrupted transfers and disk exhaustion (unreleased)

- Protect temporary backup writes with Windows handle cleanup across all formats. Report full storage when creating or publishing a file.
- Test process exit during a streamed write, interrupted restore publication, quota failures and retry after failed scratch cleanup.
- Exercise an actual full NTFS destination on a disposable Windows runner using a fixed 64 MiB virtual disk.

## v0.49.0 · Backup and restore controls (unreleased)

- Show transfer stages, bytes, progress and cancel controls. Disable cancellation during final publication and clear the restore secret on submission.
- Estimate backup size, check Windows destination space and compare the app drive with remaining WebView2 quota for restore guidance.
- Exercise canceled transfers and retry with a 145 MiB synthetic file. Check desktop and narrow restore layouts in Edge.

## v0.48.0 · Streamed history recovery (unreleased)

- Increase the combined recovery budget to 256 MiB. Save larger histories as independently authenticated parts in one version 6 file. Continue to open backup versions 1–5.
- Read only the descriptor when selecting a streamed backup. Authenticate the snapshot and each page, stage encrypted pages privately, then install the verified history in a single transaction with no overwrite.
- Verify interrupted restores and retry across Windows processes, mixed or reordered parts, wrong credentials, truncated data and quota rollback on synthetic archives.

## v0.47.0 · Larger encrypted history backups (unreleased)

- Raise combined encrypted history capacity from 48 to 88 MiB. Use a compact version 5 capsule for larger backups and retain the existing formats for smaller workspaces. Keep the native file limit at 128 MiB.
- Verify committed pages in groups of four on resume. Check for conflicting writes between groups, avoid duplicate preview decryption at session startup and release temporary buffers sooner where supported.
- Send backups across the Windows bridge in chunks of up to 2 MiB. Verify transfer positions and withhold file publication until all bytes arrive.
- Check growing same-generation snapshots against the recovery budget. Exercise repeated Windows resumes, independent large-backup recovery, a file over the text limit and final record identity. Record memory samples and elapsed times.

## v0.46.0 · Interrupted imports and recovery (unreleased)

- Request strict durability for encrypted vault writes. Verify all prior saved pages once when starting or resuming an import, before continuing from the checkpoint. Stop if pages are missing, damaged or orphaned.
- Provide storage-specific guidance for failed imports, restores and backup writes. A failed backup write leaves the destination available for retry.
- Exercise a forced test-host exit with a pending transaction, real WebView2 quota failures, independent version 4 backup recovery and resumed imports. Inject disk-full and quota errors into native backup writes using fictional files.

## v0.45.0 · Review possible duplicates (unreleased)

- Check saved posts and messages for exact matches across ZIP entries within one profile. Use the conversation folder to distinguish chats. Recheck candidates against the encrypted records.
- Page through suggestions and occurrences, compare engagement, open a specific source and restore focus on return. Keep separate and Undo affect only the open review. Original data, backups and totals stay unchanged.
- Show partial import coverage and review limits. Stop on cancellation, lock or changed checkpoints.

## v0.44.0 · Post engagement and paired exports (unreleased)

- Show explicit JSON post counts in both timelines and summarize each available metric with coverage, maximum and post date on Dashboard. Open the highest post directly. Preserve reported zeros and leave missing counts unknown.
- Report structured likes, other reactions and comments from the account activity log separately. Existing encrypted batches stay unchanged.
- Compare the same fictional account across mixed, HTML and JSON ZIPs. Check preview and paged history across a restart boundary, including Unicode, undated entries, repeated content and source attribution.

## v0.43.0 · Profile dashboard (unreleased)

- Open a populated profile on Dashboard. Explore posts and messages by year and month, open active chats and browse a sample from the connected photo inventory.
- Count the preview and encrypted history independently. Exclude undated activity from the chart and identify partial imports.
- Resume up to three recent destinations in the current session. Keep private data concealed and clear shortcuts on lock, profile change or archive replacement.

## v0.42.0 · Search the saved library (unreleased)

- Search posts, messages, conversation names, participants and account records across committed batches of the unlocked profile, including partial imports.
- Page through every match, filter by type or year and open the exact source record. Return to the result with keyboard focus restored.
- Keep account details hidden until a separate authenticated read of a selected result. Changing the search, page, filters or view clears the reveal.
- Exercise saved search after a Windows process restart, including results beyond the preview, conversation summaries, private records and locking during a reveal.

## v0.41.0 · Browse saved conversations (unreleased)

- Browse all committed messages in chronological pages of 25. Join numbered HTML and JSON parts by conversation folder. Keep identically titled chats from different folders separate.
- Search saved chats by name, participant, sender or message text. Filter by year and attachments, change sort direction and jump to a page or the original saved record. Open search results in the full conversation.
- Share authenticated batch reads, checkpoint checks and cancellation with the timeline. Keep ungrouped legacy records available in Saved history.
- Extend Windows restart checks to a 12,003-message conversation and a separate chat with the same name.

## v0.40.0 · Browse saved posts by date (unreleased)

- Browse all committed posts in an unlocked profile, including partial imports. Choose newest or oldest first. Ties stay in source order and undated posts come last.
- Search saved text and authors, filter by year or media and jump to any page of 25 posts. Open a source record and return to the same result.
- Read encrypted batches one at a time and discard stale results after a checkpoint change, lock or navigation. No new persistent index or recovery format is required.
- Extend the fictional Windows restart test to check chronological browsing, search beyond the preview, source navigation and locking during a read.

## v0.39.0 · Resumable history import (unreleased)

- Start, pause, cancel and resume encrypted history imports. Offer a single-batch option and verify the original ZIP on every run.
- Show saved records, batches and source-file coverage. Keep skipped and unsupported file counts separate.
- Protect backup capacity on history and index writes. Keep previously committed batches on cancellation or failure.
- Keep the timeline, messages and library search scoped to preview data.

## v0.38.0 · Encrypted image recovery (unreleased)

- Pause and resume bundled photo indexing in a protected profile. Verify the original ZIP and ordered selection on each search.
- Preserve Float32 ranking precision and skipped positions. Check storage limits and restore both indexes through encrypted backups.
- Keep Ollama searches query-only. The ordinary preview still ships without bundled model weights.

## v0.37.0 · Resume text indexing (unreleased)

- Save encrypted text checkpoints, show the saved section count and resume after reopening a protected profile. Preserve an existing completed index until its replacement succeeds.
- Validate checkpoint identity, vector data and combined storage limits during indexing and recovery. Keep session-only work in memory.
- Exercise pause, lock, cold restart, completion and search in a separate Windows test host with a fictional local model.

## v0.36.4 · Windows QA paths (unreleased)

- Resolve Windows short and long names before checking the isolated workspace test directory. Retain the direct-child and generated-name requirements.

## v0.36.3 · Windows test host (unreleased)

- Run the synthetic workspace checks in a dedicated WebView2 test host on CI. Keep the local screenshot harness and the independent Windows installer checks.

## v0.36.2 · Windows verification retry (unreleased)

- Give the synthetic workspace checks a fresh Windows runner. Report startup and target discovery failures separately. Keep the full install and upgrade rehearsal on its own runner.

## Unreleased · Windows packaging and import controls

- Show progress during ZIP verification, inventory and preview parsing. Cancel from the workspace and discard late results without replacing the selected preview.
- Guard profile edits and recovery against a stale family list. Make message history keyboard scrollable, move focus into the new family member form and let the sidebar scroll as a whole when vertical space is tight.
- Rehearse unsigned Windows packaging with locked dependencies, matching source and synthetic WebView2 checks. Keep installers and signing out of publication.

## Unreleased · Verified ZIP connections

- Use a single read-only Windows handle for import, gallery, inline photos, face scans and both image search providers. Reconnect by SHA-256 and keep the session token outside saved previews.
- Keep the current connection while reviewing a replacement. Revoke discarded and stale connections on cancellation, lock, profile change or reload. Explain how to use older previews without a source digest.
- Exercise concurrent reads, closed connections, fixture integrity and gallery behavior in Rust, frontend and Windows WebView2 acceptance tests.

## v0.36.1 — Bounded saved-history review

- Add a read-only Saved history section for unlocked encrypted workspaces. Read one authenticated batch, show at most 25 records at once, support previous/next records, previous/next batches and direct batch selection, and keep preview-only search separate.
- Present post text, message sender/conversation and account-data records as escaped plain text with dates/source provenance. Require explicit reveal for account-data details and clear that consent when paging. Tolerate legacy record shapes and missing receipts without rendering arbitrary objects.
- Show saved totals, paused/ended candidate-scan status and the current batch's source/diagnostic. Retain zero-record diagnostic batches; a finished scan never claims lossless export compatibility. Full-history importing, integrated timeline/message/search and aggregate coverage remain unfinished.
- Add a bounded storage API returning records, receipt and manifest from the same authenticated checkpoint without exposing its data key. Abort view reads on unmount and discard late results; hide stale batches while another request loads.
- The planned v0.36.0 native check refused a changed Cargo.lock under `--locked`: an overly broad version replacement had also touched dependency entries. Restore those entries, update only Offline's package version and advance the patch. No dependency update or relaxed check was needed.
- Pass 190 frontend tests, the locked native suite (77 reported passes, seven optional cases inactive, two model tests ignored), Windows release/debug builds and 21 real native/UI checks. Inspect desktop light and narrow dark renders, verify batch-change focus and retain Backup/Lock in the history toolbar. No GitHub build was triggered.

## v0.35.0 — Workspace operation cancellation

- Give unlock, preview import/replacement, ZIP reconnection, backup, credential changes and text/face-reference saves one active workspace lease. Abort it on lock/unmount and reject late results, stale callbacks and overlapping calls. Late completion cannot clear a newer operation's busy state.
- Keep Lock preview available during pending work and credential entry; show Cancel unlock while deriving/opening a saved workspace. Clear decrypted content, source association, staged replacements and notices on lock, then reload the actual saved revision before another unlock.
- Check the saved revision before deriving an unlock key. Add optional snapshot-write cancellation, aborting the same transaction that writes a replacement and removes its old history. A transaction already committed cannot be undone; the refreshed revision remains authoritative.
- Add focused operation/storage regressions and opt-in actual packaged-UI acceptance using an isolated fictional WebView2 profile. No vault/backup schema, AI model selection or full-history UI activation changes.
- Correct vault-action text contrast in dark mode using the existing theme token. Pass 185 frontend tests, 77 reported native passes (seven optional cases inactive, two model tests ignored), Windows release/debug builds and 15 real native/UI checks, including PIN rotation and family switching. No GitHub build was triggered.

## v0.34.0 — Cancellable verified history sources

- Add ephemeral Windows source sessions that verify SHA-256 once and retain the same read-only file handle and validated ZIP directory order across batches. Bind tokens to workspace/generation/source and refuse overlapping work.
- Check cancellation during hashing, file I/O, directory traversal, bounded decompression and record visits. Release idle handles immediately; cancelled busy workers keep their capacity slot until they exit. Limit the registry to four sessions. OS calls and a bounded JSON/HTML parse remain nonpreemptible.
- Use the session transport by default in the encrypted import coordinator. Clean up late reservations, errors, EOF and aborts; retain quota retry and reject path/workspace retargeting. No source path or token is persisted.
- Pass 178 frontend tests, 77 reported Rust passes (seven optional generated-fixture cases inactive, two model tests ignored), the Windows release build and nine real native WebView2 checks with fictional data. The harness forwards every transport call to real IPC and checks encrypted 500+1 record commits, source reuse, cancellation and unchanged originals.
- Keep full-history controls/views disabled pending UI lifecycle ownership, coverage reporting, native recovery/crash acceptance and large-archive measurement. Existing vault schema 3, backup formats, parser protocol and AI selection are unchanged. No GitHub build was triggered.

## v0.33.0 — Encrypted history import coordination foundation

- Add an explicit one-batch coordinator that authenticates the saved workspace and checkpoint, requests the exact saved cursor, validates canonical native data/provenance, and atomically commits records, encrypted receipts and continuation. Reject replay, stale generation/source/parser, overlapping calls and conflicting writers; ignore late results after cancellation.
- Extend native protocol v2 with document index and raw source ordinal. Recompute source-position IDs before storage, including a fictional Unicode identity fixture checked independently by Rust and TypeScript.
- Preserve per-document diagnostics in receipt-bearing encrypted pages without counting receipts as social records. Bind the reader revision in the encrypted manifest and prevent generic append from bypassing reader checkpoints. Retain legacy array-page compatibility.
- Add authenticated version-4 recovery for receipt-bearing history, retaining old preview and version-3 history formats. Upgrade the live vault to schema 3 without rewriting ciphertext, blocking older writers that would discard reader metadata. Older executables cannot reopen an upgraded live vault.
- Pass 170 frontend tests, 70 reported Rust passes (seven optional generated-fixture cases inactive, two model tests ignored), 23 isolated Edge checks and a local Windows release build. Import controls/page-backed views, native cooperative cancellation and end-to-end IPC/large-archive acceptance remain pending.

## v0.32.0 — Verified native history batch reader

- Register the Windows `read_history_page` command: verify the expected whole-ZIP SHA-256, retain the same deny-write/delete file handle through reading, and return one bounded document window per call without extracting or modifying files.
- Add workspace/generation/source-bound cursor validation, within-document continuation, stable source-position record IDs, explicit skipped-file diagnostics and 500-record / 1 MiB encoded-record response limits.
- Share JSON post/message and inert HTML card adapters with the existing preview. The new reader can traverse eligible files and records beyond preview-only aggregate caps while retaining 4 MiB text-file, text-clipping and known-layout limits.
- Add 12 fictional native regressions for large post/message sets, account cards/arrays, HTML/JSON agreement, Unicode byte limits, oversized records, cursor mismatch, stable IDs, unsafe paths, diagnostics and real Windows source verification/lock release.
- Pass 135 frontend tests, 69 reported native passes (seven optional generated-fixture cases inactive, two model tests ignored), and a local Windows release build. Import coordination, native cancellation during hashing, page-backed browsing and end-to-end IPC/import acceptance remain pending. No full-history UI feature is enabled.

## v0.31.1 — Authenticated history backup and atomic recovery

- Extend the actual Backup/Restore actions with a version-3 recovery container for workspaces with paginated history. Authenticate the original snapshot, checkpoint, every page, record counts and source consistency before export or persistence. Keep preview-only version-1/2 files compatible.
- Bind the outer AES-GCM capsule to its protocol, owner, generation, revision and credential metadata. Reject version downgrade, relabelling, missing/duplicate/reordered pages and ciphertext corruption; retain encrypted page bytes and resume checkpoints without exposing page keys.
- Restore the snapshot, checkpoint and pages in one IndexedDB transaction into an empty owner slot. Reject existing snapshots/orphans and competing restores; preserve all prior data after quota failures or cancellation.
- Bound single-file recovery to 48 MiB combined snapshot/history ciphertext, 4,096 pages and a 72 MiB encoded inner payload. Oversized recovery fails without truncation. Full-history imports, page-backed browsing and larger streaming/multipart recovery remain unfinished.
- Verify 135 frontend tests, 15 real Edge checks, restore-component rendering and a local unsigned Windows release build using fictional data only. Interactive native dialogs and installer acceptance remain pending.
- The planned v0.31.0 TypeScript check caught two unchecked byte-array positions in fictional corruption fixtures. Correct those mutations and advance the patch; no production checks were relaxed.

## v0.30.1 — Consistent preview backups

- Capture the current persisted snapshot and probe history existence in one read-only IndexedDB transaction. Reject stale/deleted generations and preview exports that would omit either incomplete or completed history. Detect orphaned/mislabelled pages using owner metadata and primary keys without reading record contents.
- Keep successful backups owner-scoped and compatible with legacy version-1 and current version-2 preview files. Cancel pending preparation on lock/unmount; an encrypted native file write already dispatched may still finish.
- Add 10 synthetic regressions for concurrency, isolation, corruption, cancellation, storage failure and legacy migration, plus a repeatable isolated Windows Edge acceptance script. Full-history backup/restore and import remain pending.
- The planned v0.30.0 local native check failed on an unavailable Cargo registry lookup, after frontend checks passed. Advance the patch, retain the resolved native dependency lockfile, require locked native tests and add `-OfflineRust` to local verification for cached dependencies. Ignore generated Tauri schemas. No GitHub build was triggered.

## v0.29.0 — Preserve HTML archive card text

- Preserve all recognized body blocks in posts, messages and account-data cards, without duplicating nested body matches. Keep inline words intact and retain paragraph/line breaks.
- Extract plain text iteratively, skip script/style/template/frame/object subtrees and bound each complete card body to the existing 8,000-character limit with a visible truncation marker.
- Add fictional ZIP-level HTML/JSON agreement tests and regressions for Unicode, nested bodies, deep markup, excluded content and shared clipping budgets. Existing saved previews require re-import to recover previously omitted text.
- Scope remains the bounded preview importer; no full-history indexing, new HTML layout support or model/runtime change.

## v0.28.0 — Shared asset checks in face-model loading

- Follow-up acceptance: verify actual WebView2 inference through the shared loader using cached pinned models and a public NASA fixture. Check in a reusable opt-in harness for binary IPC, wrong-source rejection, repeat consistency, cancellation and source-lock release. No release executable/version change.
- Use the shared Rust asset verifier for face-model readiness and the exact bytes transferred to the inference runtime. Preserve pinned hashes/sizes, regular-file checks and bounded reads.
- Reject unsupported size metadata before allocation. Strengthen native regressions for valid, corrupted, oversized and truncated cached models in both readiness and loading.
- Keep current face models, CPU runtime, encryption and archive-source checks unchanged. This does not activate Open Photo's ONNX/OpenCLIP backend.

## v0.27.0 — Adopt shared native vector validation

- Add the local shared Rust contract as an Offline dependency and use it to validate native text/image embedding outputs before ranking. Reject zero, nonfinite and incompatible-length vectors.
- Preserve existing Ollama/MediaPipe models, prompts, model revisions, encrypted storage and ZIP input gates. This adopts shared validation, not the Open Photo ONNX backend or its indexes.

## v0.26.1 — AI runtime manifest validation

- Reject null/non-object runtime-file entries without throwing, and reject duplicate runtime filenames case-insensitively. Preserve the separate model identity boundary when preparing Open Photo integration.
- Review confirms the preceding Rust 1.92 minimum change prepares native ORT compatibility only; no shared native backend is activated. See `docs/SHARED_AI_REVIEW.md`.

## Unreleased development tooling

- Raise the declared Rust minimum to 1.92 in preparation for the shared native photo-AI runtime, document local requirements and record compiler/Cargo versions in Windows CI. The v0.26.0 app version and current AI backend remain unchanged; this does not activate or migrate AI models/indexes.

## v0.26.0 — Rename a saved person

- Follow-up regression: verify a valid near-limit reference list rejects a rename that exceeds the aggregate 2 MiB budget, preserving the original list. TypeScript and 104 frontend tests pass; runtime/version unchanged.
- Add Rename person beside each saved name. Update all examples for that person together, including case-only spelling corrections, while preserving identifiers, vectors, source/crop/model data and other saved people.
- Reject names already used by another saved person to prevent accidental combining. Individual Change name remains available to move selected examples deliberately.
- Keep encrypted references and draft text intact when a write fails; support cancellation and keyboard focus recovery. Disable conflicting edits while either name editor is open.
- Reuse encrypted workspace/preview-backup storage with no new ZIP read, model inference, plaintext store or migration.

## v0.25.0 — Correct individual face-example names

- Add Change name in Review examples with an inline editor, Save name and Cancel. Correct one example without scanning again or changing its vector, source hash, crop, model revision or identifier.
- Entering an existing workspace-local name moves the example to that person's references using the existing spelling. Other examples retain their names; moving the last example removes its previous person row.
- Reject stale/wrong-person identifiers, invalid names, cross-source reference lists and conflicting legacy duplicates. Keep draft text and saved references intact when encrypted storage rejects a write.
- Restore keyboard focus after save/cancel, and disable conflicting mutations while editing. Use existing encrypted preview/backup storage with no new model, ZIP read or data migration.

## v0.24.0 — Review and remove individual face examples

- Add per-person Review examples with source archive paths and individual Remove example actions. Preserve the person's other examples and other saved people; removing the final example removes that person from the list.
- Show only transient previews already present in the current scan. Older-model examples are labelled and excluded from matching; no image is fetched or persisted when opening the review list.
- Save removals through the existing encrypted workspace/preview-backup path. Reject stale or wrong-person example identifiers, retain references on a rejected storage write, and restore keyboard focus after successful removal.
- Preserve the separate Forget-all action and existing storage/model formats. Existing independent backups are unchanged.

## v0.23.2 — Release TypeScript gate correction

- Remove an unused React import in the new saved-person rendering test. Vitest passed, but the release TypeScript gate rejected the unused symbol. Synchronize release labels after that failed gate.

## v0.23.1 — Example helper copy correction

- Correct the old replacement helper text found during visual acceptance: saving an existing name now adds an example and preserves earlier ones. Synchronize release labels.

## v0.23.0 — Multiple encrypted examples per person

- Preserve multiple face examples under the same workspace-local name. Keep existing spelling, deduplicate identical photo/crop/model examples, and reject assigning an already saved example to another name.
- Rank possible matches by the best example for each person; compare ambiguity between people so one person's examples do not suppress their own match. Thresholds remain unchanged and matching is still approximate.
- Show one saved-person row with an example count. Forget removes all of that person's examples from this workspace; independent backups remain unchanged.
- Retain the existing encrypted reference array and preview backup format; legacy single-reference previews remain readable. No plaintext face index or additional model download is introduced.

## v0.22.2 — Face-runtime notice acceptance patch

- Follow-up acceptance: check in an opt-in Windows native setup harness. Verify fresh public-model downloads, same-size cache corruption rejection/repair, binary IPC, partial-file cleanup and cache reuse after native restart. Runtime and release version unchanged.
- Clear unsaved name drafts on each scan so reordered groups cannot inherit another face's draft name. Validate restored workspace data before rendering it.
- Update the offline legal-assets test to reflect the newly packaged CPU face runtime and opt-in face model downloads. Keep full license text out of failure diffs.
- Synchronize package, Cargo, Tauri, UI and workflow labels after the stale assertion failed the local gate.

## v0.22.1 — Face-panel theme correction

- Correct dark-mode summary, consent, label and saved-name contrast found during visual acceptance. Wrap long names within the panel at narrow widths.

## v0.22.0 — Opt-in local face grouping (development)

- Add pinned YuNet/SFace face detection, alignment and 128-dimensional embeddings with a packaged CPU ONNX Runtime. Download and verify public weights only after setup is requested; no private image or query is sent to a remote inference service.
- Add current-gallery-page grouping, explicit consent, stop controls, user-provided named references and forget. Persist references only in unlocked encrypted workspaces and their preview backups; other detections/crops remain transient.
- Hash new imports and bind face reads to a SHA-verified, read-locked Windows source session. Reject substituted ZIPs even when directory metadata matches. Preserve legacy previews while requiring re-import before face analysis.
- Add synthetic privacy/grouping/geometry and native source/model integrity tests. Verify real model inference in Windows WebView2 with a public test image and inspect responsive light/dark controls.
- Full-library people indexing, manual group correction and accuracy calibration remain pending. See [local face implementation and acceptance](docs/LOCAL_FACES.md).

## v0.21.1 — Encrypted history storage foundation (development)

- Add independently encrypted history pages with atomic continuation checkpoints, per-page byte/record bounds, stale-writer rejection and cancellation. The importer and browsing views remain capped until the native reader and UI are integrated.
- Wrap a per-import data key inside the encrypted checkpoint. PIN/passphrase changes atomically rewrap it while preserving page ciphertext; failed rotations preserve the old credential and data.
- Authenticate archive generations in new snapshots. Preserve history for same-generation index saves, and clean it up atomically on archive replacement or owner deletion.
- Upgrade IndexedDB to schema 2 while retaining legacy snapshot decryption. New preview backups use format 2; old preview backups remain readable. Older executables cannot open the upgraded database or new backups. Paginated history backup/restore remains unimplemented.
- Add 13 synthetic transaction/security/migration tests and isolated real-browser verification. Fix an invalid synthetic profile color caught by the first TypeScript check, advancing the planned phase to patch v0.21.1.
- See [incremental history architecture and remaining integration](docs/INCREMENTAL_HISTORY.md). No personal fixtures, cloud inference or GitHub build was used for this milestone.

## v0.20.0 — Honest import limits and Messenger coverage (development)

- Stop decompressing category files once their post, account-data or message preview cap is reached. At the conversation cap, continue reading additional parts of already imported threads while skipping new threads.
- Prioritize first Messenger pages across conversations before later numbered parts of a long thread. Sort part numbers numerically for HTML and JSON, with directory order breaking ties. Posts and account-data files retain their existing within-category order.
- Create a conversation only when its first readable message or attachment is imported. Empty/unrecognized pages no longer consume conversation slots or inflate counts after the message cap.
- Explain skipped files separately by record caps, per-file size, shared file count, shared text bytes, and invalid JSON/encoding. All existing safety limits and full-directory validation remain enforced.
- Add fictional regressions covering both formats, continued merging at the conversation cap, message-page ordering, and accurate skip reasons. Full-history continuation and multipart ZIP support remain planned.

## v0.19.0 — Balanced bounded archive imports (development)

- Validate the complete ZIP directory, then alternate post, Messenger and account-data files before applying the shared 1,000-file / 48 MiB text budget. A large message section can no longer consume that budget before later post files receive a turn.
- Preserve ZIP order within each category, HTML/JSON adapters, all size and record limits, and read-only source handling. Imports remain partial previews rather than complete archive indexes.
- Add fictional regressions for JSON file-budget exhaustion, HTML byte-budget exhaustion, and unsafe paths beyond the file budget. No personal archives or content are included in fixtures.
- Full-history importing, multipart ZIP merging, and embedded-model acceptance remain future work.
## v0.18.2 — Integrated audit fixes and Windows build repair

- Combine the eight audit repairs from PRs #33–#40 on the v0.18.1 preview.
- Pin the Tauri JavaScript API, CLI, and Rust crate to their compatible 2.12 releases after a Windows build resolved mismatched minor versions.

## v0.18.1 — Photo search cancellation JSX fix (development patch)

- Repair a missing JSX closing brace in the photo comparison stop control caught by the initial v0.18.0 TypeScript CI gate.
- Keep all source ZIP, 4 MiB / 25 MP, profile isolation, and model approval rules unchanged.
- Re-run the complete frontend/fixture/model-compliance verification before native Windows build.


## v0.18.0 — Embedded photo similarity bridge (development)

- Add Universal Embedder image encoding to the existing, packaged-only MediaPipe adapter, so an approved local EmbeddingGemma 2 440M bundle can compare user queries with JPEG/PNG images in the same 768-dimensional space.
- Add a dedicated Rust `read_archive_ai_image` command that never extracts ZIP entries and rejects other media types, files over 4 MiB or images above 25 megapixels. Exact ZIP directory index and name must match.
- Reuse current family-profile ZIP inventory comparison before local AI photo inference. Bound embedded comparisons to 24 supported photos, examining at most 250 photo directory candidates; show progress and allow cancellation. No photo vectors are persisted.
- Preserve the existing eight-photo Ollama image fallback, ordinary keyword search, encrypted family text indexes, and local model licensing/approval gates.
- Add fictional tests for image dimension limits, native content type, local vector ranking, input caps, cancellation and malformed data.
- Real-model image quality, full-library indexed photo search, independent model/runtime hashes, air-gapped Windows setup and security acceptance remain **pending**.


## v0.17.1 — MediaPipe SDK option compatibility (development patch)

- Correct the initial TypeScript failure by removing an unsupported delegate property from the pinned MediaPipe Universal Embedder 1.2.2 TypeScript API.
- Defer CPU/GPU delegate selection until measured Windows WebView2 inference acceptance rather than treating documentation prose as verified SDK behavior.
- No unreviewed model assets are shipped, and the Ollama fallback remains unchanged.


## v0.17.0 — Staged embedded MediaPipe inference path (development)

- Add the Apache-2.0 MediaPipe Universal Embedder browser SDK, pinned to version 1.2.2, and a local-only EmbeddingGemma 2 440M text embedding adapter.
- Detect only an expected packaged manifest and in-app WASM/model asset locations. Prefer packaged text inference when the build is approved; otherwise retain the local Ollama search bridge and ordinary no-AI keyword search.
- Stage model and WASM files exclusively at **build time** after independent revision/SHA-256 pin review. Ordinary development builds clear stale AI assets and ship **without bundled weights**.
- Preserve encrypted per-profile index isolation; model revision includes the embedded SDK and model SHA to invalidate incompatible cached embeddings.
- Add synthetic manifest and approval-pin tests, security/packaging docs, and the future clean Windows no-Ollama acceptance gate.
- No approved weights, public Complete installer, real Windows bundled inference, or embedded image-vector pipeline yet.


## v0.16.0 — Air-gapped model-pack preflight (development)

- Introduce local .offlineai ZIP inspection without extraction, installation, inference or activation.
- Enforce an EmbeddingGemma 2 440M text/vision pack manifest, approved member layout, duplicate/path/symlink limits, decompression bounds and streamed SHA-256 checks.
- Add an explicit model-pack picker and inspection result to optional AI search, warning that self-declared hashes do not authenticate the pack's publisher.
- Native results always report publisherAuthenticated: false and readyToActivate: false. The separate local Ollama development bridge is unchanged.
- Add fictional ZIP tests for tampering, extra or unsafe members, and unsupported metadata; document publisher trust and air-gapped Windows runtime gates.
- Full Windows desktop and independent publisher/runtime acceptance remain pending.


## v0.15.1 — EmbeddingGemma 2 licensing and Windows native test repairs (development patch)

- Select Google DeepMind **EmbeddingGemma 2:440m**, released under **Apache License 2.0**, for the current text and photo embedding bridge. Retire the legacy EmbeddingGemma 1 + Moondream pairing from active development.
- Change image search from generative captions to shared-space text/image vector similarity using Ollama's multimodal embedding API.
- Fix the red Windows Rust test failure by replacing missing binary PNG test fixture files with deterministic, inline, fictional synthetic 2×2 PNG bytes.
- Add full model license, third-party notices, machine-readable asset manifest, compliance checks, and a staged air-gapped Complete installer plan. **No model weights/runtime are bundled yet.**
- Require independent checksum, dependency licenses, and actual Windows offline-install acceptance before distributing bundled model weights.


## v0.15.0 — Reconciled local search index on current family archive (development)

- Port the optional full-workspace text index from older PR #27 onto the v0.14.0 family/Messenger/photo/import code, without replacing newer features.
- Embed recognized posts, messages and account data into bounded overlapping 450-character chunks in 16-section batches. Support progress, stopping and session-only continuation.
- Encrypt saved indexes with the existing family snapshot key and revision-checked IndexedDB writes; keep ordinary session indexes in memory and rebuild when content or local model digest changes.
- Add explicit caps for index entry count/encoded size; reject malformed restored index metadata; validate source ZIP inventory before optional image search to reduce cross-profile mistakes.
- Keep keyword search available without local AI; add focused UI polish, search integration and encryption/source-isolation tests.
- Windows native and real-model performance/security acceptance remain pending.


## v0.14.0 — Verifiable family-profile storage and safer encrypted recovery (development)

- Profile creation and rename now verify local profile metadata persistence before updating the active library. Corrupted existing metadata is not silently overwritten.
- Encrypted backup restoration verifies and stages its owner mapping **before** committing ciphertext; recovery fails without changing encrypted storage if profile metadata is blocked.
- Profile deletion stages the updated catalog before the expected-revision IndexedDB deletion; rejected writes attempt to restore the previous catalog.
- Shared failure-compensation helper, storage read-back checks, and synthetic tests for blocked/silent writes, partial updates, invalid catalogs, owner mapping and failed vault transactions.
- The storage technologies cannot share an atomic transaction, so power loss between catalog and snapshot commits remains a documented limitation; hands-on Windows acceptance is still required.
- Carry forward the generated native 5,125-photo ZIP test and bounded indexed-image read from parallel PR #25, with additional fictional fixture generation in Windows CI.


## v0.13.0 — Reproducible unsigned Windows test builds (development)

- Add an opt-in GitHub Actions artifact for the unsigned Windows executable **only after successful full native builds**, including an independently generated SHA-256 checksum file.
- Retain preview artifacts for seven days, with no installer, release publication, signing or background updater.
- Keep the separate `[rust]` native fictional-import acceptance mode available without rebuilding the whole desktop executable.
- Document safe use with reproducible fictional HTML/JSON ZIP fixtures, exact checksum verification, Windows account isolation, error reporting and remaining security/release gates.
- Unsigned executable artifact and checksum were produced by [green Windows CI](https://github.com/MieleMadness/offline/actions/runs/43088969267); hands-on native UI acceptance remains pending.


## v0.12.0 — Full ZIP photograph discovery and guarded import (development)

- Add a bounded Rust photo-list API for the **complete ZIP directory**, not just the first 5,000 imported file entries, with server-side filename filtering, photo counts, 24-file response pages and conservative MIME-extension/size/path screening.
- Pass an exact ZIP directory index from each native photo-list result when reading an image; the reader confirms its filename, size and MIME before returning bytes. Inline social-post/media references retain their existing path-lookup safety handling.
- Support local gallery and full-size viewer navigation across page boundaries, with cancelled stale requests, retryable errors and accessible loading states.
- Keep all source ZIP paths in memory only, never extract, persist or upload media. Current image preview remains JPEG/PNG/GIF/WebP under 4 MiB. Large-library stress and codec security remain unverified.
- Restore the previously commented-out import operation guard found during review, avoiding overlapping import requests.
- Add synthetic Rust >5,000-image inventory tests, native response validation and large-offset pagination regression coverage. Windows verification and hands-on tests are pending.


## v0.11.0 — Bounded photo navigation and full-size viewer (development)

- Changed the Photographs gallery from cumulative Show More rendering to 24-image page navigation, capping mounted gallery images rather than holding every visited image.
- Added a full-size local ZIP photo viewer with previous/next arrows, keyboard Left/Right/Escape, focus trapping/restoration, a clear close action, photo count, file path and size details.
- Preserve the local, read-only JPEG/PNG/GIF/WebP image reader and 4 MiB/member limit; no background extraction or remote requests.
- Detect image decode errors and display Preview unavailable instead of a broken image.
- Added synthetic pagination and viewer-boundary tests. Manual keyboard, screen-reader, large-archive and Windows acceptance remain pending.


## v0.10.0 — Safer imports, coverage review and export-date compatibility (development)

- New import assessment detects empty/navigation-only ZIP previews before replacing current content. Media-only ZIPs are labeled as inventory previews, not decoded social histories.
- Add explicit side-by-side comparison before replacing an existing session or encrypted snapshot; saved-copy replacement requires typing REPLACE. Original ZIPs remain read-only and untouched.
- Saved preview replacement still uses AES-GCM and IndexedDB expected-revision checking. Cancel or failed import leaves the current preview intact.
- Import status now reports posts, messages, actual data records, media files, text-file counts and parser/skipped-file warnings.
- Normalize seconds, named millisecond fields, numeric timestamp strings and common explicit HTML date patterns; invalid/ambiguous dates remain unknown.
- Add synthetic import-health, date compatibility and archive replacement regression coverage. Native Windows and real-export acceptance remain pending.


## v0.9.0 — Explain and protect account data previews (development)

- Added readable, cautious explanations of exported advertising, searches, location, device/security, app, connections, engagement and account data categories.
- Added category-specific year filters, source-file provenance details and records shown in incremental groups of 50.
- Concealed sensitive search, location, security, off-platform and personal values and source paths by default in Your Data.
- Redacted these same sensitive records in global library search until explicitly revealed; search/category changes reset disclosure.
- Added synthetic tests for data year/source filtering, categorized sensitive records and safe display model metadata.
- Data remains in the active unlocked preview; display masking is not independent encryption or a substitute for a locked workspace. Manual UI and export acceptance remain outstanding.


## v0.8.0 — Messenger browsing and date filters (development)

- Added within-conversation search, year and attachment filters, participant selection and inclusive local start/end date filtering.
- Made older messages accessible in batches of 250 with scroll-position preservation when prepending history.
- Added synthetic tests for date boundaries, invalid date ranges, sender filtering, undated messages and owner-local pure filtering.
- Merged verified v0.7.2 photo preview fixes, maintaining the original ZIP safety bounds and native reader tests.
- Hands-on Messenger UI, real Facebook exports and large-history performance tests are still required.


## v0.7.2 — ZIP parser compatibility test correction

- Removed a brittle synthetic duplicate-member test that assumed the ZIP reader would expose both identical central-directory names. Its iterator behavior may collapse aliases, so the test could not reliably assert the media reader saw two candidates.
- Preserved the production duplicate-path check for archives that expose ambiguous entries. Added a mislabeled-image rejection to the regression suite and clarified this edge-case limitation in security notes.
- Synchronized the patch version after the v0.7.1 native test failure. Native Windows verification is requested again.


## v0.7.1 — Windows ZIP fixture test correction

- Fixed the synthetic duplicate-name ZIP test: the ZIP writer itself refuses duplicate names before the reader is invoked. The test now constructs a synthetic duplicate entry by rewriting its two ZIP directory headers; the reader's production duplicate-path guard remains unchanged.
- Advanced npm, Cargo, Tauri, on-screen and CI workflow versions consistently to v0.7.1 after the v0.7.0 Windows test failure.


## v0.7.0 — On-demand archive photo previews (development)

- Added Photographs gallery with lazy image display, search and bounded page batches.
- Native on-demand read-only ZIP image service for JPEG, PNG, GIF and WebP up to 4 MiB, with safety checks on names, signatures, size and duplicate entries.
- Recognized local image references in selected JSON/HTML post and Messenger export records, displaying them inline when available.
- Original ZIP connection is temporary, current-profile scoped and rechecked against the saved inventory after unlocking; photos are not included in encrypted backups.
- Added synthetic path, MIME, ZIP reader and reconnection tests. Full compatibility, codec security, native UI acceptance and video/HEIC remain pending.


## v0.6.0 — Family profile lifecycle (development)

- Added a dedicated family-management screen with accessible rename and removal actions.
- Profile renames preserve the immutable owner identity, keeping encrypted snapshots associated with their original key.
- Deleting a profile requires exact typed-name confirmation and acknowledges possible data loss. The saved encrypted snapshot is removed using an IndexedDB revision guard, then memory-only content and profile metadata are cleared. No other owner's records are changed, and original ZIP/portable backups remain untouched.
- Added synthetic tests for independent family identities, duplicate name validation and safe active-profile reassignment after deletion.
- The baseline v0.5.2 Windows compile and Rust/frontend tests passed; v0.6.0 native UI acceptance is pending.


## v0.5.2 — Windows compile correction

- Fixed an ambiguous Rust `by_ref` call in the portable backup reader found by the on-demand Windows compilation. The same bounded `Read::take` guard remains in place.
- Synchronized npm, Cargo, Tauri, on-screen and GitHub Actions version labels at 0.5.2. Native build and recovery acceptance are tracked separately.


## v0.5.1 — Encrypted backup and recovery (development)

- Export an unlocked encrypted profile snapshot into a portable .offlinevault file without decrypting social content for disk export. The native save operation is bounded and never overwrites a destination.
- Recover on a fresh family library or into an existing profile only when it has no saved copy. Validate the original secret, restored owner ID and archive structure before writing.
- Add synthetic tests for serialization, corruption, wrong secrets and owner binding, plus native backup file tests.
- Still pending: native Windows recovery acceptance, large backup stress tests, security review and full-media storage integration.


## v0.5.1 — Keyword search correction (development)

- Prevented a matching conversation title from returning every message as a false content match. Search yields individual matching messages, or one thread summary when only the title or participants match.
- Corrected synthetic search test expectations, kept results profile-scoped, and synchronized package, Cargo, Tauri, desktop and CI versions after the failed 0.5.0 fast test.

## v0.5.0 — Workspace PIN and local search preview

- Added a unified Search library screen with instant keyword lookup across a single unlocked profile’s imported posts, messages and data records. Date and section filters, provenance and bounded results work without Ollama.
- Moved optional local AI search into the Search library screen instead of showing it above every archive section.

- Set an 8–20 digit encryption PIN or change an unlocked workspace’s secret. Older passphrase snapshots remain readable.
- Search sampled text by meaning and selected ZIP images by visual content through a locally installed Ollama model. No model download occurs automatically.
- Real inference acceptance is pending. The installed model failed to load with synthetic input on this computer.


## v0.4.1 — Encrypted saved previews (development)

- Optional per-profile encrypted snapshot. Enrollment locks the preview immediately. Unlocking restores posts, conversations, account records and the ZIP inventory. Switching owners unmounts the unlocked view.
- Hold the import owner from file selection through completion. A replacement commits to local storage before the new preview is displayed.
- Read UTF-8 JSON with a byte-order mark and HTML machine-readable timestamps in supported layouts.
- The initial 0.4.0 local test run failed on a raw ArrayBuffer comparison. The 0.4.1 test compares ciphertext bytes and checks rejection of the wrong owner, wrong password and altered ciphertext.

Local Windows verification passed 14 frontend tests and 14 Rust tests, the production frontend bundle, and a native debug executable with packaged assets. Three synthetic profiles exercised HTML, JSON and mixed imports. The encrypted snapshot required the passphrase after manual lock, switching and process restart. No installer or security audit is included.

## v0.3.0 — Native-verified family and HTML/JSON preview

- Introduced family profile names, selectable accent avatars and a visible profile switcher.
- Assigned each in-memory ZIP preview to an explicit family profile; separated content on switching.
- Added a read-only, non-executing HTML adapter for commonly exported post, Messenger and data page structures.
- Routed bounded HTML and JSON file reads to the same social archive UI model.
- Added a format-aware import summary displaying HTML/JSON scans, skipped files and limitations.
- Added synthetic Rust HTML-only, mixed JSON/HTML and HTML message/post tests, plus TypeScript profile validation tests.
- Added a brand guide, family access/privacy specification, format compatibility plan and phased roadmap through 1.0.
- Synced package, Tauri, Rust and CI labels at 0.3.0. Full Windows verification is on demand.

**Known limits:** Profiles are organizational, not password locks; content is in memory and resets on exit. HTML parser only recognizes selected layouts; imported HTML is never executed. No actual media previews, persistent family vault, broad format compatibility, or release installer. Frontend checks, Rust tests and Windows compilation passed on PR #8.

## v0.2.0 — Verified technical baseline

- Chronological social-media-style timeline and posts filter.
- Messenger-style inbox and dated messages with participant names.
- "Your Data" category explorer from supported JSON records.
- Read-only bounded native JSON import and file provenance.
- Fast frontend PR checks, opt-in Windows CI, local PowerShell verifier.
- GitHub frontend and Windows native checks passed before merge; no public installer.

## v0.1.0 — Verified initial desktop baseline

- Tauri desktop ZIP inspector with read-only metadata scanning.
- Source file categories, counts, filename browsing and basic tests.
- Imported UI/UX Pro Max, Impeccable and Emil design skills; created project rules.
