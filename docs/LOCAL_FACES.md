# Local face grouping — v0.24.0 development preview

## Available now

In **Photographs → People in these photos**, an unlocked encrypted workspace can opt into face analysis for the current gallery page. Setup downloads approximately 37 MiB of fixed public model assets once. The CPU inference runtime is bundled; after setup, face analysis needs no network connection or Ollama.

The app detects and aligns faces, calculates 128-dimensional embeddings, and suggests conservative groups of similar faces. It never obtains a person's name from an external service. Users supply names and explicitly save a reference. A possible match is a suggestion, not verified identity. Matching quality across lighting, age, pose, relatives and twins has not been benchmarked.

**Remember this person** saves the group's first face as an example. Use the same name to add examples from different photos; earlier examples remain intact. Names compare after trimming, Unicode NFC normalization and lowercasing via JavaScript `toLowerCase`. The first saved spelling is retained. Choose distinct names for different people: the app treats a repeated name as the same workspace-local identity. Identical photo bytes/crop/model are not saved twice, even if found under a duplicate archive path. An example already saved with another name must be removed before relabelling it.

Each saved-person row shows its total example count. **Forget** removes all examples for that name from the current workspace. Existing backup copies are not changed. Reference names, vectors, photo hashes and crop metadata remain inside the same owner-bound encrypted snapshot and preview backup as the other social records. PIN/passphrase changes preserve them. No face crop is persisted. Legacy single-example previews remain readable; there is no new schema or backup-format migration. Older releases do not implement multiple-example matching and should not be used to edit these references.

Open **Review examples** under a saved person to see each source archive path and remove one example without removing the others. Removing the last example removes that person from the saved list. To correct a label, remove that example and save the face again with the intended name. Review shows a transient crop only when the exact photo/crop is already present in the current scan; otherwise it explains how to preview it, or labels an older-model reference as excluded from matching. Expanding review never reads a ZIP or runs inference. Previews are not saved or restored from a backup. A failed encrypted storage write leaves the reference list intact, and successful removal returns keyboard focus to the review summary or the main panel summary if the person disappeared.

Possible matches use the most similar current-model example for each person. The similarity threshold (0.65) and ambiguity margin (0.05) are unchanged; ambiguity compares distinct names, not examples of one name. More examples are not proof of identity, and incorrect labels can still produce incorrect suggestions. All saved names remain scoped to their encrypted workspace. The existing 2 MiB aggregate reference-data safety budget still applies.

Other detected face vectors, groups and cropped previews stay in memory. They disappear on page change, leaving Photographs, locking or switching workspaces. Scans require a separate opt-in checkbox and button press. A running model call can finish after cancellation; subsequent image reads and stale results are discarded. No camera access or automatic background scan is used.

## Source and model integrity

New imports use `read_profile_archive`, which hashes the original ZIP while holding a read-only Windows file handle that denies writes and deletion. The report, parsed preview and SHA-256 therefore refer to the same file. The source digest is retained inside an encrypted saved workspace. Older previews without this digest must be re-imported before face analysis is available.

Each face scan checks the chosen ZIP against that digest, then uses an opaque native session bound to the held file handle. Image reads use the token, exact member path and ZIP index. A ZIP with matching filenames and sizes but different contents is rejected. Closing a scan releases its read lock. Windows read-lock behavior is tested; equivalent guarantees on other platforms are not established. General legacy gallery/media commands still use their existing source checks; this change does not replace every old media API with token-bound reads.

Only bounded JPEG/PNG bytes reach the model: 4 MiB per image, at most 25 million pixels, with signature/header checks in Rust and a decoded-pixel check in the browser. The detector downsizes to 640 pixels and keeps at most 20 face candidates per photo. There is no extraction or modification of original archive members.

`models/faces.manifest.json` pins the official OpenCV Zoo repository revision, byte lengths and LFS SHA-256 values. The native downloader accepts no archive content or arbitrary model URL. It uses fixed HTTPS URLs, checks byte limits and digests before activating a temporary file, and rejects redirects. Cached model bytes are rechecked before binary IPC transfer and again before ONNX session initialization. Runtime/model assets are global public resources; private face data is not a global cache.

- [YuNet model source and MIT license](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet).
- [SFace model source and Apache-2.0 license](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface).
- [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html), pinned to 1.31.1, runs single-thread CPU WASM from packaged files. License and dependency notices are bundled in the offline license dialog.

## Current limits and remaining work

- This scans the **current gallery page**, normally 24 photos. It does not index or search people throughout an entire archive, and it does not remove the existing social-import caps.
- References are small manually chosen templates inside the encrypted preview, subject to a 2 MiB reference-data budget. This is not a durable index of every detected face. Prior-model references remain recoverable but are never compared across different model revisions.
- Manual group merging/splitting, direct example relabelling, face-specific photo navigation, full-library encrypted indexing and accuracy calibration remain planned. Larger image support needs safe downsampling rather than removing decoder limits.
- Newly exported previews include named references. The separate paginated history store is still outside portable backups, as documented in the incremental-history plan.
- Original ZIP files remain outside the encrypted vault. Saved workspace encryption does not encrypt those original files or provide separate Windows-user permissions.

## Verified locally

- The v0.24.0 follow-up passes TypeScript, 95 frontend tests, 53 Windows Rust tests (2 optional Ollama tests ignored), and the normal Windows release build. Unit tests cover selected-example removal while retaining another person's references, stale/wrong-person rejection and encrypted backup of an edited list. Real-model browser component acceptance additionally verifies current-scan-only previews, a rejected storage write preserving both examples, removal of one example retaining the other after backup/reopen, last-example cleanup, keyboard focus recovery, transient preview removal and profile-switch cleanup. Light/dark 1320/900-pixel layouts were inspected. These remain control-flow/privacy checks with public imagery, not an accuracy benchmark or native interactive picker acceptance.
- The v0.23.2 follow-up passes 93 frontend tests and 53 Windows Rust tests (2 optional Ollama tests ignored), plus the normal Windows release build. New tests cover distinct-person ambiguity with multiple examples, alternate-example matching, name grouping, deduplication, contradictory labels, source/identifier rejection, forget scope, grouped rendering and encrypted multi-example backup round-trip. An isolated browser runs the real FacePanel and real public models against the public NASA image and a resized copy: two examples become one saved person, repeated saves do not duplicate, matches are still suggested, both examples reopen from encrypted backup, and Forget removes both. The resized image is a control-flow smoke fixture, not pose/lighting or recognition-accuracy evidence.
- Synthetic unit coverage includes normalization, conservative/ambiguous grouping, same-photo separation, prior-model isolation, invalid references, alignment, encrypted backup round-trip and wrong-owner rejection.
- Windows Rust tests cover same-name/size source substitution, read locks that prevent modification/deletion, model checksum/size rejection and existing image-input gates.
- Actual Windows WebView2 runs the compiled face engine under the packaged app's CSP, through real binary model IPC and token-bound image reads. A public-domain NASA test photograph yields a face and 128-dimensional vectors; repeated inference is consistent. Wrong-source rejection, cancellation, lock release and zero remote browser requests pass. This is a smoke test, not an accuracy benchmark.
- An isolated browser exercises the actual FacePanel with real models and a test IPC adapter: consent, encrypted naming/backup, reference reopen, transient crop cleanup, forget and late-response suppression after workspace changes. Light/dark renders at 1320 and 900 pixels were inspected. The ordinary Windows file-picker flow and first-run native model-download UI were not completed end to end in this pass.
- Native setup commands now also pass from an empty, isolated debug cache: both pinned models download and verify, same-size byte corruption is rejected by readiness and load, setup repairs the damaged model, no partial files remain, and a new native process reuses valid models without rewriting them. This verifies the actual downloader and cache, separately from the download-button UI. It is not an air-gapped installation test.
- The public NASA image is documented by [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut) as public domain. It and all generated UI/ZIP test artifacts are kept outside tracked fixtures. No private Meta archive or personal family photo was used for face testing.

Broad distribution still needs native interactive acceptance, robustness/performance testing and independent security review. The Windows executable is an unsigned development build.

## Repeat native model-setup acceptance

On Windows with Node 22, the frontend dependencies and Rust/Tauri prerequisites installed, run from the repository root:

```powershell
npx tauri build --debug --no-bundle --config scripts/native-face-qa.tauri.json
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-native-face-setup.ps1 -Executable src-tauri/target/debug/offline.exe
```

If using `CARGO_TARGET_DIR`, supply that directory's `debug/offline.exe` instead. `-NodeExe` accepts an explicit Node executable path. These commands intentionally download approximately 37 MiB of public weights and a small repair download. They never open an archive. The checker validates native binary model IPC and independently rehashes cached files against the committed manifest.

The launcher creates a fresh WebView2 profile for each process and one unique temporary model cache, restores its process environment afterward, and terminates only its owned application processes. It retains those temporary directories for inspection and prints the model-cache path. The debug cache override is compiled out of release builds; use the freshly built debug executable. The hidden-window configuration is only for this acceptance test and must not be used for distributed previews. The test needs no UI automation dependency, and neither it nor model downloads run in ordinary unit tests or GitHub workflows.
