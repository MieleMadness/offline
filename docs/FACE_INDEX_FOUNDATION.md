# Encrypted face-index pages — unintegrated foundation

The face-index page codec is implemented in `src/face-index-page.ts`. It is not imported by the application and does not enable full-library indexing. The v0.26.0 executable and release labels remain unchanged.

The foundation now also generates a separate random 256-bit index data key, wraps it with the workspace credential key, reopens it as non-extractable, and supports rewrapping under a new credential without rewriting page ciphertext. A separate authenticated key-wrapper domain binds owner, generation, source and model. Raw temporary key bytes are cleared. The old wrapper is not mutated; failure leaves it usable. This is a cryptographic primitive, not an integrated PIN-change feature: the future store must atomically commit the new wrapper and credential snapshot, handle concurrent writers, and clean up replaced/deleted generations.

Follow-up verification passes TypeScript and 109 frontend tests. Tests verify non-extractability, unchanged page ciphertext after rewrapping, old-key rejection of the new wrapper, continued validity of the untouched old wrapper, owner/generation/source/model substitution, malformed wrapper lengths, tampering and wrong-key rewrap failure. The executable and native code are unchanged; Windows builds/tests were not repeated for this unintegrated work.

Pages contain at most 24 photos, 20 faces per photo and 1 MiB encoded JSON. Each photo has an exact archive member, photo hash and bounded normalized vectors/crops. A successfully scanned photo with zero faces can be recorded; errors must remain distinct from successful empty results in the future indexer. Thumbnail/name fields, duplicate member paths and traversal are rejected.

AES-GCM additional authenticated data has its own face-index domain and binds owner, archive generation, source SHA-256, model revision and page number. The encrypted envelope contains only version, IV and ciphertext. The caller must supply the authenticated workspace key and independently verify the source ZIP. The codec does not authenticate a workspace snapshot or selected ZIP itself. Decrypted buffers are cleared after parsing; returned objects remain caller-managed sensitive memory.

Tests verify round-trip, empty detections, owner/generation/source/model/page substitution, wrong keys, ciphertext tampering, malformed vectors, traversal, duplicate members, unexpected thumbnail fields and batch limits. The initial strict TypeScript check caught a possibly undefined byte access in a test; that assertion was corrected without bypassing the compiler. TypeScript and 107 frontend tests pass. Native code and the delivered executable are unchanged; Windows tests/build were not repeated for this unintegrated module.

Next requirements before exposing full-library indexing:

1. Dedicated transactional face-index stores and authenticated manifests/checkpoints, separate from history's single checkpoint. Include stale-writer rejection, cancellation and source/model continuity.
2. Integrate the wrapped-key primitives into atomic credential rotation, owner/generation deletion and replacement cleanup. Do not persist these pages directly under a credential key.
3. Complete encrypted backup/restore and corruption recovery before treating an index as durable user data.
4. Native source-bound paginated scanning, explicit failure accounting, deduplication and resumable progress.
5. Bounded page-backed matching/search, lock/profile-switch cleanup, real WebView2 acceptance and accuracy/performance calibration.

All fixtures are fictional. No private archive or image was accessed. No model download or GitHub workflow was triggered for this work.
