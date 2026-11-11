# Workspace image indexes

v0.7.0 replaces the eight-image search sample in the app with a saved index of supported images from a ZIP selected for the workspace.

Choose Build or resume image index. The app scans the ZIP, describes each supported image with the local Moondream model, and embeds its description with EmbeddingGemma. Progress reports processed candidates and skipped members. Stop image indexing finishes the current native call and schedules no further images. Resume uses completed images. Protected workspaces can also recover from their last saved checkpoint after restart.

Search images ranks the saved descriptions and vectors. It does not require selecting or reopening the source ZIP for each query. Results show original archive member paths. Generated descriptions can be wrong. Ranking is semantic similarity to captions, rather than a guarantee of visual identity.

## Supported inputs and source checks

JPEG and PNG members must be at most 4 MiB with header dimensions of at most 25 megapixels. Unsafe paths, unsupported headers and oversized members are skipped. Scans retain the existing 250,000-entry ZIP limit. Damaged members that cannot be read are skipped. A local model failure stops indexing so it can be retried.

The source ZIP is hashed before processing and verified again before saving. Changes to the source or either model require rebuilding. Archives are opened read-only and members are not extracted. Image sources are explicitly selected for the active workspace and can be a separate media ZIP from its text archive.

## Persistence and isolation

Completed captions, source metadata and compressed vectors are stored in the workspace archive. A saved workspace encrypts them with the same key and authenticated owner binding as posts and messages. Session-only workspaces keep their image indexes in memory. Older saved archives remain readable.

Locking or switching removes decrypted search state from the interface. A native model call already in progress may finish in the trusted local Ollama service. Interrupted partial indexes in protected workspaces recover from the last saved checkpoint; session-only checkpoints remain in memory. Image search previews are implemented in v0.8.1. Large-library performance, direct image embeddings, additional formats and inline timeline media remain future work.

## Verification

Local Windows checks pass 17 frontend tests, 18 Rust tests and a native executable build. Synthetic native acceptance scans nine valid images, a damaged member and an unsafe path. It stops/resumes processing, retrieves the ninth image beyond the former sample, encrypts the completed index with a PIN, and searches again after restart without reattaching the image ZIP.

All fixtures are generated shapes and synthetic text. These checks do not establish search accuracy for arbitrary Facebook media.

See [source-verified image previews](IMAGE_PREVIEWS.md) to open a search result from its original ZIP.
