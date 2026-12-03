# Offline — Integration and release readiness

## v0.26.0 — Whole-person renaming

Branch `feature/face-person-names-0.26.0` builds on `3c49e86`. Rename person updates all references under one saved name, including case-only spelling corrections and older-model examples. It preserves identifiers, vectors and source/crop/model metadata and leaves other people unchanged. Existing normalized names reject instead of silently combining people. Individual Change name remains available for deliberate example moves. Both name editors disable conflicting mutations, preserve drafts/saved data on rejected writes and restore focus after save/cancel. The encrypted snapshot/preview-backup format is unchanged; no ZIP read, inference, migration or plaintext store is added.

Verified locally: TypeScript, 103 frontend tests across 20 files, 53 Windows Rust tests (2 optional Ollama tests ignored), production bundling and the normal Windows release build. Environment-dependent generated-fixture acceptance was not activated; Python checks were not repeated. Real-model browser acceptance verifies all-example and case-only rename, rejected-write draft/reference preservation, cancellation/focus, collision rejection while two saved people remain separate, encrypted backup recovery of renamed labels with an unchanged digest of evidence, and the preceding individual correction/removal/reopen/cleanup flows. Light/dark rename-editor layouts at 1320/900 pixels were inspected. Public NASA imagery and a resized control-flow fixture were used; no private archive/photo was accessed. Native picker/download-button interactive acceptance and recognition calibration remain pending. No GitHub push, PR change or workflow was triggered.

## v0.25.0 — Correct individual example labels

Branch `feature/face-example-labels-0.25.0` builds on `48fd33d`. Change name edits one saved example in place or moves it to an existing workspace-local name, retaining the example's identifier, vector, source hash/path, crop and model revision. Other examples keep their labels. A new inline editor supports cancellation, explains existing-name moves, disables conflicting mutations and restores focus after save/cancel. Validation rejects stale/wrong-person targets, invalid names, cross-source lists and conflicting legacy duplicates. Edits use the existing encrypted snapshot/preview-backup format; no additional model, ZIP read, inference or migration is introduced.

Verified locally: TypeScript, 99 frontend tests across 20 files, 53 Windows Rust tests (2 optional Ollama tests ignored), production frontend bundle and normal Windows release build. Environment-dependent generated-fixture acceptance was not activated; Python checks were not repeated. Real-model browser acceptance checks new-name splitting, rejected-write preservation of both draft and encrypted references, cancellation/focus, encrypted backup of the corrected label with unchanged evidence, moving the last example into an existing name using its spelling, and the prior removal/backup/cleanup flows. Light/dark name-editor renders at 1320/900 pixels were inspected. Public NASA imagery and a resized control-flow fixture were used; no private archive/photo was accessed. No new native picker/download-button interactive acceptance or recognition-accuracy benchmark is claimed. No GitHub push, PR change or workflow was triggered.

## v0.24.0 — Individual example removal

Local branch `feature/face-example-removal-0.24.0` builds on `fec3c18`. Per-person Review examples exposes archive member paths, existing current-scan previews and individual removal. A scoped identifier check rejects stale or wrong-person targets. Removals use the existing encrypted save path, preserve other references, disappear only after a successful save, and restore focus to the review or main summary. No review-triggered ZIP reads, inference, persistent crop data, model change or storage migration is added. Forget-all remains separate.

Verified locally: TypeScript, 95 frontend tests across 20 files, 53 Windows Rust tests (2 optional Ollama tests ignored), production frontend bundle and normal Windows release build. Environment-dependent generated-fixture acceptance was not activated; Python checks were not repeated. Real-model browser component acceptance covers current-scan-only previews, failed-storage preservation, removing just one of two examples, encrypted backup/reopen retaining the removal, last-example cleanup, focus recovery, transient-preview cleanup and workspace-switch response rejection. Unit tests also retain another person's examples and reject stale/wrong-person identifiers. Light/dark 1320/900-pixel renders were inspected. Public NASA imagery and a resized control-flow fixture were used; no private archive/photo was accessed. No new native picker/download-button interactive acceptance or accuracy benchmark is claimed, and no GitHub push/build was triggered.

## v0.23.2 — Multiple encrypted face examples

Local branch `feature/face-examples-0.23.0` builds on `f725ba8`. Names now group multiple examples within one encrypted workspace; adding another example preserves the earlier vectors. Deduplication compares photo hash, crop and model, with contradictory names rejected. Suggestions rank each person's best current-model example before comparing ambiguity. Saved people show counts, and Forget removes all examples for that person. The encrypted reference-array and backup formats are unchanged; single-reference previews remain readable. No new model or plaintext store is introduced.

Final local checks pass: 93 frontend tests across 20 files, TypeScript/production bundle, 53 Windows Rust tests (2 optional Ollama tests ignored), and normal Windows release executable. Generated-fixture environment-dependent Rust cases were not activated. Actual browser component acceptance with public models verifies duplicate prevention, two examples under one saved person, possible-match suggestions, encrypted backup/reopen, removing both with Forget, rescan name clearing and stale workspace response rejection. Light/dark renders at 1320/900 pixels were inspected. Public NASA imagery and its resized variant were used; no private archive or family image was analyzed. Python checks were not repeated; the local Python command remains an unavailable WindowsApps alias.

Visual acceptance found a stale replacement helper (v0.23.1); the release compiler then rejected an unused React import in the new test (v0.23.2). Versions are synchronized. This remains current-page face grouping, not a full-library people index or an accuracy benchmark. Native file-picker/download-button interactive acceptance, per-example correction, safe larger-photo handling, encrypted full-library indexing and history-import integration remain pending. Previous native inference/setup verification is unchanged; those native interactive flows are not represented as newly verified. No GitHub push, PR update or workflow was triggered.

**Status:** Active development, Windows test executables only. Passing CI does not replace interactive Windows acceptance or independent security review.

## The primary development chain

These are draft PRs stacked on each other. Merge/review in dependency order; do not directly merge a later PR into `main` as an isolated change:

1. [#12](https://github.com/MieleMadness/offline/pull/12) — encrypted saved previews.
2. [#13](https://github.com/MieleMadness/offline/pull/13) — workspace PIN and initial opt-in local AI.
3. [#14](https://github.com/MieleMadness/offline/pull/14) — profile-scoped plain keyword search.
4. [#15](https://github.com/MieleMadness/offline/pull/15) — encrypted backup and recovery.
5. [#16](https://github.com/MieleMadness/offline/pull/16) — family profile management.
6. [#17](https://github.com/MieleMadness/offline/pull/17) — bounded ZIP image previews.
7. [#18](https://github.com/MieleMadness/offline/pull/18) — Messenger filters and history browsing.
8. [#19](https://github.com/MieleMadness/offline/pull/19) — sensitive account data masking/provenance.
9. [#20](https://github.com/MieleMadness/offline/pull/20) — safe archive replacement.
10. [#21](https://github.com/MieleMadness/offline/pull/21) — photo viewer and bounded pages.
11. [#22](https://github.com/MieleMadness/offline/pull/22) — fictional Facebook ZIP fixtures.
12. [#23](https://github.com/MieleMadness/offline/pull/23) — native complete-ZIP photo listing.
13. [#24](https://github.com/MieleMadness/offline/pull/24) — native fictional HTML/JSON importer acceptance.
14. [#26](https://github.com/MieleMadness/offline/pull/26) — v0.13.0 unsigned, checksum-verified Windows test executable.
15. [#28](https://github.com/MieleMadness/offline/pull/28) — v0.14.0 family owner-catalog persistence and encrypted recovery hardening.

**Parallel work to reconcile:**

- [#25](https://github.com/MieleMadness/offline/pull/25) is based on #24. Its targeted, generated 5,125-photo ZIP regression was manually carried into #28, preserving the v0.14.0 feature/version lineage. Verify commit ancestry and identical test semantics before marking #25 superseded or closing it.
- [#27](https://github.com/MieleMadness/offline/pull/27) is based on the older #13 (v0.5.x). It implements local embeddings and an encrypted text index, but is **not part of the newer primary chain**. Port it only after reviewing changes to the current `SocialApp`, `LocalSearch`, Rust search commands, vault storage limits, backup metadata and tests. Do not overwrite v0.8–0.14 Messenger, photo, import or privacy changes with older files. Keep version labels consistent with the target branch, not the older PR number.

## Current automated baselines

- [v0.13.0 Windows full build, SHA-256 and unsigned preview artifact](https://github.com/MieleMadness/offline/actions/runs/43088969267): green. Artifact retention is seven days, not an evergreen installer.
- [v0.12.0 Windows full build](https://github.com/MieleMadness/offline/actions/runs/43086713466): green.
- [#24 targeted fictional importer tests](https://github.com/MieleMadness/offline/actions/runs/43088188723): green.
- [#25 targeted native 5,125-photo test](https://github.com/MieleMadness/offline/actions/runs/43088806392): green.
- v0.14.0 family catalog checks: [first fast result](https://github.com/MieleMadness/offline/actions/runs/43111573841), then use the PR's latest checks for the integrated milestone.

## Before moving into `main` or distributing a test build broadly

1. **Integrate oldest first.** Keep a reproducible lineage; avoid renaming a stale version as if it contained later features.
2. **Automated checks.** TypeScript, frontend unit tests/bundle, synthetic Python ZIP fixtures, Rust native importer/photo tests and Windows executable compilation must be green on the integrated head.
3. **Manual Windows pass.** Follow [ACCEPTANCE.md](ACCEPTANCE.md) with fictional ZIPs: HTML and JSON, 5k+ photographs, Messenger date bounds, family isolation, blocked storage, encrypted backup recovery and complete keyboard navigation. Do not upload family ZIPs or screenshots containing real conversations.
4. **Security and performance gate.** Review WebView image decoder limits, filesystem and memory usage, private search/index isolation and recovery when localStorage and IndexedDB commits are interrupted. Tests of synthetic 1×1 PNGs are not real-photo benchmarks.
5. **Publish only with accurate language.** Unsigned CI executables are disposable test builds; code signing, public installer, independent review and actual export-format compatibility remain outstanding. A successful compile is not proof that an installer is production-safe.


## v0.15.0 reconcile of parallel text-index work

A fresh [v0.15.0 index integration branch](https://github.com/MieleMadness/offline/tree/feature/text-index-integration-0.15.0) starts from the **green v0.14.0** head and selectively carries PR #27's new text-index data pipeline, LocalSearch UI and native Ollama embedding commands, while preserving v0.14.0 profile management, encrypted backup/restore, ZIP photos, full Messenger filters and privacy masking. It adds backup-index validation and a source ZIP inventory check to optional image inference. Do not merge the earlier PR #27 wholesale; compare its tests and note it is superseded only once native and manual integration acceptance passes.


## v0.15.1 native test and model selection

v0.15.0 [targeted Windows Rust CI](https://github.com/MieleMadness/offline/actions/runs/43121426640) failed because tests referenced binary PNG fixtures missing from the branch. The v0.15.1 patch replaces them with deterministic source-embedded synthetic PNG bytes and moves the development embedding provider to Apache-licensed EmbeddingGemma 2:440m. Complete runtime/weight bundling remains future work and requires license/asset verification; see [AI model distribution](AI_MODEL_DISTRIBUTION.md).


## v0.16.0 — Read-only offline model-pack preflight

This milestone follows the green [v0.15.1 Windows desktop build](https://github.com/MieleMadness/offline/actions/runs/43126496840). It implements a strictly non-activating local .offlineai integrity preflight, with no extraction or execution. **Do not mistake ZIP self-declared hashes for publisher authentication.** Before any inference from these assets, the app must pin externally verified digests/signatures, package a compatible runtime and model weights, and pass air-gapped Windows tests. See [pack security specification](OFFLINE_AI_PACK.md).


## v0.17.0 — Embedded runtime candidate (next stacked draft)

The branch `feature/embedded-ai-runtime-stage-0.17.0` extends the green v0.16.0 model-pack preflight with a local MediaPipe Universal Embedder adapter, a release-only approved digest gate, and retention of local Ollama fallback when no model is packaged. This remains a code/integration milestone, not an offline model release. See [embedded AI stages](EMBEDDED_AI.md). After frontend/Rust/native gates pass, stage this draft after #30, not over the old main branch.


### v0.17.1 verification checkpoint

The first v0.17.0 TypeScript check failed because the pinned MediaPipe 1.2.2 API rejects the delegate option documented in some prose examples. v0.17.1 removed that unsupported option without an unsafe cast and explicitly **does not claim CPU fallback**. The subsequent [v0.17.1 frontend, ZIP, license and staged-model safety tests](https://github.com/MieleMadness/offline/actions/runs/43137946375) passed. One full Windows native/executable/unsigned-artifact build is requested for the completed batch. A pass verifies buildability, not actual bundled AI inference: `models/approved-embeddinggemma2.json` remains `pending-verification` and the normal build ships no model weights.


## v0.18.0 — Bounded packaged-model photo similarity

Built after the **green v0.17.1 full Windows artifact** at https://github.com/MieleMadness/offline/actions/runs/43138164732 . The new image path reuses the MediaPipe text/vision engine in a future approved Complete build and adds a Rust AI-specific JPEG/PNG/4MiB/25MP read gate. Search stays profile-scoped and compares at most 24 photos from 250 candidates, with progress/stop, while the older Ollama eight-photo path remains. Neither a model bundle nor full-photo indexing is supplied in the development artifact; real Windows inference and publisher trust are still release blockers.


### v0.18.1 verification checkpoint

The initial v0.18.0 frontend check reported a missing JSX closing brace in the photo comparison stop control. The v0.18.1 patch fixed this and synchronized npm/Cargo/Tauri/UI/workflow labels. The subsequent [v0.18.1 TypeScript, frontend tests, fictional Facebook ZIP checks, Apache model compliance and production bundle](https://github.com/MieleMadness/offline/actions/runs/43140996160) are all **green**. The [full Windows milestone](https://github.com/MieleMadness/offline/actions/runs/43141251147) also completed successfully, including native tests, executable build, checksum and unsigned artifact upload. This **does not establish real MediaPipe inference** without independently approved model assets and air-gapped Windows testing.

## v0.19.0 — Local balanced-import follow-up

The branch `fix/balanced-import-0.19.0` starts at the green v0.18.1 head `1bd65a1` and changes text-file scheduling only. Posts, messages and account data alternate before the existing shared safety budget is applied. Full-directory validation and within-category ZIP order are preserved. This restores the feed in an explicitly authorized, locally checked large export, while record caps still produce a partial preview. No personal files or contents are committed.

Local TypeScript, 65 frontend tests, production bundle, 44 Rust tests and the Windows release executable build pass. Two real-model Rust tests remain ignored. The environment-dependent generated-fixture acceptance cases were not activated in this local run; the new file-budget, byte-budget and unsafe-path regressions construct their own fictional ZIPs and ran successfully. No new GitHub workflow was requested. Full-history importing, multipart merging, interactive acceptance and embedded model inference remain outstanding.

## v0.20.0 — Local import coverage follow-up

The branch `fix/import-limit-accounting-0.20.0` builds on local v0.19.0 commit `d91d3e2`. It skips category files after record caps, preserves existing-thread part merging at the conversation cap, excludes empty threads, prioritizes numeric first Messenger pages, and reports individual skipped-file reasons. No safety budgets were raised.

Local TypeScript, 65 frontend tests and 50 Rust tests pass, including six new fictional regressions and strengthened budget assertions. Two real-model tests remain ignored, and environment-dependent generated-fixture cases were not activated. Local count-only checks open all six explicitly authorized ZIPs without extraction. The large sample produces 3,000 posts, 12,000 messages across two nonempty conversations, and 900 account-data records. Those are capped preview counts, not full-export totals; earlier larger conversation counts included empty placeholders. No private contents or source paths are committed.

Full-history continuation needs encrypted paginated storage and within-file cursors. Multipart ZIP association, cryptographic archive binding, interactive Windows acceptance and actual embedded-model inference remain outstanding. No GitHub workflow was triggered for this local milestone.

## v0.21.1 — Encrypted history storage foundation

The branch `feature/encrypted-history-store-0.21.0` builds on local v0.20.0 commit `d4e731b`. It adds independently encrypted pages, wrapped per-import data keys, atomic continuation checkpoints, stale-writer checks, cancellation, archive-generation cleanup, and atomic PIN rotation preserving page ciphertext. Existing snapshots and version-1 preview backups remain readable. New preview backups use format 2; the IndexedDB schema upgrades to version 2. Older executables cannot reopen the upgraded database.

Local TypeScript, 78 frontend tests (13 new history-store tests), 50 Rust tests and the final Windows release build pass. Two real-model Rust tests remain ignored; generated-fixture environment-dependent cases were not activated. An isolated headless Edge profile verifies actual IndexedDB migration, concurrent append, restart-style reload/resume, generation-aware backup round-trip, credential rotation retaining pages, replacement cleanup and deletion, using fictional data only. The first planned phase check found a synthetic profile-color type error; the corrected build uses patch v0.21.1.

The native importer and browsing views still use bounded previews. Full-history backup/restore, source-authenticated native record pages, within-file continuation, page-backed browsing/search and native interactive acceptance remain required before enabling full-history imports. See [incremental history architecture](INCREMENTAL_HISTORY.md). No real archive content was read and no GitHub workflow was triggered during this storage phase.

## v0.22.2 — Local face-grouping preview

Follow-up native setup acceptance passes using a freshly built debug app with a unique empty cache and two isolated WebView2 profiles. Both public models download through the real native command and pass independent size/SHA-256 checks and binary IPC loading. Same-size byte corruption fails readiness/loading, setup repairs it without leftover partial files, and the second process reuses verified files without rewriting them. The opt-in harness is now in `scripts/verify-native-face-setup.ps1`; it is excluded from routine CI and uses no personal archive. This is command-level native acceptance, not verification of the ordinary file picker, download-button UI or a fully disconnected installation. Runtime behavior and v0.22.2 version labels are unchanged.

The branch `feature/local-face-grouping-0.22.0` builds on local v0.21.1 commit `c7cecd1`. It adds opt-in current-gallery-page YuNet/SFace inference, a packaged CPU runtime, pinned model downloads, encrypted user-named reference templates and forget. New import fingerprints and Windows read-locked source tokens protect the face reader against substituted ZIPs. Saved references are included in the existing encrypted preview backup, and decoded previews are validated before unlock/render. Full-library face indexing and manual group corrections remain future work.

Local TypeScript, 86 frontend tests and 53 Windows Rust tests pass. Two Ollama tests remain ignored, and environment-dependent generated-fixture acceptance was not activated. A hidden isolated Windows QA app runs the compiled face engine through real binary model IPC and token-bound photo reads: wrong-source rejection, one detected public test face, consistent 128-dimensional vectors, cancellation, source-lock release and zero remote browser requests pass. Isolated browser component tests with real models cover consent, encrypted reference/backup, reopen, forget and late-response cleanup across workspace changes. Light/dark 1320/900-pixel renders were inspected.

Initial visual acceptance found low-contrast inherited dark-mode labels (fixed in v0.22.1); a stale legal-assets assertion then required the v0.22.2 patch. The normal Windows release build is verified locally. Ordinary Windows file-picker and fresh native download UI flows were not completed end to end in this pass. No private archives/photos were analyzed and no GitHub workflow was triggered. See [local faces](LOCAL_FACES.md) for scope, provenance, source/data boundaries and outstanding acceptance.
The initial v0.18.0 frontend check reported a missing JSX closing brace in the photo comparison stop control. The v0.18.1 patch fixed this and synchronized npm/Cargo/Tauri/UI/workflow labels. The subsequent [v0.18.1 TypeScript, frontend tests, fictional Facebook ZIP checks, Apache model compliance and production bundle](https://github.com/MieleMadness/offline/actions/runs/43140996160) are all **green**. A single full Windows Rust/native executable milestone is requested on PR #32; until it completes, native photo validation cannot be marked green. Even a successful native build **does not establish real MediaPipe inference** without independently approved model assets and air-gapped Windows testing.

### v0.18.2 audit integration

[PR #41](https://github.com/MieleMadness/offline/pull/41) combines PRs #33–#40 on the v0.18.1 preview branch. The initial integrated run passed frontend and Windows Rust checks. The executable build stopped because the floating npm API resolved to 2.13 while the Rust crate resolved to 2.12. The patch pins the API, CLI, and Rust crate to compatible 2.12 releases for the next Windows build.
