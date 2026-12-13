# Reviewing repeated records in Saved history

**Design proposal for roadmap item 04.** Offline currently keeps every imported occurrence. The first review tool should help someone answer “Are these the same post or message?” without changing the archive, saved history, search results or dashboard totals.

## What the paired exports show

The [paired export test](../src-tauri/src/social_history.rs) builds three fictional ZIPs with the same 507 records each. In each ZIP the text “Zoë & 橋 🌿” followed by a line break and “Deux” appears in a post, an account record and two parts of one chat. All four have the same person and timestamp. “Note 1” also appears in all four files, this time without a date.

Grouping by text alone would put eight records into two groups. Keeping one per group would discard six records. The rules below suggest just one pair per ZIP, the two dated messages. Even that pair could be an intentional repeat. Keep all 507 records available.

## Proposed experience

1. Open **Saved history → Review possible duplicates** in the unlocked profile. Run only on request. Show progress, a cancel button and whether the scan covers a partial import. Explain that missing dates, attachments and account records limit coverage.
2. List possible matches by most recent date. Show the record type, author or sender, date and number of occurrences. Page groups and their occurrences in sets of 25. Use “No matches found in the records checked” for a completed scan with no candidates.
3. Open a group to compare every occurrence, including the original text, per-post engagement when available, source path, format, ZIP entry and record number. Label the reason for the suggestion. Flag differing counters. Never choose the larger number or fill in a missing count from another occurrence.
4. **View source** opens the exact saved record. Returning restores the group, page and focus. **Keep separate** dismisses a suggestion for this review only. **Undo** restores it. Closing the review clears decisions. There is no delete, merge or automatic adjustment of statistics.

## Candidate rules for the first implementation

Scope the scan to the current owner, archive generation, verified ZIP digest and saved checkpoint. Inspect only records with a validated reader receipt, entry number and source ordinal. Exclude legacy rows without that evidence. Treat a retried import of the same source position as a checkpoint concern, never as a second occurrence.

- Compare posts with posts and messages with messages. Require at least two distinct ZIP entries. A batch boundary is not a new source. Leave account records out of the scan.
- Require equal, valid saved timestamps in seconds, the same nonempty author or sender, and identical nonempty saved text. Preserve case, whitespace, emoji and line breaks. Skip known clipped fields and placeholder identities. Skip media, attachments and references to them until there is a reliable way to compare those items.
- Messages also require the exact validated conversation folder. Matching chat titles alone can join different people. For HTML, explain that timestamp precision can vary. Saved timestamps can also lose subsecond detail.
- Use the source record ID to locate an occurrence. For matching, use a separate key with the kind, conversation folder when applicable, timestamp, person and text. Engagement is evidence for comparison and can vary between copies.

## Local processing and limits

Use the [saved page reader](../src/saved-pages.ts) to authenticate one batch at a time. Extend the scan callback to pass the verified document reference. Keep a bounded in-memory map from a digest of the structured key to source positions. Re-read candidate rows and compare all fields before showing a match. Never treat digest equality as proof. Keep text out of the retained index, logs, storage and backup.

Check the revision before displaying a page or opening a source. If import resumes or the workspace changes, discard results and offer a fresh scan. Cancel on lock, profile switch or exit. Clear the review, including any text shown and dismissed groups. If the index reaches its memory limit, report incomplete coverage and the number of batches checked. Never present a limited scan as complete.

## Acceptance checks before enabling review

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
