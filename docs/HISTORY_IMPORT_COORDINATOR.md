# Encrypted history import coordinator — v0.34.0

`HistoryImportSession` connects the native batch protocol to encrypted history storage as an explicit one-batch service. It is not called by import controls yet. Existing feed/message/data views and normal ZIP imports still use bounded previews.

```ts
const session = await HistoryImportSession.open(owner, snapshot, key, controller.signal);
const progress = await session.step(originalZipPath);
```

There is no background loop. A caller must own the abort controller, stop the session on lock/switch/replacement, and request subsequent steps deliberately. Each step receives the original filesystem path; the default transport binds its first path and rejects retargeting. Paths and native tokens are not persisted in receipts or cursors.

The default transport reserves an ephemeral context-bound native source, verifies it once and reuses its locked handle/directory order across windows. Abort signals send native cancellation even during verification; late reservations are released without opening a file. Errors and EOF release the source. A failed encrypted EOF commit can reopen and verify again for retry. Once committed, a completed session closes its transport. Callers must abort abandoned sessions, including after validation/storage failures, before leaving their workspace.

Cancellation is cooperative: checks surround 1 MiB hash reads, native I/O, directory entries, 16 KiB decompressed chunks and record visits. An OS call or one bounded 4 MiB JSON/HTML parse must finish before its next check. Four reservations may exist at once; cancelled busy jobs retain capacity until the worker exits. Context-bound tokens protect routing, not saved-data access: the workspace encryption key is still required.

## Authentication and retry safety

Opening authenticates a private copy of the saved snapshot, validates its archive schema and verified source fingerprint, and binds the store to that saved revision/generation. Mutating the caller's snapshot cannot retarget a session. A profile ID alone is insufficient; the owner-bound workspace key is required. No encryption key is sent to the native reader.

Each step reads an authenticated checkpoint and uses exactly its cursor. Existing generic history or another reader revision is refused without conversion/deletion. Responses must match owner, generation, source, parser, logical document position, candidate count and valid forward continuation. Canonical post/message/data shapes, timestamps, member paths, count and UTF-8 size bounds are checked before storage.

Native protocol v2 supplies raw record ordinals and logical document indexes. The coordinator checks ordered source positions and recomputes every top-level record ID from parser revision, source digest, ZIP entry, member path and ordinal. A shared fictional Unicode fixture is checked independently by Rust and TypeScript. This protects source-position identity and retries; it does not implement semantic duplicate reconciliation across different exports.

Records, their diagnostic receipt and next cursor commit in one IndexedDB transaction with the expected checkpoint. Overlapping calls on one session are refused; competing sessions cannot both commit the same checkpoint. Failed writes preserve the previous cursor/page set, so retry starts at the same source position. A completed candidate walk does not request more native data.

## Persistent receipts and recovery

Reader pages encrypt `{version: 2, records, receipt}`. Receipts include parser revision, exact input cursor, candidate/document position, ZIP member metadata and any diagnostic. The manifest authenticates the reader revision. Generic append cannot bypass an established reader checkpoint. Legacy array pages remain readable.

Social-record counts exclude receipts. Record arrays remain capped at 500 records and 1 MiB UTF-8 JSON. Receipts have a separate 16 KiB limit and stored page envelopes are bounded to 1 MiB + 32 KiB. `HistoryStore.receipt(page)` reads one authenticated receipt with the same workspace checks as page reads. Diagnostic codes remain encrypted at rest and survive resume/recovery; they must be presented in future import coverage reporting.

Receipt-bearing history uses backup version 4 with a distinct authenticated domain. Preview versions 1/2 and legacy history version 3 remain supported. Version-4 metadata cannot be downgraded to bypass receipt handling. Existing 48 MiB combined-ciphertext / 4,096-page single-file recovery limits remain; larger streaming/multipart recovery is unfinished.

Vault schema 3 is a writer-compatibility gate. It preserves existing ciphertext and the old encryption namespace, but older executables cannot reopen the upgraded live vault. This prevents older PIN-change/import code from dropping authenticated reader metadata. Keep an independent backup before testing if downgrade access matters. The family catalog remains a separate localStorage store with existing staged/compensated updates, not a cross-store atomic transaction.

## Not enabled or verified yet

- Import controls, coordinator UI lifecycle ownership and aggregate coverage summaries remain unwired. v0.36.1 adds a read-only Saved history viewer with bounded records and per-batch receipts; timeline, conversations and search still use previews.
- Native cooperative cancellation and verified-source reuse are implemented. Each window still reparses its bounded source document; large-archive performance/memory acceptance remains pending.
- Nine isolated native WebView2 checks pass with actual IPC and encrypted coordinator commits from a fictional ZIP. The factory's injectable transport observes commands while forwarding every call to real native IPC. Interactive recovery, crash/power-loss recovery and independent security review remain pending. Earlier Edge checks used a mocked native provider and retain that narrower scope.
- Cursor exhaustion means the candidate walk ended, not universal decoding of every source field. Existing text-file, clipping/layout limits and explicit skipped-file diagnostics still apply.

See [current verification](VERIFICATION_0.34.0.md), [coordinator foundation verification](VERIFICATION_0.33.0.md), [native protocol](NATIVE_HISTORY_READER.md), [recovery formats](HISTORY_BACKUPS.md) and [roadmap](ROADMAP.md).
