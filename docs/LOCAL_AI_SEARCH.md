# Offline — Optional local AI search (v0.38.0 preview)

## Start with keyword search

Open **Search library** and use the top search box. This is instant and does not require Ollama, any AI model download, Internet access or an index. It searches recognized posts, Messenger messages and account records for the currently unlocked family profile.

## Build a semantic text index

Open **Local AI search**. Offline automatically selects the packaged MediaPipe provider when it detects an approved local model bundle. The ordinary preview ships without that bundle. For AI search in the ordinary preview, run Ollama locally at `127.0.0.1:11434` with `embeddinggemma-2:440m`. Use **Check models** in the Ollama setup panel to check whether the model is ready. Downloading the model requires network access. Keyword search remains available with either setup and with AI disabled.

Choose **Build text index**. Offline splits recognized records into overlapping Unicode sections and embeds up to 16 at a time. The limit is 20,000 sections. The progress bar counts processed sections. The text below it identifies the last saved section.

- **Pause indexing** finishes the current batch and saves it. Wait for the confirmation before closing. Offline also saves the first batch and then saves after another 256 sections or 60 seconds, whichever comes first at a batch boundary.
- **Resume text index** continues from the saved section after reopening and unlocking the same profile. Leaving Search, locking or closing can discard work since the last save. Session-only progress disappears when the session ends. Older previews without a ZIP fingerprint can still build complete indexes. Import the original ZIP again to enable partial saves.
- **Check text index** verifies the complete index against the current text and model and starts a new build if needed. Changing the ZIP digest, ordered text or model invalidates a partial match. A replacement build preserves the previous completed index until the new one finishes. Only a matching complete index can answer queries.

The encrypted snapshot protects both indexes with the profile key. Saves check the workspace generation and revision. Encrypted backups include partial progress and older backups remain readable. Both sets of encoded vectors share 48 MiB. The preview and history backup limits also apply. If a save fails, the previous committed snapshot remains available. Keyword search works independently.

Enter a search phrase and select **Search text**. The query is embedded locally and compared with cached vectors. Results rank recognized source records and include short matching excerpts. Results are approximate and can be wrong; verify important details against the original archive. Indexing can include sensitive message and account content from your **unlocked** profile. Lock the profile or use separate Windows accounts for stronger isolation.

## Image search (experimental)

Select **Search images in ZIP**. If disconnected, choose the original ZIP for this profile. Offline compares its SHA-256 digest with the saved fingerprint and searches through the verified handle. Older previews without a fingerprint require a new import. The packaged provider compares up to 24 JPEG/PNG photos from the first 250 candidates. The Ollama fallback considers up to eight supported JPEG/PNG photos. Both limit each photo to 4 MiB and 25 megapixels. The local EmbeddingGemma 2 model creates image vectors and ranks them against your text query in one shared embedding space. It does not generate photo captions. Unsupported HEIC, video, GIF, WebP and other formats are not indexed by this feature.

### Resume a bundled photo search

Start a search, choose **Pause photo search** and wait for the saved count. After reopening the encrypted profile, enter any search phrase and select **Resume photo search**. Reconnect the original ZIP when prompted. The count includes unreadable photos so they do not shift the restart position. A complete index answers new queries after Offline verifies the ZIP and its ordered photo list again.

Offline saves the first position, every four additional positions and the final or paused position. A lock, profile switch or exit can discard work since the last committed save. A session-only profile keeps progress in memory. Protected backups include the image index. Each save checks the profile revision and recovery size limits.

The encrypted index holds up to 24 Float32 vectors or skip markers. The encoded vectors take at most 96 KiB before metadata and backup overhead. The index stores hashes of the ZIP and ordered member identities, the model revision and a format version. It contains no original pixels, live connection handle or search phrases. Changes to the source, ordering or model require rebuilding. The eight-image Ollama path continues to compare images per query.

## Offline boundaries

The native client uses an explicit loopback Ollama address, disables proxies and redirects and bounds native response sizes; model acquisition is opt-in. No archive data is intentionally uploaded to remote services. Ollama is a separate local process: its logs, memory, model download settings and other processes are outside Offline's protection. Local AI is not required to browse a family export.

## Testing and known limits

Synthetic frontend tests cover long Unicode records, late messages, compressed-vector ranking, invalid index metadata, owner-bound encryption and wrong-owner rejection. Synthetic Rust tests cover local image bounds and invalid native inputs. Full real-model inference, 10k+ actual social records, disk quota, performance and Windows family isolation must be tested before general release.


## Apache 2.0 notices and the future offline installer

The selected **EmbeddingGemma 2** model is Apache-2.0 licensed; the complete license is preserved in `third_party/licenses/Apache-2.0.txt` and its provenance in `THIRD_PARTY_NOTICES.md`. See `docs/AI_MODEL_DISTRIBUTION.md` for an embedded, no-Ollama Complete installer roadmap. **The v0.15.1 development build still uses a separately installed Ollama runtime and model; no fully standalone AI installer has been produced.**


## v0.17.0 staged in-app AI adapter

A future approved Complete build can run text embedding inside the app via MediaPipe Universal Embedder with local WASM and model files. When a verified staged bundle is present, the text-indexing UI selects it over Ollama and identifies the provider. Normal development builds intentionally lack the model and continue using separately installed Ollama. The bounded embedded image path was added in v0.18.0. Real Windows model execution and air-gapped installer testing remain pending. See [embedded runtime plan](EMBEDDED_AI.md).


## v0.18.0 — Local photo similarity in a future Complete build

With an approved packaged EmbeddingGemma 2 text/vision model, the **Search images in ZIP** action compares up to **24 JPEG/PNG photos** from the current family's original export to the text query using local image embeddings. The native reader enforces 4 MiB and 25 MP limits; the directory scan stops after 250 candidate photos. Version 0.38.0 adds the bounded recovery described above. In the ordinary development build, no model is bundled and the local Ollama fallback still examines at most eight supported photos. Neither feature contacts a cloud AI service to process archives. See [model staging gates](EMBEDDED_AI.md).
