# Reviewing repeated records in Saved history

**Item 04 · v0.45.0 development preview.** Review possible repeats in one verified import. Offline preserves every occurrence, the original archive, search results and dashboard totals.

## What the paired exports show

The [paired export test](../src-tauri/src/social_history.rs) builds three fictional ZIPs with the same 507 records each. In each ZIP the text “Zoë & 橋 🌿” followed by a line break and “Deux” appears in a post, an account record and two parts of one chat. All four have the same person and timestamp. “Note 1” also appears in all four files, this time without a date.

Grouping by text alone would put eight records into two groups. Keeping one per group would discard six records. The rules below suggest just one pair per ZIP, the two dated messages. Even that pair could be an intentional repeat. Keep all 507 records available.

## How to review

1. Unlock the profile and open **Saved history → Review possible duplicates**. This starts a local scan. You can cancel it or review a paused import. Resume the import first if you want to include any remaining files.
2. Browse matches from newest to oldest. Each row shows the type, author or sender, date, excerpt and number of occurrences. Use **Next** and **Previous** to move through groups or occurrences in sets of 25.
3. Select a group to read the shared text and compare file paths, formats, ZIP entries and record numbers. Posts also show available engagement counts. If counts differ or one copy lacks a count, Offline flags the difference and keeps each value with its source.
4. Choose **View source** to see one saved record and its batch and row. **Back to comparison** restores your place and keyboard focus.
5. Use **Keep separate** to dismiss a group until you leave the review. **Undo** restores the last dismissal. Opening another section or locking the profile clears the review. No records are deleted or merged.

## Matching rules

The scan covers one profile, archive generation, verified ZIP digest and saved checkpoint. It requires a validated reader receipt, entry number and source ordinal. Legacy rows without that evidence are excluded. A repeated read of the same source position counts once.

- Compare posts with posts and messages with messages. Require at least two distinct ZIP entries. A batch boundary is not a new source. Leave account records out of the scan.
- Require equal, valid saved timestamps in seconds, the same nonempty author or sender, and identical nonempty saved text. Preserve case, whitespace, emoji and line breaks. Skip known clipped fields and placeholder identities. Skip media, attachments and references to them until there is a reliable way to compare those items.
- Messages also require the exact validated conversation folder. Matching chat titles alone can join different people. For HTML, explain that timestamp precision can vary. Saved timestamps can also lose subsecond detail.
- Use the source record ID to locate an occurrence. For matching, use a separate key with the kind, conversation folder when applicable, timestamp, person and text. Engagement is evidence for comparison and can vary between copies.

## Local processing and limits

The [saved page reader](../src/saved-pages.ts) authenticates one batch at a time and supplies its reader receipt. The [review scan](../src/duplicate-review.ts) first groups source positions by SHA-256 of the matching fields. It reads potential matches again and compares the exact fields, even when digests agree. The returned index contains positions, source IDs, timestamps and difference flags. The interface reads text only for the visible page. No review data is written to disk or included in backups.

The scan allows up to 65,536 eligible positions and 4,194,304 UTF-16 code units of distinct keys during exact comparison. Exceeding either limit stops review and reports how many complete batches were scanned. Partial suggestions are withheld. This limit is independent of the import and backup budgets. Fields ending in the ellipsis character are conservatively skipped because the reader uses it for clipping. A genuine ellipsis can therefore exclude a match.

Offline verifies the checkpoint before displaying each page or opening a source. If another window changes the saved history, the next read stops and offers a fresh scan. Locking, switching profiles or leaving review cancels active reads.

## Acceptance checks

| Fictional case | Expected result |
| --- | --- |
| Each paired HTML, JSON and mixed ZIP after restart | One two-message suggestion per ZIP, 507 records retained, correct source entries and ordinals |
| Same file across the 500-record boundary, same text in different chats, or missing date | No suggestion for these pairs |
| Two dated posts in distinct entries with different view counts | Show both counts and both sources. Dashboard coverage and totals are unchanged |
| Three matching occurrences, two in one document | One group with every occurrence available. No arbitrary winner |
| Forced digest collision or two clipped texts with the same prefix | No false match |
| Keyboard navigation, keep separate, undo, source visit and return | Correct page and focus restored, no record hidden outside review |
| Lock during a read, new checkpoint, cancellation, memory limit | No stale details or misleading completion, no saved review data |
| Backup and restore after review | Identical import counts, source IDs and resumed checkpoint |

Cross-archive comparisons and persistent decisions need a separate storage and recovery design. Only consider a deduplicated dashboard after people can review, reverse and audit each decision.
