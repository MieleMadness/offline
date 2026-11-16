# Native history batch reader — v0.32.0

The registered `read_history_page` command is a Windows development foundation. It is not called by the import screens, does not write IndexedDB, and does not remove normal preview limits. It prepares the producer side of incremental history importing; the encrypted import coordinator and page-backed views remain unfinished.

## Request and source validation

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

The native source-lock guarantee is currently Windows-only. Other platforms refuse this command rather than claim a stable verified source. The implementation rehashes the entire ZIP and rescans metadata on each call. It reparses one bounded source document for each window; it is not a persisted or streaming parser and may be slow on large archives. Cooperative cancellation during hashing and verified-source session reuse remain prerequisites for UI integration.

## Response and continuation

Each response echoes `owner`, `epoch`, `sourceSha256` and `parserRevision` (`offline.facebook-records.v1`), reports `candidateFiles`, and identifies the selected `document` by ZIP `entryIndex`, `sourcePath` and format. It returns `records`, `nextCursor` and an optional `diagnostic`. An empty archive can return a null document/cursor and no records.

At most 500 records and 1 MiB of UTF-8 JSON-encoded **record-array** data are returned. Context, cursor and document metadata are additional bounded fields. A cursor can continue inside a document; it advances over empty source entries without shifting provenance. A record that alone exceeds the page budget rejects the request instead of being silently skipped.

Records have `{kind, id, value}`. The 64-character SHA-256 `id` binds parser revision, source digest, ZIP directory position, normalized member path and raw source ordinal. It distinguishes duplicate member positions and is stable for retries against the same parser/source. Use this top-level ID for history identity; legacy IDs inside canonical values remain provenance fields. This is not semantic deduplication or multi-export reconciliation.

- `post`: value is the existing canonical post shape.
- `message`: value contains `conversationId`, title, participants, `sourcePath` and a canonical `message`.
- `data`: value contains `categoryId`, `categoryLabel` and a canonical account/activity `record`.

The cursor is a bounded, versioned hint containing parser revision, owner, generation, source and document/ordinal position. Its fields are validated, but it is **not a native authorization token or cryptographic proof that earlier pages were consumed**. A future coordinator must store it in the authenticated encrypted checkpoint, use exactly that checkpoint on resume, verify echoed context and reject stale/replayed responses. Possession of a profile ID or cursor does not unlock protected data. Future changes to record ordering, interpretation or identity must advance the parser revision so old cursors fail closed.

## Coverage and limits

The producer bypasses preview-only aggregate caps for posts, messages, conversations, data records and candidate-file count. It retains the 4 MiB decoded text-file limit and the existing adapters' text clipping, bounded participants/media references, known layouts, timestamp rules and generic account-data fallbacks. HTML remains UTF-8 only. Unknown/localized layouts, nested data fields and very large individual export documents are not universally decoded; this is not lossless full-archive compatibility.

`text-file-too-large`, `invalid-json`, `unsupported-html-encoding` and `no-recognized-records` diagnostics are explicit per-document outcomes. A zero-record batch can still advance. Unsafe directory names, decode/read integrity failures, malformed cursors and oversized individual records reject the call. A null next cursor means the candidate walk ended, not that every source field was successfully decoded. Diagnostics must survive encrypted import and be shown in coverage reporting before full-history UI is enabled.

## Remaining integration

1. Authenticate the active saved workspace/checkpoint before requesting a batch. Bind responses to that generation and verified source, and cancel/ignore all work on lock, switch or replacement.
2. Commit each validated batch and its exact next cursor atomically through `HistoryStore`, with retry deduplication and durable diagnostics. Never load all pages into one React object.
3. Add cancellable native source sessions and measure large-archive costs; current hashing has no cooperative cancellation.
4. Exercise actual Tauri IPC, crash/resume, quota failure, complete recovery and page-backed views in native WebView2. Larger streaming/multipart backups are still needed beyond the bounded version-3 recovery format.

See [verification](VERIFICATION_0.32.0.md), [incremental history](INCREMENTAL_HISTORY.md) and [roadmap](ROADMAP.md).
