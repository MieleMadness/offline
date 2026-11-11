# Changelog

## v0.9.1 — Encrypted indexing checkpoints

- Recover partial text/image indexes after unlock and restart, with source/model/progress validation.
- Save the first completed batch/image, autosave about once a minute, and flush completed progress on Stop. Keep session-only checkpoints in memory.
- Merge writes using the latest workspace revision, clone mutable checkpoint buffers, and invalidate late writers on lock or archive replacement.
- Native four-run acceptance passed interrupted text and image recovery, Stop flushing, cached search and lock behavior.
- The initial 0.9.0 test caught acceptance of an image checkpoint with mismatched vector counts. The 0.9.1 fix rejects it and keeps all version labels synchronized.


## v0.8.1 — Source-verified image previews

- Open indexed image search results in a keyboard-accessible modal using their original ZIP. Verify the source hash and member identity before displaying original pixels.
- Reuse an attached archive during the unlocked session. Handle wrong or missing archives with a retry action.
- Keep raw previews in memory. Escape and Close image restore focus, and locking removes the preview.
- Read encrypted image indexes created by v0.7.0. Native acceptance verifies actual blue pixels, wrong-source rejection and focus behavior.
- The first 0.8.0 build found missing dialog render wiring. The fix advances synchronized manifests and workflow labels to 0.8.1.


## v0.7.0 — Local workspace image indexes

- Index supported JPEG/PNG members throughout a selected ZIP, with progress, skipped counts and stop/resume within the unlocked session.
- Cache local image descriptions and compressed vectors inside the workspace. Protected workspaces encrypt the index with their existing archive snapshot.
- Search cached images after unlock or restart without selecting the ZIP again. Verify the source ZIP before committing an index.
- Local native acceptance passed nine-image retrieval beyond the old sample, malformed/unsafe skips, interruption/resume and encrypted restart.


## v0.6.1 — Workspace text indexes

- Index every imported text record in resumable batches with progress. Long Unicode records are split into overlapping sections.
- Search compressed cached vectors and keep the best section per record. Invalidate indexes when source content or the model digest changes.
- Save completed indexes inside the workspace’s existing authenticated ciphertext. Session indexes stay in memory. Older snapshots remain readable.
- The first 0.6.0 local build found a missing index-save callback prop. Fixed the wiring and synchronized versions at 0.6.1.


## v0.5.1 — Smaller local search models and setup

- Fix the v0.5.0 model-loading dependency by using small text embeddings and local image captions. Add explicit one-time model downloads and setup status.
- Bound model responses and image dimensions. Cover unsafe image paths and oversized image dimensions with synthetic regression tests.
- Clear search state when replacing the archive, including replacements with the same filename. Improve search and encryption control contrast in dark mode.
- Native Windows acceptance passed text/image inference and PIN changes, old-PIN rejection and restart. Synthetic fixtures only.


## v0.5.0 — Workspace PIN and local AI search preview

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
