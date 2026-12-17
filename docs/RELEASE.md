# Windows rehearsal for the combined preview

This is an unsigned engineering build. Version 0.55.0 runs the synthetic suite directly against a separate test WebView2 instance on its own runner. WebView2 must already be installed. This workflow does not sign, upload binaries, submit to the Store or create a release.

## How to verify

Use a clean checkout and the Windows workflow on a pull request with [windows] in its title. The fast job checks the frontend, fixtures and production bundle. Windows runs locked native tests and the separate AI contract suite. It builds the release executable, records its SHA-256, checks every source ZIP entry against the Git file list and verifies portable file hashes. The installed release executable must match the original binary.

The disposable hosted runner installs the pinned 0.3.1 baseline, launches WebView2, upgrades to this preview, verifies bundled resources and preserves a synthetic preference through default uninstall. A separate unpack verifies the unsigned MSIX payload. A hidden debug WebView2 window exercises synthetic workspace data and cancellation. The history import test reopens the same encrypted workspace in a second process. It substitutes the file picker and uses the native ZIP reader and real encrypted storage. The saved timeline checks cover a partial import, a lock during decryption, the final page of 10,251 posts, sorting, filtering, search, source links and restored focus. The conversation checks combine HTML and JSON messages, isolate another folder with the same title and verify 26 chats, page 481, attachment filtering, search with surrounding messages, source navigation and locking. Saved library checks cover partial and completed imports, 905 account records, title summaries, result paging, source navigation, concealment and a lock during a pending reveal. Dashboard checks confirm separate preview and saved scopes, partial counts, per-post engagement beyond the preview, and return shortcuts across saved pages. Duplicate checks use 26 possible matches in separate post files and 27 occurrences in one group. Verify paging, source return, Keep separate, Undo, cancellation and lock. The [recovery phases](HISTORY_BACKUPS.md#windows-recovery-checks) use an isolated process exit and a temporary one-byte WebView2 origin quota, then verify an independent restore and resume. The [large-archive phases](HISTORY_BACKUPS.md#large-archive-checks) exercise an interrupted version 6 restore and retry, then reconnect the original source after recovery and verify every record. The Windows-only workspace_qa example launches the repository test script and uses the WebView2 controller in that process. The installer excludes this test host. Local screenshot checks still use the regular debug application. Debug UI tests and the installer launch prove different things. The upgrade marker does not establish migration of a real encrypted workspace.

## Review map for the integration branch

The December 12 comparison found the heads of #12, #14–24, #26, #28–32, #41 and #42 in the integration history. Check current behavior before closing older reviews.

| Separate work | Replacement to verify |
| --- | --- |
| #13 and #27 | Verify credential rotation and local search against the current model. The text index port starts at 9616017 and 9f613bf. Test text recovery across separate WebView2 processes with synthetic embeddings. Exercise bundled image recovery in separate WebView2 processes with the real ZIP reader and synthetic inference. Real model acceptance remains open. |
| #25 | 3839d5e brought in the 5,125-photo ZIP test. Repeat it with the verified original handle. |
| #33–40 | 1844de4 integrated the eight audit fixes. Keep the newer encrypted recovery, privacy, message search, result navigation and gallery tests. |
| #43 | Carry over selected cancellation and packaging work. Keep encrypted profiles and recovery. Review the application license, remaining accessibility checks and Store identity separately. |
| #44 | Keep the main-branch roadmap separate until the integration target is chosen. |

## Distribution remains blocked

- The license resource is a rehearsal file. Review the proposed terms in PR #43 with the owner before replacing it. No application license is adopted here.
- The notice inventory includes normal Rust dependencies and production npm packages. The local AI contract is included in the source ZIP. Review third-party notices against the final runtime and any separately supplied models.
- guid-typescript 1.0.9 declares ISC and lists nicolas in its npm metadata. The package has no license file. The standard ISC text is labeled as a reference. Confirm attribution before distributing.
- Complete keyboard and screen-reader review, real-model checks, large-archive measurements and a protected-data upgrade rehearsal. Record the exact source revision, installer and executable hashes before signing.
