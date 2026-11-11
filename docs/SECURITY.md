# Offline security boundaries — development

## Current version v0.9.1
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

## v0.6.1 text indexes

Completed text indexes are included in the workspace archive before encryption. They use the same owner-bound authenticated encryption and atomic revision check as archive records. No separate plaintext search index is persisted. See [text index lifecycle](TEXT_INDEXES.md).

## v0.7.0 image indexes

Completed captions, archive source metadata and vectors are stored inside the workspace snapshot and encrypted for protected profiles. Raw images are read into bounded temporary buffers for local inference. See [source and persistence checks](IMAGE_INDEXES.md).

## v0.8.1 preview reads

Image previews verify the ZIP source hash before and after the bounded member read. Member index, safe path, MIME signature and dimensions are checked before returning an image data URL. Raw preview bytes and the absolute source path stay in memory. See [preview scope and verification](IMAGE_PREVIEWS.md).

## v0.9.1 checkpoint writes

Pending indexing data is checkpointed inside the encrypted workspace snapshot. Saves merge against the latest local revision and retain compare-and-swap protection. Lock/archive generation guards stop late callbacks from reopening or replacing a workspace. See [checkpoint storage and limits](INDEX_CHECKPOINTS.md).
