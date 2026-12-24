# Native history batch reader — v0.34.0, protocol v2

The Windows reader is a development foundation. The backend coordinator now uses ephemeral verified-source sessions by default; import screens do not yet call the coordinator. Native commands never write IndexedDB or remove normal preview limits. UI integration and page-backed views remain unfinished.

## Default session transport

1. `reserve_history_source({owner, epoch, expected})` validates context and returns a random ephemeral token.
2. `open_history_source({token, path, owner, epoch, expected})` runs on a blocking worker. It opens a regular ZIP read-only with Windows deny-write/delete sharing, verifies SHA-256 and caches the validated ZIP/directory order using that same handle. A [live media connection](#sharing-a-live-media-connection) to the same file is used instead when there is one.
3. `read_history_source({token, owner, epoch, expected, cursor})` reads a bounded window from that verified handle. No path or hash rescan is needed for later windows.
4. `cancel_history_source({token, owner, epoch, expected})` signals a worker or releases an idle handle. EOF/errors retire the session automatically; missing-token cleanup is idempotent.

Tokens are bound to workspace/generation/source and reject overlapping native work. They are routing capabilities for an explicitly opened original file, not encryption keys or proof of workspace authentication. The coordinator still authenticates saved data with its AES key. Tokens and filesystem paths exist only in memory.

At most four reservations exist, including cancelled busy workers until their leases exit. Cancellation is checked around 1 MiB hash reads, native read/seek operations, directory entries, 16 KiB decompressed chunks and record visits. It cannot preempt one OS call or a bounded 4 MiB JSON/HTML parse. Directory sorting and other bounded processing finish before the next check. The ZIP and validated directory order are cached; each window still reparses one bounded document. Large-archive performance and memory are not established.

The renderer transport releases late reservations, signals cancellation during opening/reading and rejects retargeting. It releases EOF before encrypted commit, allowing a failed commit to reopen/verify for retry. UI callers must abort abandoned sessions on lock/switch/replacement before these services are exposed in controls.

## Sharing a live media connection

Opening a ZIP with very many entries [can block for seconds](ACCEPTANCE.md#import-timing-and-windows-file-opens). If the app already holds a media connection to the same path string and expected SHA-256, history reads through it without opening or hashing the file again. That connection hashed the whole file on the handle it still holds, and Windows has refused writes and deletion since. Any other case opens and hashes the file as described above.

History keeps its own position and asks the connection for one read of up to 64 KiB at a time. Every reader of a connection waits in arrival order, so a gallery and an import cannot starve each other. History waits while a single gallery operation finishes. Locking, closing the connection or reloading ends the shared session. The next read fails with a specific error and returns no page, so saved batches stay complete.

A blocked open cannot be interrupted. The renderer stops waiting as soon as the user cancels, and the native worker discards its result when Windows returns. The worker keeps one of the four reservations until then.

## Legacy one-shot request and shared source validation

```ts
invoke("read_history_page", {
  path,       // original ZIP path; never persisted in the returned cursor
  owner,      // active workspace ID
  epoch,      // saved archive-generation UUID
  expected,   // lowercase SHA-256 from the verified original import
  cursor,     // null for the first batch, otherwise the returned opaque string
});
```

Every call validates context/cursor fields, opens the ZIP read-only with Windows deny-write/delete sharing, verifies its entire SHA-256 and reads through that retained handle. It does not reopen the path after hashing. All ZIP member names are checked before any candidate content is decoded, including unsafe names after the selected document. The existing 250,000-entry archive ceiling remains. No members are extracted and imported HTML is never executed or fetched.

The native source-lock guarantee is currently Windows-only. Other platforms refuse verified reading rather than claim a stable source. The legacy `read_history_page` command remains registered for compatibility and rehashes/rescans on every call without cooperative cancellation; the default coordinator uses the new session commands instead. Both retain the same protocol and parser limits.

## Response and continuation

Each response echoes `owner`, `epoch`, `sourceSha256` and `parserRevision` (`offline.facebook-records.v2`), reports `candidateFiles` and logical `documentIndex`, and identifies the selected `document` by ZIP `entryIndex`, `sourcePath` and format. It returns `records`, `nextCursor` and an optional `diagnostic`. An empty archive can return a null document/cursor and no records.

At most 500 records and 1 MiB of UTF-8 JSON-encoded **record-array** data are returned. Context, cursor and document metadata are additional bounded fields. A cursor can continue inside a document; it advances over empty source entries without shifting provenance. A record that alone exceeds the page budget rejects the request instead of being silently skipped.

Records have `{kind, id, sourceOrdinal, value}`. The 64-character SHA-256 `id` binds parser revision, source digest, ZIP directory position, normalized member path and raw `sourceOrdinal`. The coordinator recomputes this identity and checks strictly increasing positions against the exact authenticated input/output cursors. IDs distinguish duplicate member positions and remain stable for retries against the same parser/source. Use the top-level ID for history identity; legacy IDs inside values remain provenance fields. This is not semantic deduplication or multi-export reconciliation. Protocol v1 cursors are deliberately rejected.

- `post`: value is the existing canonical post shape.
- `message`: value contains `conversationId`, title, participants, `sourcePath` and a canonical `message`.
- `data`: value contains `categoryId`, `categoryLabel` and a canonical account/activity `record`.

The cursor is a bounded, versioned hint containing parser revision, owner, generation, source and document/ordinal position. Its fields are validated, but it is **not a native authorization token or cryptographic proof that earlier pages were consumed**. The coordinator stores it in the authenticated encrypted checkpoint, uses exactly that checkpoint on resume, verifies echoed context and rejects stale/replayed responses. UI callers must own its unlocked session and cancellation signal. Possession of a profile ID or cursor does not unlock protected data. Future changes to record ordering, interpretation or identity must advance the parser revision so old cursors fail closed.

## Coverage and limits

The producer bypasses preview-only aggregate caps for posts, messages, conversations, data records and candidate-file count. It retains the 4 MiB decoded text-file limit and the existing adapters' text clipping, bounded participants/media references, known layouts, timestamp rules and generic account-data fallbacks. HTML remains UTF-8 only. Unknown/localized layouts, nested data fields and very large individual export documents are not universally decoded; this is not lossless full-archive compatibility.

`text-file-too-large`, `invalid-json`, `unsupported-html-encoding` and `no-recognized-records` diagnostics are explicit per-document outcomes. A zero-record batch can still advance. Unsafe directory names, decode/read integrity failures, malformed cursors and oversized individual records reject the call. A null next cursor means the candidate walk ended, not that every source field was successfully decoded. Diagnostics must survive encrypted import and be shown in coverage reporting before full-history UI is enabled.

## Remaining integration

1. Wire the implemented [coordinator](HISTORY_IMPORT_COORDINATOR.md) into UI lifecycle: it authenticates the checkpoint, validates context/provenance and ignores late results after its signal is aborted. UI lock/switch/replacement must own that signal.
2. Expose the coordinator's atomic record/receipt/cursor commits through bounded views and coverage reporting. Retry protection and durable receipts are implemented; never load all pages into one React object.
3. Measure large-archive costs and cancellation latency. Cancellable cached native sources are implemented, but bounded document reparsing remains.
4. Extend the passing synthetic actual-IPC/encrypted-import checks to crash/resume, quota failure, complete interactive recovery and page-backed views in native WebView2. Larger streaming/multipart backups are still needed beyond the bounded version-3/4 recovery formats.

See [current verification](VERIFICATION_0.34.0.md), [original reader verification](VERIFICATION_0.32.0.md), [incremental history](INCREMENTAL_HISTORY.md) and [roadmap](ROADMAP.md).
