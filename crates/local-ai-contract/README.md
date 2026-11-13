# Shared local-AI contract — integration foundation

Dependency-free Rust library intended for the inference boundary between Open Photo and Offline. Offline v0.27.0 consumes its f64 vector validator in native text/image output handling. Open Photo has not adopted this crate yet. No runtime, model loading, filesystem, network or persistence is included. Embedding-space identity and native inference adapters remain future integration work.

`validate_vector` checks exact dimensions within 1–4096, finite values and nonzero content without mutating or normalizing outputs. Offline retains its existing model-revision logic; it does not fabricate tokenizer/model digests to populate the new identity contract.

`EmbeddingSpace` requires lowercase SHA-256 identities for a reviewed model bundle and tokenizer, a bounded preprocessing revision, and dimensions. The bundle digest must cover the text/vision model pair together; preprocessing identity covers prompts, tokenization, image transforms and output conventions. The adopting adapter must calculate and verify those identities from reviewed assets. This library validates their format, not their provenance or the correctness of inference.

Compatibility requires every field to match. Equal vector dimensions alone are insufficient. `normalize` rejects wrong dimensions, zero vectors and nonfinite values, uses an f64 accumulator for finite f32 extremes, returns a new vector, and leaves inputs intact. Device preference is not an embedding-space identity: CPU and GPU may share a space once real inference compatibility is verified.

Verification on November 12, 2026: three Windows Rust tests pass using installed Rust 1.99.1 with offline Cargo. Exact Rust 1.92 was not tested. Run `cargo test --manifest-path crates/local-ai-contract/Cargo.toml --offline`. No model/private-image access or GitHub build occurred. Existing app/frontend suites and release binaries were not rebuilt for this unintegrated crate.

Next: review the shared inference API and licensing/location, adopt the contract in adapters in both repositories, pin a common approved model/tokenizer/preprocessing bundle, and verify actual text/image outputs and CPU fallback using public fixtures. Keep Offline's verified ZIP reads and encrypted owner-bound storage outside the shared inference layer. The existing 512-dimensional OpenCLIP and 768-dimensional EmbeddingGemma indexes are not interchangeable.
