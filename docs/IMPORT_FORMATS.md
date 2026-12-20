# Importing Facebook HTML and JSON exports

## Additional layouts

The 0.53.0 preview and new saved imports share these rules. Coverage is based on fictional ZIPs.

| Source | Recognized variation | Limits |
| --- | --- | --- |
| Posts | Top-level `posts` and `your_posts` files, including numeric suffixes, in JSON, HTML or HTM | HTML still requires recognized cards. JSON adds `posts_v1`, `your_posts_v2` and `status_updates_v2` arrays. Earlier keys take priority. |
| Messenger | `message.json` or `messages.json` under a messages directory, alongside numbered parts | The folder identifies the thread. Accept `messages_v2` as a fallback and string or named participants. |
| JSON dates | RFC 3339 with T and explicit offset or Z in `timestamp` or `creation_timestamp` | Keep ambiguous dates unknown. Numeric seconds and milliseconds remain supported. |

Version 0.54.0 also reads section or list-item cards marked `_a6-g` in documents with no original div/article cards. Day-first English month names, minute-precision ISO times and numeric Unix seconds in `data-utime` on recognized time elements are accepted. Dates without a time zone remain approximate. Files with no readable post or message entries are counted separately from files that could not be opened. Empty exports can trigger the same warning as an unfamiliar structure.

Version 3 cursors select the expanded layouts. Version 2 checkpoints retain their file order, document mapping and array selection. Both use the same record identity contract. Older apps cannot resume version 3 checkpoints. Already saved pages are never reinterpreted. Use a fresh profile to compare an earlier import. Combining separate ZIPs is still planned.

## Post engagement and account activity

Offline displays the numbers the archive provides. Support is tested on fictional exports. An individual export may omit every audience counter.

| Dashboard measurement | Accepted top-level JSON post fields |
| --- | --- |
| Views | `view_count`, `views_count`, `views` |
| Likes | `like_count`, `likes_count`, `likes` |
| Comments | `comment_count`, `comments_count`, `comments` |
| Shares | `share_count`, `shares_count`, `shares` |
| Reactions | `reaction_count`, `reactions_count`, `reactions` |

Only explicit nonnegative, safe integers on recognized posts qualify. A reported zero counts toward coverage. Conflicting numeric aliases, arrays, strings, HTML text, viewing history and attachment metadata cannot supply totals. The dashboard shows the sum and maximum for each available measurement alongside its reporting denominator. The date on the maximum is the post date, with the latest dated post winning a tie. Likes can overlap reactions. Repeated posts can increase totals. These figures cannot establish unique viewers, reach or an engagement rate.

**Account interactions** summarizes records in the reactions and comments category separately. A single structured `data[0].reaction.reaction` field can identify a LIKE or another supported reaction. A nonempty `data[0].comment.comment` can identify a comment. Remaining readable category records are unclassified. This breakdown does not establish who received an interaction.

**Existing archives** retain their previous content. Optional counters are captured when each record is imported. Earlier previews and already saved batches remain unchanged, including when an interrupted import resumes. Use a separate profile to test a fresh import without replacing an existing library. The dashboard reports the current source only and identifies partial history imports.

## v0.29.0 — Text fidelity in recognized HTML cards

The inert HTML adapter combines sibling `._a6-p` body blocks in document order, preserving inline word boundaries, explicit line breaks and paragraph boundaries. Nested matching bodies are included once. Posts, messages and account-data details share this extraction; each complete body retains the existing 8,000-character budget and truncation marker. Script, style, template, frame and object subtrees are not extracted as body text. This is structural text extraction, not a browser rendering/CSS visibility engine; unsupported layouts and localized dates remain limitations.

Only new imports receive the fix. Re-import the original, unchanged ZIP and use the existing explicit replacement flow to recover text missing from an older saved preview. The app does not silently rewrite saved encrypted data or merge imports.

Meta's Export/Download Your Information options include **HTML** and **JSON**. Their contents vary with account, selected categories, date range, media quality, export date and ongoing platform changes. The same app views must work for supported data from either format.

## Sources and evidence
- Meta's data portability documentation describes HTML ZIP files with an `index.html` and folders/media, versus machine-readable JSON: https://about.fb.com/wp-content/uploads/2020/08/Facebook-Comments-to-FTC-on-Data-Portability.pdf
- Meta describes centralized Accounts Center and profile-specific exports: https://about.fb.com/news/2023/10/manage-your-information-across-apps/

## Ingestion pipeline
`ZIP(s) / extracted folder → read-only source validation → format detection → format-specific adapter → canonical records with provenance → per-profile index → UI`

Every record carries `profile_id`, `import_id`, `source_path`, source format, optional timestamp, and parsing confidence/limitation. The UI may show a partial preview with explicit omitted counts.

### Supported format signatures
| Container | Detection | Adapter |
| --- | --- | --- |
| Facebook JSON ZIP | `.json` files and recognized directory/metadata patterns | Rust JSON parser with strict read/decompression budgets |
| Facebook HTML ZIP | `index.html` plus HTML category/message/post files | Rust *non-executing* DOM parser and per-export-version selectors |
| Mixed ZIP | Both JSON and HTML members | Scan both formats; matching content can appear twice until reconciliation ships |
| Extracted folder | `index.html`/JSON structure; recursively scanned under approved root | Future support with symlink/path safeguards |
| Multipart ZIP | same profile, multiple ZIPs/parts | Future batch import with hashing, dedupe and provenance |

The format dropdown should be **Auto detect** by default, with an override only for advanced troubleshooting. Do not insist users choose JSON when they already have HTML.

v0.4.1 accepts a leading UTF-8 BOM in JSON and reads machine-readable HTML time attributes before localized text on the same element. A synthetic archived-thread fixture combines one JSON and one HTML part with the same sender and timestamp.

### Canonical data types
1. `Post`: author, timestamp, caption/body, media references, reactions/comments when present, original source path.
2. `Media`: type, URI inside export, album association, timestamps and descriptive metadata.
3. `Conversation`: title, participant names, export thread identifier, message source parts.
4. `Message`: sender, timestamp, body, attachment refs and supported reactions.
5. `AccountDataRecord`: category, title, value/description, timestamp, source provenance and sensitivity tier.
6. `ImportReport`: parsed/skipped/error count, missing categories, selected format, export date-range scope when known.

### HTML parsing safety
- **Never** render exported HTML as live HTML in the Tauri WebView, never run scripts or open external URLs automatically.
- Parse as text/DOM on the native side; use allowlisted nodes/fields and show escaped text through React.
- Parse dates conservatively with locale/format provenance. Ambiguous dates stay unknown rather than assigning a fabricated timestamp.
- Ignore HTML event handlers, scripts, remote images and embedded code.
- Resolve image/video references only within validated archive paths and size/mime limits.

### JSON parsing safety
- Defensive schema adapters per category/version, no assumption that one key exists in all exports.
- Cap data decompression and parsing; use streaming/SQLite for large datasets in later phases.
- Handle UTF-8, JSON strings and legacy Facebook encoding quirks with regression fixtures.
- Synthetic test bundles for Facebook posts, Messenger multi-part files, friends, searches, advertising, login and off-platform activity.

### Honest support levels
- **Detected:** format and sections recognized, no content promised.
- **Preview:** selected posts/messages/data records parsed; limitations displayed.
- **Supported:** representative fixtures and real-world schema variants tested for that category, accessible UI and provenance.
- **Not supported:** categorized/skipped with clear explanation and link to file inventory.

**Initial 0.2.0 status:** JSON preview only. **0.3.0 target:** first HTML post/message/data adapter, common import report, and profile-specific ownership; no claim of universal HTML/JSON compatibility until test matrix passes.


## iPhone photo previews

Reconnect the ZIP to browse compatible .heic and .heif photos. Saved posts and messages keep the paths recorded at import. New imports also retain HEIC photo links. Windows needs local HEIF and HEVC support. A missing codec or damaged file leaves the original in the ZIP and other photos remain usable.

The reader accepts HEVC stills marked heic or heix, including mif1 with either compatible brand. Each HEIC or HEIF source must fit within 16 MiB, 50 megapixels and 16,384 pixels per side. This includes 6048 × 8064 images within the byte limit. The Windows decoder requests orientation and sRGB conversion. The JPEG preview has a maximum long edge of 512 pixels on cards and 4,096 pixels in the viewer. A JPEG over 4 MiB is rejected. The app does not export that JPEG or use it for face matching or image search. Offline applies EXIF orientation values 1–8 to the main HEIC frame when there is no primary HEIC rotation or reflection property. The container takes priority to prevent double rotation. Transformed and recognized HDR sources use the main frame for both card and viewer.

**HDR source · SDR preview** identifies a standard-range JPEG generated by Windows. Offline checks the primary nclx transfer code for PQ or HLG and recognizes the tmap compatibility brand and Apple HDR gain-map marker. Metadata recognition is best effort. The preview does not reproduce HDR luminance, guarantee color accuracy or play animation. The source stays unchanged.

Each verified ZIP connection can keep up to 128 HEIC or HEIF thumbnails, with at most 8 MiB of encoded image data. The cache favors recently viewed thumbnails and expires with the connection. Viewer images bypass this cache. Visible cards take priority over queued offscreen work. For HEIC/HEIF the app tries a bounded JPEG from the EXIF thumbnail directory or Windows thumbnail stream before decoding the main image. The candidate must match the primary aspect and orientation and measure 160–512 pixels on the long edge. The full viewer always requests the main image. Files without usable thumbnails can still take several seconds.

### Possible Live Photos

**Live Photo** indicates a shared Apple identifier. Open the still and select **Play Live Photo**. Offline reads a UUID from Apple MakerNote tag 17 in JPEG APP1 or a single in-file HEIF Exif extent. It compares this with the QuickTime content identifier in MOV movie metadata. The MOV can be in another folder and have a different name. Duplicate MOV identifiers in the inspected set suppress the match. If a valid photo identifier has no unique match, Offline does not guess by name.

The first tagged photo builds an in-memory lookup for that connection. For oversized ZIP directories, the open gallery keeps validated MOV positions for up to 16,384 clips within a 2 MiB movie-name budget. A complete set lets Offline check identifiers directly in ZIP order. If the set is incomplete, Offline uses its ordinary ZIP metadata scan to avoid losing competing matches. The scan considers up to 16,384 safe MOV entries in ZIP order, with 16 MiB for headers and movie metadata and a 512 KiB limit on individual movie boxes. The scanner skips unrelated track tables and reads identifiers from QuickTime metadata. If matching paths fill the 2 MiB name cache, additional matches can be resolved by ZIP entry number. Stored clips allow seeking. For compressed entries the scan inflates up to 8 MiB per clip and 32 MiB in total. A later metadata box, unsupported metadata layout or stripped identifier may prevent matching. Both originals remain independently accessible.

Without a readable photo identifier, look for **Possible Live Photo** on gallery or album cards. Select **Play matching video** in the viewer. Playback pauses the slideshow. Close the video to return to the still. The reader looks for one nonempty MOV up to 4 GiB beside a JPEG, HEIC or HEIF still with exactly the same filename stem. Extension case can vary. More than one matching MOV suppresses the suggestion. Filenames alone cannot verify an Apple asset identifier. The photo and video stay separate, and the video must pass the usual container and decoder checks.

## Local video and albums

Open **Photos & videos** with a verified ZIP connection. Video names come from the ZIP directory even beyond the saved 5,000 paths. The player receives an in-memory blob for clips up to 64 MiB and a temporary app-only address for larger clips. MP4, M4V, MOV, 3GP and 3GPP need a recognized file type box and movie and data boxes. The reader accepts additional camera and phone brands including XAVC, CAEP, M4VH, M4VP and 3gp4 through 3gp9. Both ordinary and extended-size file type boxes are checked. These identifiers describe the container. H.264 is the tested video codec for these files. Older phone codecs can still fail to play. WebM needs an EBML header identifying WebM and a segment marker. These checks reject obvious mismatches. Windows still has to decode the tracks. The maximum video size is 4 GiB uncompressed. AVI, audio-only playback and network URLs are outside this feature.

Large clips require an unencrypted stored or DEFLATE member. The local protocol uses an opaque, single-player ID and the active profile’s verified file handle. It opens no network listener. Responses carry a fixed video type, disable caching and return at most 1 MiB per request. The reader checks member bounds and container headers, reads in blocks of up to 64 KiB and keeps at most one recent decompressed range per active stream. The operating system and video decoder maintain their own buffers.

Stored entries support direct seeks. A compressed entry may need to inflate intervening data to find an MP4 movie box, reach a later frame or rewind. The ZIP checksum is checked when reading the complete payload sequentially. A partial read cannot establish the checksum of skipped bytes. Closing the player, replacing the stream, disconnecting the ZIP or resetting the workspace invalidates the address.

The album reader checks JSON, HTML and HTM files with an album path segment or filename stem of `album`, `albums`, `photo_albums`, `your_albums` or `your_photo_albums`. It also accepts `photo_album`, `video_albums` and numeric suffixes such as `photo_albums_2.json`. For example, `photos_and_videos/album/0.json` may contain a single album with a name and photos. JSON accepts arrays or collections under `albums`, `albums_v1`, `albums_v2`, `photo_albums` or `your_photo_albums`. An entry may wrap the record in `album`. A nonempty name, title or `album_name` is required. The reader checks photos, videos, media, items, photos_v2 and videos_v2 for strings, URI objects or nested media, photo or video URI objects. Both album and item collections may wrap their arrays in `data`. JSON paths start at the ZIP root unless explicitly relative. HTML uses the first nonempty h1, falling back to h2 then page title, and document-relative image, video and child source references. Offline parses the markup as data. It never opens exported pages.

Each album lists a path once. Matching titles stay separate. Missing, unsafe, unsupported and oversized references contribute to the unavailable count. Preview errors can still occur when opening files. JPEG, PNG, GIF and WebP support up to 4 MiB and 25 megapixels. HEIC and HEIF allow up to 16 MiB and 50 megapixels. Directory listings can only check file size before reading. A damaged or oversized image header prevents decoding when opened. Cards show still thumbnails up to 512 pixels on the long edge. A folder name alone never creates an album.

Scanning stops at 512 candidate files, 4 MiB per document, 32 MiB combined and 512 recognized albums. Video listing and album parsing each have a budget of 20,000 references and 4 MiB of path data. A partial result is labeled. Media bytes and album listings live only in the active session. Saved records can contain media paths. Older imports need no migration to use the connected gallery, though their inline links remain unchanged.


## v0.10.0 — Import confidence and replacement safety

- Read-only scanning distinguishes useful decoded records from a ZIP containing only navigational HTML, empty JSON or unrecognized files. No-content ZIPs are rejected without replacing an existing preview.
- Media-only ZIPs are permitted as an inventory preview, with a clear limitation: posts, messages and account records were not decoded. This is not an assertion that all media binaries can be displayed.
- Import coverage includes post/message/record counts, media inventory, text-file counts and skipped parsing warnings. Unsupported records and partial archives must never be presented as complete Facebook history.
- When a profile already has an archive, newly parsed data is staged in memory. The user must explicitly choose to replace the existing preview, and an encrypted saved copy requires typing REPLACE. This does not merge multiple ZIP exports.
- Timestamp adapters accept valid Unix seconds, explicitly named millisecond timestamps, unambiguous 13-digit numeric millisecond values and numeric strings. Common explicit English HTML timestamps are supported. Invalid or ambiguous dates remain unknown. Any local date without a timezone is currently interpreted as UTC for approximate sorting, documented as a limitation.


## Reproducible synthetic acceptance archives

Offline tracks a privacy-safe Python standard-library generator and tests for fictional Facebook-style JSON, HTML, multipart Messenger, media-only, navigation-only, malformed JSON and mixed timestamp cases. See [Synthetic test archives](SYNTHETIC_FIXTURES.md). These fixtures exercise known parser paths but cannot establish universal compatibility with real Meta export formats.


## v0.12.0 — Full ZIP photograph directory (read-only)

The saved import report still contains at most 5,000 file records, while its section totals reflect the inspected ZIP. With the original ZIP connected, the Photos & videos page uses a separate on-demand native command to scan **all** eligible ZIP member names, up to the existing 250,000-entry ZIP limit. A bounded response returns at most 24 JPEG/PNG/GIF/WebP candidate image filenames per UI page, including those beyond the saved 5,000-record inventory. Search filters ZIP-contained image paths; it never fetches remote media or writes thumbnails.

The page's ZIP-directory index is checked against the selected member name when bytes are opened. Images above 4 MiB and unsupported formats are excluded, while inline post/message images without a directory index use conservative member-name lookup. The scan is metadata-only and repeated for each page request; it is **not** a persisted full-file index or a guarantee of fast performance on very large archives. When no original ZIP is connected, only saved inventory images are shown.
