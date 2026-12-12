# Importing Facebook HTML and JSON exports

Meta's Export/Download Your Information options include **HTML** and **JSON**. Their contents vary with account, selected categories, date range, media quality, export date and ongoing platform changes. The same app views must work for supported data from either format.

## Sources and evidence
- Meta's data portability documentation describes HTML ZIP files with an `index.html` and folders/media, versus machine-readable JSON: https://about.fb.com/wp-content/uploads/2020/08/Facebook-Comments-to-FTC-on-Data-Portability.pdf
- Meta describes centralized Accounts Center and profile-specific exports: https://about.fb.com/news/2023/10/manage-your-information-across-apps/

## Preview compatibility in 0.4.0

One ZIP per profile is active in memory. Reimport replaces it. The table lists synthetic coverage. A file count indicates readable input and does not guarantee extraction of any records.

| Input | What is covered | Known limits |
| --- | --- | --- |
| JSON posts | Arrays and selected post wrappers, nested post text, attachment counts | No media playback |
| HTML posts and messages | UTF-8 Meta cards with `_a6-g` containers and `_a6-p` bodies, selected text dates and `time[datetime]` | Other layouts can return no records. Zone-free times use UTC for approximate sorting. |
| JSON messages | Numbered parts and `message.json` under messages folders, archived threads, Unicode and audio references | Folders define threads. Separate ZIPs cannot be combined. |
| Activity | Selected JSON fields and HTML card text grouped by source | JSON can show file-level summaries. A category is not a complete activity history. |
| Mixed formats | Both adapters run and the summary warns about possible overlap | No automatic deduplication |

Preview limits include 3,000 posts, 500 threads, 12,000 messages total, 900 activity entries and the first 5,000 inventory paths. Selection follows archive order before sorting. A capped result may omit newer records.

**Source files and results** lists the first 1,000 HTML and JSON paths in ZIP order. The totals include later files. A navigation index, an unrecognized HTML layout, invalid JSON, undecodable HTML and a read limit have distinct results. “No preview records” means the adapter added nothing, including when a record cap was reached. It does not prove that the account or file was empty. Paths appear as local text. Messages keep their own source path even when several files contribute to one thread.

Paired synthetic fixtures cover a post, a message and a search record across JSON and HTML. Selected English dates with “at” and numeric strings in JSON are recognized. The adapters can still differ for other fields, locales and layouts.

## Planned ingestion pipeline
`ZIP(s) / extracted folder → read-only source validation → format detection → format-specific adapter → canonical records with provenance → per-profile index → UI`

Every record carries `profile_id`, `import_id`, `source_path`, source format, optional timestamp, and parsing confidence/limitation. The UI may show a partial preview with explicit omitted counts.

### Supported format signatures
| Container | Detection | Adapter |
| --- | --- | --- |
| Facebook JSON ZIP | `.json` files and recognized directory/metadata patterns | Rust JSON parser with strict read/decompression budgets |
| Facebook HTML ZIP | `index.html` plus HTML category/message/post files | Rust *non-executing* DOM parser and per-export-version selectors |
| Mixed ZIP | Both JSON and HTML members | Detect primary/duplicate categories; never double-count silently |
| Extracted folder | `index.html`/JSON structure; recursively scanned under approved root | Future support with symlink/path safeguards |
| Multipart ZIP | same profile, multiple ZIPs/parts | Future batch import with hashing, dedupe and provenance |

The format dropdown should be **Auto detect** by default, with an override only for advanced troubleshooting. Do not insist users choose JSON when they already have HTML.

### Canonical data types
1. `Post`: author, timestamp, caption/body, media references, reactions/comments when present, original source path.
2. `Media`: type, URI inside export, album association, timestamps and descriptive metadata.
3. `Conversation`: title, participant names, export thread identifier, message source parts.
4. `Message`: sender, timestamp, body, attachment refs and supported reactions.
5. `AccountDataRecord`: category, title, value/description, timestamp, source provenance and sensitivity tier.
6. `ImportReport`: parsed/skipped/error count, missing categories, selected format, export date-range scope when known.

### HTML parsing safety
- **Never** render exported HTML as live HTML in the Tauri WebView, never run scripts or open external URLs automatically.
- Parse as text/DOM on the native side; use allowlisted nodes/fields and show escaped text through React.
- Parse dates conservatively with locale/format provenance. Ambiguous dates stay unknown rather than assigning a fabricated timestamp.
- Ignore HTML event handlers, scripts, remote images and embedded code.
- Resolve image/video references only within validated archive paths and size/mime limits.

### JSON parsing safety
- Defensive schema adapters per category/version, no assumption that one key exists in all exports.
- Cap data decompression and parsing; use streaming/SQLite for large datasets in later phases.
- Handle UTF-8, JSON strings and legacy Facebook encoding quirks with regression fixtures.
- Synthetic test bundles for Facebook posts, Messenger multi-part files, friends, searches, advertising, login and off-platform activity.

### Honest support levels
- **Detected:** format and sections recognized, no content promised.
- **Preview:** selected posts/messages/data records parsed; limitations displayed.
- **Supported:** representative fixtures and real-world schema variants tested for that category, accessible UI and provenance.
- **Not supported:** categorized/skipped with clear explanation and link to file inventory.

**Current level** is preview for both formats. Representative export acceptance is outstanding.
