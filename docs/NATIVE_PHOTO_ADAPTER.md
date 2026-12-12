# Offline native photo search adapter

## Local scope

This is the CPU consumer for [Open Photo milestone 11](https://github.com/MieleMadness/Open-Photo/issues/128). It is a separate Rust library for blocking workers. The standard Offline build has no ORT dependency or new command. MediaPipe, Ollama, AI pack approval and encrypted family storage are unchanged. No existing vector is imported, rewritten or relabeled.

- The consumer depends on the Offline library with its opt-in `native-ai-host` feature. The host owns the verified original ZIP handle and source token. Use the expected SHA-256 from the owner's verified profile. Never accept a replacement hash from an unverified caller.
- `PhotoSearch::load` admits one session, holds the lease until the graphs drop and uses one intra-op thread on CPU. A shared environment survives session drops. Run on a blocking worker. Keep checking workspace generation, owner and cancellation through the supplied callback. A native graph already in progress can finish before cancellation is observed.
- The adapter checks source liveness at each inference boundary and uses Offline's member name and position checks, JPEG/PNG restrictions, 4 MiB limit and 25 MP limit. It rejects animated PNG, caps each side at 20,000 pixels, applies EXIF orientation and sends RGB to the shared engine. The decoder allocation limit is 256 MiB. That limit applies to the decoder, not total process memory.
- Results are in-memory only. The 512-value space has its own Offline revision. The owner must verify the source, model and family context again before any future publication. Document embedding, encrypted persistence, migration and rollback are outside this adapter. Existing 768-value spaces remain separate.

## Reproduce with synthetic inputs

The shared sources are unpublished. The two package trees are pinned at Open Photo commit `97670100cf46894288837c40f76fa18a031d7f8b`. Preparation reads committed blobs with lazy fetching disabled and refuses changed files. The adapter build verifies the hashes of both manifests, both libraries and the model registry. Generated sources under `crates/.open-photo` are ignored. Do not edit them or commit weights. The consumer has a separate Cargo lockfile.

Use a local checkout or full Git mirror containing the pinned commit, Rust 1.92 or newer, the cached Windows dependencies and the previously approved Open Photo Gemma test bundle. The test bundle is the directory containing the pinned tokenizer and ONNX assets. For a new reference, run in Open Photo's build environment with a fresh report path outside the model directory.

```powershell
$env:OPENPHOTO_GEMMA_BUNDLE = $verifiedGemmaDirectory
$env:OPENPHOTO_GEMMA_PHASE_OUTPUT = $newReference
$env:OPENPHOTO_GEMMA_PROFILE_LABEL = 'ordinary-test'
$env:OPENPHOTO_GEMMA_PROFILE_THREADS = '1'
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml --lib ai_gemma::profile_tests::native_cpu_phase_profile -- --exact --ignored --test-threads=1
```

In the Offline checkout run

```powershell
node scripts/prepare-native-ai.mjs $openPhotoCheckout
$env:OFFLINE_TEST_GEMMA = $verifiedGemmaDirectory
$env:OFFLINE_TEST_PARITY = $newReference
$adapter = 'crates/offline-native-ai/Cargo.toml'
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml --lib
cargo test --offline --locked --manifest-path $adapter --lib
cargo test --offline --locked --manifest-path $adapter --lib tests::synthetic_open_photo_parity -- --ignored --exact --test-threads=1 --nocapture
cargo clippy --offline --locked --manifest-path $adapter --all-targets -- -D warnings
cargo fmt --manifest-path $adapter -- --check
```

The optional test generates a fresh ZIP with a red square, a gradient and a checkerboard. It compares the RGB hashes and all 512 components of each image and query against Open Photo at tolerance 0.00001. It also cancels after vision inference, reuses the session, closes a source before returning a result and verifies the synthetic archive hash on cleanup. A passing run does not establish real-library quality, an installed memory budget or permission to enable the backend by default.
