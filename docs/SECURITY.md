# Offline security boundaries — development

## v0.35.0 — Workspace operation cancellation

Workspace actions now have an owner-local operation lease. Lock/unmount aborts the lease; checks after asynchronous boundaries prevent stale unlock/import/save results from reopening content or changing another active operation's state. Callbacks retained from before lock or archive replacement cannot begin new work. Lock preview remains available while work/credential entry is pending; Cancel unlock invalidates an outstanding attempt.

Snapshot writes accept an abort signal and cancel their complete IndexedDB transaction, including replacement history cleanup. Credential rotation and backups use the same lease signal through their existing transactional guards. A committed transaction cannot be rolled back by a later lock; the UI reloads the actual saved revision before another unlock. An unlock also checks its expected saved revision before deriving a key.

Web Crypto key derivation/encryption and legacy native preview calls already dispatched may finish in memory; their cancelled results cannot publish UI state or dispatch later writes. A native encrypted backup write already dispatched may finish. This does not provide OS process/memory isolation, protect unencrypted original ZIPs, or make the profile selector an authentication mechanism. Saved content still requires its owner-bound AES-GCM key. Full-history controls remain unwired; future code must explicitly own and abort its coordinator signal.

## Current version v0.4.1
Offline is an offline-first Windows app that opens user-owned ZIP exports read-only. It never requests Facebook credentials or intentionally sends archive contents to any server. **Do not put private exports in Git, GitHub Actions, automated logs or screenshots.**

### Input parsing
- Rust ZIP inspection rejects traversal/absolute/control-character names. Source ZIP is never extracted or modified.
- JSON data is decoded and normalized using bounded byte limits.
- HTML data is parsed as inert DOM/text by native Rust; raw exported HTML is never embedded in the WebView or executed, and imported images/remote URLs are not loaded.
- Imported strings are rendered by React as escaped text, not `dangerouslySetInnerHTML`.
- Candidate file cap 1,000; max file 4 MiB; aggregate text bytes 48 MiB; capped records and messages. Malformed or unsupported files should be reported, not silently invented.
- Current HTML parsing handles selected layouts and UTF-8 encoding only. Expand fixtures before claiming broad support.

### Saved previews

Ordinary session previews remain accessible through the picker. Saving an encrypted copy is opt-in. The WebView stores one authenticated ciphertext per profile in IndexedDB. Web Crypto derives a non-exportable AES-256-GCM key using PBKDF2-HMAC-SHA-256 (600,000 iterations, fresh 128-bit salt per enrollment). Every write uses a fresh 96-bit nonce. Associated data binds the database format and profile ID. The encrypted payload includes the ZIP inventory, social records and import diagnostics. Replacing a snapshot checks its previous revision in the same write transaction.

The app keeps the decrypted preview and key in the active profile component. Switching, locking or closing drops those references. JavaScript and OS-managed memory cannot guarantee erasure. Shared Windows accounts, administrators, malware, crash dumps and a person at an already-unlocked desktop remain outside this boundary. Original ZIPs, visible profile names, snapshot sizes and the existence of a snapshot remain observable. The app does not escrow passwords. Retain original ZIPs outside the app and protect them with Windows file permissions. Browser data loss can destroy the saved copy.

### Before general availability
- Use a reviewed per-profile storage/key management design with authenticated encryption and secure per-profile unlocking (or OS-account separation).
- Test leakage of messages, search, thumbnails, temporary files, logs and backups between profiles.
- Have explicit owner approval for sharing. Never automatically share messages, searches, device security, precise locations or ads data.
- Explain recovery implications of lost keys. Original externally owned ZIP archives are not silently deleted when a profile is removed.

### Additional gates
- Extend HTML/JSON schema-variant fixtures and Unicode/date handling.
- Defend against decompression bombs, unexpected MIME, symlinks/extracted folders (when supported), and HTML/resource injection.
- Test large archives, cancellation, corruption and partial progress without hangs.
- Perform manual Windows UI/accessibility checks before releasing installer, and choose code signing/reproducible dependency lockfiles.

## v0.5.0 additions

A PIN derives the encryption key using the existing KDF. PINs have less entropy than long passphrases and can be guessed offline by someone who copies a snapshot. The enrollment UI requires 8–20 digits. UI attempt throttling would not prevent offline guessing.

Local AI requests send selected content to the installed Ollama service on loopback. Read [the search boundary](LOCAL_AI_SEARCH.md) before enabling it for private data.


## Portable encrypted backup (v0.5.1 development)

Unlocked users can copy the already AES-256-GCM encrypted IndexedDB snapshot into a local .offlinevault file. The JSON envelope contains visible profile name, accent, ID and ciphertext length; actual social content stays encrypted using the existing PIN/passphrase-derived key and owner-specific authenticated data. Import verifies decryption and basic schema before creating the saved snapshot; existing saved copies cannot be overwritten. Native backup IO caps files at 128 MiB and uses no-overwrite hard-link finalization.

Threat limits: A copied backup can be attacked offline, especially when protected by an 8-digit PIN. Backup files do not authenticate all visible metadata. Original Facebook ZIP and media files are not included. This is an early recovery mechanism, not a third-party-audited secure backup solution. Filesystems lacking hard-link support may reject backup writes. Never commit backup files to Git.


## v0.7.0 — Read-only image preview boundaries

The app may read image bytes on demand from a user-selected ZIP via local Tauri IPC. No archive member is extracted or written to disk. The reader enforces relative member names, unique ZIP paths, a 250,000-entry directory cap and uncompressed image caps of 4 MiB for standard previews and 16 MiB for HEIC/HEIF. HEIC input allows up to 50 MP, with one active conversion and a 4 MiB JPEG output cap. Only thumbnail responses from that verified connection are reused. Indexed and inline lookups have separate cache keys. JPEG, PNG, GIF and WebP undergo basic magic-signature checking. HEIC and HEIF stills require a recognized file type box and use the Windows HEIF decoder with an in-memory stream. The app checks reported dimensions before requesting a pixel frame, serializes conversions and checks the resulting JPEG before IPC. The Windows codec parses the container before dimensions are available and remains a trusted dependency. These checks do not bound all internal codec allocations. SVG, HTML, web URLs, video and executable resources cannot be rendered as images. This basic filter is not a full decoder or malware scanner; image decompression bombs and native codec vulnerabilities require further assessment.

Import returns the preview and a separate, unpredictable media token. Only the preview, including its SHA-256 digest, can enter a snapshot. The active profile holds the token in memory. Reconnect hashes the entire selected ZIP against this digest using the same read-only Windows handle that serves media. This verifies byte identity with the original import. It cannot prove publisher identity or protect against a compromised renderer or operating system.

A replacement stays separate until confirmed. Rejection closes the candidate. Lock, owner switch and renderer reload revoke the session. A queued read checks revocation again under the file lock. A running read can finish, but its result is discarded on revocation. Sessions are capped at four. No archive bytes, filesystem paths or tokens belong in backups or test logs.


### ZIP duplicate-member qualification (v0.7.2)

The image reader rejects multiple matching names **when the ZIP library exposes them as distinct entries**. The library may resolve or collapse ambiguous duplicate-name members before the reader's scan; the current reader does not independently parse the raw central directory. This edge case requires separate ZIP parser acceptance and should not be advertised as comprehensive duplicate-directory protection.


## v0.9.0: Sensitive account-data display controls

The Your Data panel conceals names, details and source paths by default for data categories classified as searches, locations, security, connected-app/off-platform activity and personal account details. The global Search library also conceals the corresponding data result titles, snippets and paths until the user explicitly reveals them. Reveal state clears on search or category changes. These are UI display controls, **not an encryption boundary**: parsed data still exists in the unlocked workspace memory. Messages, posts and optional opt-in local model inference may show sensitive content. Do not claim that a masked category hides all private data within Offline; lock a saved profile to protect access, and avoid sharing an unlocked screen.


## v0.10.0 — Non-destructive import and source coverage safeguards

A native ZIP can pass filename and UTF-8 checks yet decode no useful social content. The frontend now refuses to replace a preview when the new archive contains no readable records and no media inventory. A previously present preview is staged for explicit review, and an encrypted snapshot cannot be replaced without an extra typed confirmation. Snapshot updates use owner-specific authenticated ciphertext and expected-revision IndexedDB transactions; original ZIP files are never changed. The confirmation is a user-experience protection against accidental data loss, not a security boundary against another person with access to the unlocked Windows session. Media-only exports are honestly labeled as inventory. Full native acceptance, integrity verification and storage-failure tests remain necessary.


## v0.11.0 — Full-screen viewer and photo memory lifecycle

Photo pages now render at most 24 gallery image components at once; changing pages unmounts previous image components and releases their React-held base64/data URLs. The full-screen viewer renders only the currently selected image. This reduces unbounded gallery memory retention but is not a formal process-wide memory limit or a native-thumbnail decoding pipeline. The ZIP path stays in the active profile's mounted Library session and disconnects on lock/profile switch. Viewer keyboard Escape, arrow navigation and focus management are local UI operations. Unsupported image decodes show a fallback; image parser/codec security remains an external review item.


## v0.12.0 — Bounded complete-ZIP photo directory and source binding

The native photo-list command reads only ZIP directory metadata from a user-selected local file, within 250,000 ZIP entries, limiting output to 1–100 photos (the UI requests 24), search text to 256 UTF-8 bytes and eligible MIME extensions to JPEG/PNG/GIF/WebP. It excludes candidates above 4 MiB and rejects unsafe/ambiguous photo paths when the ZIP library exposes them. It never extracts image bytes, uploads content or writes a persistent index.

The list includes exact ZIP directory indices to avoid a repeated linear filename scan for every gallery photo. The image reader verifies the index still identifies the requested filename, validates size and basic MIME signatures, then bounds the read. Inline post/message image paths retain the conservative full-scan lookup. These checks supplement the verified file handle. The library does not independently authenticate duplicate central-directory entries. Opening each image still reparses ZIP metadata; benchmark real-world large archives before v1.0. A disconnected profile can only show photos from its saved, bounded first-5,000-file inventory.

The v0.12.0 review also restored the active import operation guard, protecting against overlapping local imports. This is a user-experience/race prevention step, not a privilege boundary.


## v0.14.0 — Verified family profile catalog writes

The local family profile catalog contains owner IDs and labels, not decrypted social records. Before creating/renaming a profile or writing/deleting its IndexedDB encrypted snapshot, Offline now validates the catalog can be updated and read back from localStorage. The update detects blocked or silent writes, refuses to overwrite corrupt existing catalogs and attempts to restore the prior catalog if one of its two localStorage keys fails to update. Recovery binds imported ciphertext to a verified owner identity **before** committing the snapshot. A rejected IndexedDB transaction attempts to roll the catalog back. These safeguards mitigate orphaned encrypted snapshots when localStorage is unavailable.

**Not atomic:** localStorage and IndexedDB cannot participate in a shared commit. An app crash or power loss between the two independent writes may still leave an owner entry without a snapshot, or an encrypted snapshot missing from the list. Each saved snapshot therefore has a plain-text repair row in IndexedDB with the profile ID, name, color and creation time. These are the same fields as the profile list. At startup Offline uses the row to list the profile again without changing its ciphertext. Deleting a profile first replaces the row with the revision to delete, so startup finishes an interrupted deletion instead of listing the profile. Snapshots from earlier versions get a row once they are listed at startup. Without a row, a snapshot returns under a neutral name only when the whole list is missing. If a list exists without it, the profile stays hidden, because an interrupted deletion leaves the same state. The user's original ZIP and independently saved `.offlinevault` files are essential for disaster recovery. A corrupt catalog should not be auto-reset without a dedicated owner recovery workflow. User interface testing, disk quota checks and independent storage failure analysis remain release blockers.


## v0.15.0 — Optional full-workspace local AI index

AI indexing is user-initiated after unlocking one family profile. Text input from recognized posts, conversations and data records is sent **only** to the locally configured Ollama loopback service (`127.0.0.1:11434`; native HTTP client disables proxies/redirects). Only model-file downloads are network dependent, and those require an explicit user action. Offline does not silently upload private exported records to a cloud service; Ollama's process and logs remain part of the trusted local computing environment.

A model/content-digest-bound vector cache is kept in memory for ordinary session profiles or inside owner-bound AES-256-GCM ciphertext for encrypted saved previews. Persisted index writes use the existing snapshot revision check. Stored vectors are limited to 20,000 sections and 48 MiB encoded data, and malformed optional index data is rejected during backup recovery. Unlocking a saved profile ignores a malformed index in memory, asks for a rebuild and leaves the stored ciphertext unchanged until the next save. Creating a backup in that state first saves the profile without the malformed index, because recovery would refuse it. The user must **unlock** to search, and switching/locking destroys component references (not guaranteed OS memory erasure). The index may contain sensitive messages/account information, and the optional AI results may display those excerpts to a person viewing an unlocked screen.

Both image search providers use the same verified source as the gallery. The local Ollama fallback checks that the connection is still live before each image request. Already dispatched model calls can finish. Real inference, model provenance, decoder behavior and large-index performance require separate acceptance.


## v0.15.1 — EmbeddingGemma 2 and model provenance

The active local AI development model is Google DeepMind **EmbeddingGemma 2:440m** under Apache License 2.0, used for both textual and JPEG/PNG visual vector similarity instead of the earlier EmbeddingGemma 1 / Moondream development pairing. This is a **local Ollama bridge**, not yet an embedded or independently verified offline runtime; model downloads use an explicit user action. A future air-gapped Complete installer must bundle immutable, hash-verified weights, a license-reviewed native runtime and legally required attribution without querying the Internet. Model artifacts and private exports are excluded from this public repository. See `THIRD_PARTY_NOTICES.md` and `docs/AI_MODEL_DISTRIBUTION.md`.


## v0.16.0 — Model-pack trust boundary

Model-pack preflight reads an explicit .offlineai ZIP read-only and hashes assets in bounded buffers without extraction or execution. It rejects unsafe member names, symlinks, duplicate or undeclared members, excessive sizes/compression and self-declared checksum mismatches. **A self-declared SHA-256 manifest is not a publisher signature.** The command always returns publisherAuthenticated:false and readyToActivate:false; the application must never load such assets until a release independently pins their expected hashes or validates a genuine publisher signature. No user archive content or local keys are involved.


## v0.17.0 — Build-time model trust boundary

The optional in-app MediaPipe runtime only accepts same-origin assets generated by a reviewed release build; the app has no remote AI model URL. A build with `OFFLINE_COMPLETE_AI=1` **fails closed** without a separately committed upstream revision and pinned model SHA-256, rather than trusting self-declared ZIP checksums. The normal unsigned build deletes previously staged AI weights and WASM assets before packaging. The Tauri CSP allows `'wasm-unsafe-eval'` in `script-src` for the local WASM runtime but **not** `'unsafe-eval'` for JavaScript, and `connect-src` remains self plus Tauri IPC/dev loopback. A staged manifest is not an operating-system tamper defense; code signing, asset integrity and actual Windows runtime audit remain required.


### v0.17.1 SDK compatibility note

The MediaPipe Universal Embedder 1.2.2 published JavaScript API rejected the documented `baseOptions.delegate` option at TypeScript check. It was removed rather than forced through an unsafe cast. The effective GPU/CPU backend and fallback behavior remain unverified until live Windows WebView2 tests.


## v0.18.0 — Local photo embedding inputs

The embedded vision path uses the active media token. Native `read_archive_ai_image` reads a single exact ZIP member/index without extraction, then requires JPEG or PNG, at most 4 MiB uncompressed bytes and at most 25 million reported pixels via `imagesize` header parsing. Offline excludes GIF, WebP and unsupported formats. In v0.38.0 the packaged model keeps image bytes transient and can save up to 24 derived vectors or skip markers inside the encrypted snapshot. These vectors may reveal sensitive content. Treat them like the source records. The session-only path keeps vectors in memory. Pause can finish the current photo. Lock and profile changes invalidate pending work. In-process decoders and model libraries still require security review.

## v0.22.2 local face candidates

Face analysis is opt-in and requires an unlocked encrypted workspace with a verified source fingerprint. The native Windows reader holds a read-only file handle that denies writes/deletion, verifies the original ZIP SHA-256, then serves exact image members through an opaque session token. Older previews without a digest cannot enable face analysis until re-imported. Ending a scan leaves the profile’s media connection available for other readers.

Only bounded JPEG/PNG images reach the pinned local detector/recognizer. Public model downloads use fixed HTTPS addresses, sizes and digests; native and frontend model-loading paths recheck integrity. No image, face vector, label or query is an input to the model-download command. The runtime uses packaged single-thread CPU WASM and no cloud inference.

User-named reference vectors, source/image digests and crop coordinates are stored only in owner-bound encrypted snapshots and their preview backups. Other face detections/crops remain in memory and are cleared when their view/session unmounts. Source/model mismatches and malformed references are rejected before recovered data is saved or an encrypted preview is unlocked for rendering. Earlier model references are recoverable but are not compared across model revisions. Remembering a name is a user decision; grouping is approximate and is not proof of identity.

See docs/LOCAL_FACES.md for tested boundaries and remaining work. Full-library indexing, manual corrections, accuracy calibration, fresh-download/file-picker interactive acceptance, broader robustness testing and independent security review remain outstanding. Original ZIP files remain separate from vault encryption.

### Live Photo metadata and HEIC cards

The app reads bounded TIFF fields and in-file HEIF extents. It never follows a metadata URL. The per-connection movie map contains UUIDs and ZIP indices. The renderer receives the checked MOV member path and a match flag. The identifier is a pairing hint supplied by an untrusted archive, never an authorization credential. Video playback still checks the verified source and video container. See [scan limits](IMPORT_FORMATS.md#possible-live-photos).

A card may show an embedded preview that differs from the primary image. The JPEG candidate is limited to 512 KiB and 512 pixels per side and goes through the Windows JPEG decoder and encoder before display. The viewer reads the primary image.
