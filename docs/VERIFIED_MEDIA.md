# Verified media connections

## Behavior

Import computes SHA-256 while holding the original ZIP open for reading. The same Windows handle supplies the preview, inline images, gallery, viewer, face scans and local image search. A saved profile can reconnect a renamed copy with identical bytes. A changed ZIP fails even if its file names and sizes match. Older previews without a digest require re-import for media access. Back up the workspace first because replacing a preview clears its saved history.

The application saves the digest with the archive. It keeps the temporary connection token outside the snapshot. During replacement review the original stays connected until acceptance. Keeping the preview closes the candidate. Locking, changing profile or reloading the window revokes media access. A read already underway can finish before Windows releases the handle. Its result is discarded after revocation.

## Local Windows verification · December 12, 2026

Tested the development build based on `c2c17d6` using synthetic data and Rust 1.100.1 for Windows x64 MSVC.

| Check | Result |
| --- | --- |
| TypeScript, production frontend bundle and Windows debug build | Passed |
| Frontend suite | 208 passed |
| Python fixture and manifest tests | 8 passed |
| Locked native suite with seven generated ZIP fixtures, including 5,125 photos | 80 passed, two optional model tests ignored |
| Local AI contract suite | 11 passed |
| Isolated WebView2 history and workspace acceptance | 26 passed |

The native tests cover a changed source with matching inventory, 32 reads across two threads, closure during a read, queued work after closure and renderer reload. Frontend tests cover refused imports, staged replacements, lock and late connections after profile changes. The WebView2 harness exercises actual media commands, cached gallery pages, file release, unchanged archive bytes and reconnect guidance at 1320, 900 and 600 pixels.

To repeat, generate fixtures with `scripts/generate_facebook_fixtures.py` and set `OFFLINE_ACCEPTANCE_FIXTURES` to their directory before running `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Build the debug app with `scripts/native-history-qa.tauri.json` and run `scripts/verify-native-history.ps1 -Executable <debug/offline.exe> -WorkspaceLifecycle`.

The harness passes fictional paths directly to native commands. Manual picker interaction, real model inference, non-Windows file locking, release packaging and installer upgrades remain separate checks.
