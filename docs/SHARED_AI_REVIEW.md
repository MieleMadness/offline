# Open Photo / Offline AI review — November 12, 2026

## November 13 — Production cache identity in Open Photo

Open Photo local commit `f1e4251` (development 0.56.5) now uses shared contract 0.1.1 from `97c726aa780133aec0abecd983e163a45cfe2954` to derive production semantic cache revisions. Both vision indexing and supported text/vision bundle validation return the same complete identity, including ordered model pair, tokenizer, preprocessing and dimensions. This replaces a key that only included vision weights. Legacy entries remain stored but are excluded until reindexed; a SQLite regression verifies stale rejection and successful replacement. No photo, model file or schema is changed.

Verified: ten shared tests, 116 Open Photo native tests (six optional ignored), 78 frontend tests, TypeScript/production frontend build, rustfmt, strict Clippy, snapshot fingerprints and native Windows debug build. Explicit real CPU acceptance also passes with seven cached public assets and generated images, asserting both production validation paths agree with the shared revision. Evidence: `OpenPhoto-v0.56.5-shared-identity-cpu-acceptance.json` in the task outputs. No downloads, private fixtures, remote CI or installer/release build occurred. This supersedes earlier statements that Open Photo production identity was pending; shared production scoring/loading and matched-fixture cross-app equivalence remain pending. Offline's v0.28.0 executable is unchanged.

## November 13 — Real CPU acceptance after adoption

Open Photo commit `2e0e9be` strengthens and passes its explicit bundled-model CPU acceptance using all seven cached public assets and generated images. Semantic text/image, face detector/embedder, OCR and source-preservation checks pass. Real text/image outputs pass shared model-pair identity/scoring and unit-norm checks; repeat text similarity is 1.0. The JSON report records all three semantic asset pins and the preprocessing test tag. Clippy with warnings denied and vendored fingerprint verification pass. Neither app's executable/version changed for this test-only follow-up, and no download, private fixture, push or remote workflow was involved.

This supersedes the initial adoption checkpoint's lack of live CPU-model acceptance. The identity/scoring calls are in the acceptance test, not production cache wiring. GPU/CPU-fallback behavior, recognition/retrieval accuracy, native UI flows and matched-fixture cross-app output/index equivalence remain unverified. In particular, the synthetic cross-modal similarity is a finite-score smoke check, not evidence of search quality.

## November 13 — Open Photo adoption completed for validation

Open Photo local commit `522ab03` (development version 0.56.4) adopts a versioned vendored snapshot of this crate from `42a9e94`, with per-file SHA-256 provenance and a drift-check script. Each repository builds independently; no checkout-specific dependency path or remote fetch is required. Both Open Photo semantic output paths call a common adapter using the shared validator. Float64 norm accumulation also fixes the previous unchecked NaN/infinity and float32-overflow behavior without changing model pins, image transforms, prompts, device policy or private storage.

Open Photo verification passed: nine vendored tests, 115 native tests (six optional ignored), 78 frontend tests, TypeScript/production frontend build, rustfmt, Clippy with warnings denied, fingerprint verification and a native Windows debug app build. No installer/release build, live bundled-model acceptance, cross-app output equivalence, private-photo fixture or remote workflow was performed. Its shared asset verifier, model-aware scoring and identity API remain unconnected; existing 2 GiB model-loading policy is preserved. Offline's v0.28.0 executable is unchanged by this documentation update.

November 13 follow-up: reviewed clean Open Photo checkout `f4fc04e` read-only. Its YuNet pin differs from Offline's, while SFace pins match; matching one weight file does not establish pipeline/index compatibility. Open Photo permits assets up to 2 GiB; the shared verifier currently supports at most 1 GiB. Do not replace those loading policies blindly or introduce checkout-relative cross-repository dependencies. A deterministic ordered model-pair identity constructor and golden digest test are now available in the shared crate; nine standalone Rust tests pass. Neither app has adopted the constructor, Open Photo is unchanged, and the v0.28.0 executable remains unchanged. Actual shared model loading, distribution strategy and cross-app inference acceptance remain pending.

## v0.28.0 — Asset-verifier adoption

Follow-up native acceptance now passes against the current shared loader in an isolated Windows WebView2 debug app: cached pinned public models load via binary IPC, the public NASA test photo yields one 128-dimensional face vector with consistent repeats, wrong ZIP identity rejects, cancellation works, the source lock releases and no remote browser request occurs. Reusable scripts are `scripts/verify-native-face-inference.ps1` and `scripts/check-native-face-inference.mjs`. The normal release executable is unchanged by this test-only addition. This supersedes the earlier statement below that live model inference was not retested; ordinary file-picker/setup-button acceptance, recognition accuracy and Open Photo interoperability remain unverified.

Verified locally on November 13, 2026: 8 shared-library tests, 53 Offline native tests (2 optional Ollama tests ignored), 110 frontend tests, TypeScript/production bundling and the normal Windows release build pass. Generated-fixture environment overrides were not activated; live model inference, native interactive setup, exact Rust 1.92 and Open Photo interoperability were not retested. Only synthetic cache/model bytes were used; no private archives, model downloads, GitHub push or remote workflow was involved.

Offline's face-model readiness and binary-loading paths now call the shared `verify_asset` implementation with existing pinned YuNet/SFace digests and byte sizes. Loading verifies the in-memory bytes that are returned through IPC, without reopening the path after verification. Existing regular-file/symlink/size checks remain. Unsupported pinned sizes reject before allocation; ZIP authentication and encrypted family data are unchanged. The streaming downloader retains its existing digest checks, and the renderer still independently verifies received model bytes. No new model, network service, storage migration or inference backend is enabled.

Native synthetic coverage checks readiness and loading against valid bytes, same-size corruption, oversized and truncated files. This work does not by itself establish Open Photo adoption, actual shared ONNX inference, recognition accuracy or interactive native acceptance. Open Photo is unchanged.

Shared-library follow-up: model-aware cosine similarity is implemented and passes six standalone Rust tests, including extreme numeric scales and incompatible-space rejection. Neither app calls this scoring API yet; adopting it requires verified model/tokenizer/preprocessing identities. No model inference, app release build or remote CI was run for this unused API addition. The shipped v0.27.0 executable remains unchanged.

## v0.27.0 — First Offline adapter adoption

Local verification: 4 shared-crate tests, 53 Offline native tests (2 optional Ollama tests ignored), 110 frontend tests, TypeScript/production bundling and the normal Windows release build pass. Generated-fixture environment overrides were not activated; exact Rust 1.92, live Ollama inference, native interactive acceptance and actual shared ONNX inference were not tested. Public/private model assets were not downloaded or analyzed. No GitHub build was triggered. The on-demand Windows job now explicitly tests the shared crate because path-dependency tests are not run by the app's Cargo test command.

Offline now depends on the portable crate and uses `validate_vector` for native Ollama text/image outputs. Zero, nonfinite and incompatible-length vectors reject before ranking. Existing model revisions, prompts, runtime choice, ZIP checks and encrypted workspace storage remain intact. The crate's `EmbeddingSpace` identity is not yet wired into model discovery, and Open Photo is unchanged. This is shared validation adoption, not shared ONNX inference, cache interoperability or an accuracy claim. The next adapter step needs approved model/tokenizer/preprocessing identities and actual public-fixture text/image inference in both apps.

## Shared contract foundation

`crates/local-ai-contract` now contains a dependency-free portable Rust contract for model-bundle/tokenizer/preprocessing/dimension identity and finite vector validation/normalization. Three standalone Windows Rust tests pass offline. The initial foundation did not activate inference or alter v0.26.1; current Offline validator adoption is described above. See its README for adoption, provenance and verification limits. Open Photo remains unchanged. Next comes adapter adoption and a common public-fixture inference test; no actual cross-app model output equivalence is claimed.

Scope: Offline `8ce4ca6` and the local Open Photo repository at `f4fc04e`. Neither repository had uncommitted changes at the start. No private archives/photos or user application databases were opened. Open Photo was inspected read-only; no remote GitHub heads were fetched.

## Findings and correction

Offline's newest change raises `rust-version` to 1.92 and records compiler versions in the on-demand Windows workflow. There is no native `ort` dependency or activated shared AI backend in Offline yet. Its existing model/search behavior is unchanged by that tooling commit. The documentation distinguishes newer-compiler verification from exact-minimum verification; no additional defect was found in those edits.

The embedded bundle validator assumed every runtime entry was an object with a string name. Null or malformed entries could throw rather than return false. It also accepted duplicate filenames, including case variants that are ambiguous on Windows. v0.26.1 validates entry shape before accessing fields and rejects case-insensitive duplicates. Regression coverage includes malformed entries, duplicates and a mismatched model identity. Detection already caught parser exceptions and disabled the optional bundle, so this fix is validation hardening, not evidence of remote code execution or archive disclosure.

## Integration boundaries

- Open Photo's current semantic backend uses native ONNX Runtime `2.0.0-rc.15` with DirectML policy and OpenCLIP text vectors of dimension 512. Offline's optional MediaPipe EmbeddingGemma adapter requires 768 dimensions, its own prompts and a backend/model-specific revision. Equal dimensions alone would not establish compatibility. Do not reuse existing vectors across these models.
- Open Photo's embedding database stores local paths and vectors in SQLite. Offline's protected family workspaces require owner/generation-bound encryption, credential rotation and deletion/backup handling. Reuse inference implementation where appropriate; do not adopt this plaintext persistence path for protected archives.
- Open Photo accepts source-photo paths. Offline reads untrusted ZIP members with bounded decoders and verified source sessions. A shared inference layer should receive validated bounded pixels/bytes, not bypass archive checks or pass arbitrary member paths to filesystem APIs.
- Keep global public model/runtime assets distinct from private per-family vectors and names. Backend cache identity must include model digest, tokenizer/preprocessing and revision; switches must invalidate incompatible indexes.

Before activating a shared backend: pin model/runtime/tokenizer provenance and licensing; establish one explicit inference contract; verify preprocessing and cross-modal similarity with public/synthetic fixtures; test CPU fallback and actual Windows inference; retain encrypted index boundaries and source/input gates. The face-index page/key codecs remain unintegrated, with transactional storage and complete backup/restore still pending.

This review does not establish exact Rust 1.92 compatibility, production security or full Open Photo interoperability. Existing native test evidence is documented in `RUST_TOOLCHAIN.md`; no native source logic changed in this patch.

## Patch verification

v0.26.1 passes all 110 frontend tests across 21 files, TypeScript, production bundling and the normal local Windows release build with installed Rust 1.99.1. Native unit tests were not repeated for the frontend validator patch; the preceding tooling checkpoint records 53 passing native tests and 2 optional ignored tests. No real shared-backend inference, model download, exact-minimum compiler test, private fixture or native interactive acceptance was performed. No GitHub workflow was triggered. The face-index foundations remain unintegrated.
