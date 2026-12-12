//! Bounded, local-only reader of supported Facebook JSON and HTML exports.
//! ZIP members are read into memory under strict per-file and aggregate budgets.
//! Source ZIPs are never extracted or modified.

#[path = "social_html.rs"]
mod html;

use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    io::{Read, Seek},
};
use zip::ZipArchive;

const MAX_ENTRIES: usize = 250_000;
const MAX_TEXT_FILES: usize = 1_000;
const MAX_TEXT_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TOTAL_TEXT_BYTES: u64 = 48 * 1024 * 1024;
const MAX_POSTS: usize = 3_000;
const MAX_CONVERSATIONS: usize = 500;
const MAX_MESSAGES: usize = 12_000;
const MAX_DATA_RECORDS: usize = 900;
const MAX_TEXT_CHARS: usize = 8_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: String,
    pub timestamp: Option<i64>,
    pub author: Option<String>,
    pub text: String,
    pub media_count: usize,
    pub source_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub source_path: String,
    pub sender: String,
    pub timestamp: Option<i64>,
    pub text: String,
    pub attachments: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub participants: Vec<String>,
    pub last_timestamp: Option<i64>,
    pub messages: Vec<Message>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRecord {
    pub title: String,
    pub detail: String,
    pub timestamp: Option<i64>,
    pub source_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataCategory {
    pub id: String,
    pub label: String,
    pub file_count: usize,
    pub records: Vec<DataRecord>,
}

#[derive(Debug, Serialize)]
pub struct SourceSummary {
    pub path: String,
    pub outcome: &'static str,
    pub records: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialArchive {
    pub sources: Vec<SourceSummary>,
    pub posts: Vec<Post>,
    pub conversations: Vec<Conversation>,
    pub data_categories: Vec<DataCategory>,
    pub files_read: usize,
    pub json_files_read: usize,
    pub html_files_read: usize,
    pub format_hint: String,
    pub files_skipped: usize,
    pub warnings: Vec<String>,
}

fn safe_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 4096 || name.chars().any(char::is_control) {
        return false;
    }
    let normalized = name.replace('\\', "/");
    !normalized.starts_with('/')
        && !normalized.split('/').any(|part| part == ".." || part.contains(':'))
}

fn string_at(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        value.get(*key).and_then(Value::as_str).map(|s| s.to_owned())
    })
}

fn clipped(s: &str) -> String {
    let mut chars = s.chars();
    let limited: String = chars.by_ref().take(MAX_TEXT_CHARS).collect();
    if chars.next().is_some() { format!("{limited}…") } else { limited }
}

fn time_at(value: &Value) -> Option<i64> {
    ["timestamp", "creation_timestamp", "timestamp_ms"].iter().find_map(|&key| {
        let field = value.get(key)?;
        let raw = field.as_i64().or_else(|| field.as_str()?.trim().parse::<i64>().ok())?;
        let seconds = if key == "timestamp_ms" { raw.div_euclid(1000) } else { raw };
        (0..=253_402_300_799).contains(&seconds).then_some(seconds)
    })
}

fn entries_under<'a>(value: &'a Value, keys: &[&str]) -> Vec<&'a Value> {
    if let Some(items) = value.as_array() {
        return items.iter().collect();
    }
    for key in keys {
        if let Some(items) = value.get(*key).and_then(Value::as_array) {
            return items.iter().collect();
        }
    }
    Vec::new()
}

fn post_text(value: &Value) -> String {
    if let Some(text) = string_at(value, &["text", "post", "message", "description"]) {
        return clipped(&text);
    }
    if let Some(data) = value.get("data").and_then(Value::as_array) {
        for item in data {
            if let Some(text) = string_at(item, &["post", "text", "message"]) {
                return clipped(&text);
            }
        }
    }
    clipped(&string_at(value, &["title"]).unwrap_or_default())
}

fn media_count(value: &Value) -> usize {
    let mut count = 0_usize;
    if let Some(attachments) = value.get("attachments").and_then(Value::as_array) {
        for attachment in attachments {
            if attachment.get("media").is_some() { count += 1; }
            if let Some(items) = attachment.get("data").and_then(Value::as_array) {
                count += items.iter().filter(|item| {
                    item.get("media").is_some() || item.get("external_context").is_some()
                }).count();
            }
        }
    }
    count + ["photos", "videos", "gifs", "audio", "audio_files", "files"]
        .iter().map(|key| value.get(*key).and_then(Value::as_array).map_or(0, Vec::len)).sum::<usize>()
}

fn ingest_posts(value: &Value, path: &str, posts: &mut Vec<Post>) {
    for (index, entry) in entries_under(value, &["posts_v2", "posts", "your_posts", "status_updates"])
        .into_iter().enumerate()
    {
        if posts.len() >= MAX_POSTS { break; }
        let text = post_text(entry);
        let media = media_count(entry);
        if text.is_empty() && media == 0 { continue; }
        posts.push(Post {
            id: format!("{path}#{index}"),
            timestamp: time_at(entry),
            author: string_at(entry, &["author"]),
            text,
            media_count: media,
            source_path: path.to_owned(),
        });
    }
}

fn is_message_file(lower: &str) -> bool {
    let basename = lower.rsplit('/').next().unwrap_or("");
    lower.contains("messages/")
        && (basename == "message.json" || basename.starts_with("message_") || basename.starts_with("messages_"))
        && basename.ends_with(".json")
}

fn ingest_messages(
    value: &Value,
    path: &str,
    conversations: &mut BTreeMap<String, Conversation>,
    message_total: &mut usize,
) {
    let folder = path.rsplit_once('/').map_or(path, |(parent, _)| parent);
    if !conversations.contains_key(folder) && conversations.len() >= MAX_CONVERSATIONS { return; }
    let participants: Vec<String> = value.get("participants")
        .and_then(Value::as_array).into_iter().flatten()
        .filter_map(|p| string_at(p, &["name"]))
        .take(30)
        .collect();
    let explicit_title = string_at(value, &["title"]).filter(|x| !x.trim().is_empty());
    let fallback = folder.rsplit('/').next().unwrap_or("Conversation").to_owned();
    let title = explicit_title.or_else(|| {
        if participants.is_empty() { None } else { Some(participants.join(", ")) }
    }).unwrap_or(fallback);
    let thread = conversations.entry(folder.to_owned()).or_insert_with(|| Conversation {
        id: folder.to_owned(),
        title,
        participants: participants.clone(),
        last_timestamp: None,
        messages: Vec::new(),
    });
    // A later ZIP member may supply metadata missing from the first part.
    if thread.title == folder.rsplit('/').next().unwrap_or_default() {
        if let Some(title) = string_at(value, &["title"]).filter(|s| !s.trim().is_empty()) {
            thread.title = title;
        }
    }
    if thread.participants.is_empty() && !participants.is_empty() {
        thread.participants = participants;
    }
    for (index, entry) in entries_under(value, &["messages"]).into_iter().enumerate() {
        if *message_total >= MAX_MESSAGES { break; }
        let sender = string_at(entry, &["sender_name", "sender"]).unwrap_or_else(|| "Unknown sender".into());
        let body = string_at(entry, &["content", "text"]).unwrap_or_default();
        let attachments = media_count(entry);
        if body.trim().is_empty() && attachments == 0 { continue; }
        let timestamp = time_at(entry);
        thread.messages.push(Message {
            id: format!("{path}#{index}"),
            source_path: path.to_owned(),
            sender: clipped(&sender),
            timestamp,
            text: clipped(&body),
            attachments,
        });
        *message_total += 1;
    }
}

fn category_for(path: &str) -> (&'static str, &'static str) {
    let p = path.to_ascii_lowercase();
    if p.split('/').any(|part| part.split(['_', '-', '.']).any(|token| token == "ads"))
        || p.contains("advertis") || p.contains("interests") {
        ("advertising", "Ads & interests")
    } else if p.contains("search") {
        ("searches", "Search history")
    } else if p.contains("location") || p.contains("checkin") || p.contains("places") {
        ("locations", "Location & check-ins")
    } else if p.contains("login") || p.contains("security") || p.contains("session") || p.contains("devices") {
        ("security", "Login & devices")
    } else if p.contains("off_facebook") || p.contains("off-facebook") || p.contains("apps_and_websites")
        || p.contains("businesses") || p.contains("your_apps") {
        ("external", "Apps & off-platform activity")
    } else if p.contains("friends") || p.contains("connections") || p.contains("followers") || p.contains("following") {
        ("connections", "Friends & connections")
    } else if p.contains("reaction") || p.contains("likes") || p.contains("comments") {
        ("engagement", "Reactions & comments")
    } else if p.contains("profile") || p.contains("personal_information") || p.contains("account") {
        ("personal", "Account & profile")
    } else {
        ("other", "Other collected data")
    }
}

fn friendly_file_name(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.trim_end_matches(".json").trim_end_matches(".html").trim_end_matches(".htm").replace('_', " ").replace('-', " ")
}

fn collect_data(
    value: &Value,
    path: &str,
    categories: &mut BTreeMap<String, DataCategory>,
    count: &mut usize,
) {
    let (id, label) = category_for(path);
    let category = categories.entry(id.into()).or_insert_with(|| DataCategory {
        id: id.into(),
        label: label.into(),
        file_count: 0,
        records: Vec::new(),
    });
    category.file_count += 1;
    if *count >= MAX_DATA_RECORDS { return; }
    let items = if value.is_array() {
        entries_under(value, &[])
    } else {
        let mut found = Vec::new();
        if let Some(map) = value.as_object() {
            for val in map.values() {
                if let Some(arr) = val.as_array() {
                    found.extend(arr.iter().take(40));
                    if found.len() >= 40 { break; }
                }
            }
        }
        found
    };
    if items.is_empty() {
        if value.is_array() || !value.as_object().is_some_and(|obj| {
            obj.values().any(|v| !v.is_null() && !v.is_array())
        }) { return; }
        category.records.push(DataRecord {
            title: friendly_file_name(path),
            detail: "Structured export data available in this file.".into(),
            timestamp: time_at(value),
            source_path: path.into(),
        });
        *count += 1;
    } else {
        for (index, item) in items.iter().take(50).enumerate() {
            if *count >= MAX_DATA_RECORDS { break; }
            let title = string_at(item, &["title", "name", "query", "search", "label", "name_of_app"])
                .unwrap_or_else(|| format!("{} · {}", friendly_file_name(path), index + 1));
            let detail = string_at(item, &["description", "value", "text", "activity", "data"])
                .unwrap_or_else(|| {
                    // Locally rendered as plain React text, never executable HTML.
                    let raw = item.to_string();
                    raw.chars().take(240).collect()
                });
            category.records.push(DataRecord {
                title: clipped(&title),
                detail: clipped(&detail),
                timestamp: time_at(item),
                source_path: path.into(),
            });
            *count += 1;
        }
    }
}

pub(crate) fn scan<R: Read + Seek>(
    mut archive: ZipArchive<R>, mut check: impl FnMut(usize) -> Result<(), String>,
) -> Result<SocialArchive, String> {
    if archive.len() > MAX_ENTRIES {
        return Err("This ZIP exceeds the 250,000-entry safety limit.".into());
    }
    let mut posts = Vec::new();
    let mut conversations = BTreeMap::new();
    let mut categories = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut sources = Vec::new();
    let mut files_read = 0_usize;
    let mut json_files_read = 0_usize;
    let mut html_files_read = 0_usize;
    let mut attempts = 0_usize;
    let mut invalid_files = 0_usize;
    let mut over_size = 0_usize;
    let mut over_count = 0_usize;
    let mut over_total = 0_usize;
    let mut empty_pages = 0_usize;
    let mut bytes_read = 0_u64;
    let mut message_total = 0_usize;
    let mut record_total = 0_usize;

    for i in 0..archive.len() {
        check(i)?;
        let mut file = archive.by_index(i)
            .map_err(|_| "Could not inspect ZIP file metadata.".to_owned())?;
        if file.is_dir() { continue; }
        let path = file.name().replace('\\', "/");
        if !safe_name(&path) || file.enclosed_name().is_none() {
            return Err("Unsafe path found in archive. No content was imported.".into());
        }
        let lower = path.to_ascii_lowercase();
        let is_json = lower.ends_with(".json");
        let is_html = lower.ends_with(".html") || lower.ends_with(".htm");
        if !is_json && !is_html { continue; }
        // Bound diagnostic metadata independently of the number of skipped members.
        let mut report = |outcome, records| {
            if sources.len() < MAX_TEXT_FILES {
                sources.push(SourceSummary { path: path.clone(), outcome, records });
            }
        };
        let limit = MAX_TEXT_FILE_BYTES.min(MAX_TOTAL_TEXT_BYTES.saturating_sub(bytes_read));
        if attempts >= MAX_TEXT_FILES {
            over_count += 1;
            report("File count limit", 0);
            continue;
        }
        if file.size() > MAX_TEXT_FILE_BYTES {
            over_size += 1;
            report("File too large", 0);
            continue;
        }
        if limit == 0 || file.size() > limit {
            over_total += 1;
            report("Total read limit", 0);
            continue;
        }
        attempts += 1;
        let mut bytes = Vec::with_capacity(file.size() as usize);
        // A checked upper bound also protects against inaccurate ZIP directory sizes.
        file.by_ref().take(limit + 1).read_to_end(&mut bytes)
            .map_err(|_| "An HTML or JSON member could not be read safely.".to_owned())?;
        bytes_read += bytes.len() as u64;
        if bytes.len() as u64 > limit {
            if limit == MAX_TEXT_FILE_BYTES { over_size += 1; } else { over_total += 1; }
            report("Read limit", 0);
            continue;
        }
        let before = posts.len() + message_total + record_total;
        if is_html {
            let html_text = match std::str::from_utf8(&bytes) {
                Ok(value) => value,
                Err(_) => {
                    invalid_files += 1;
                    report("Invalid UTF-8", 0);
                    if warnings.len() < 8 {
                        warnings.push(format!("Could not decode HTML as UTF-8: {}", friendly_file_name(&path)));
                    }
                    continue;
                }
            };
            let recognized = html::ingest_html(&path, html_text, &mut posts, &mut conversations,
                &mut categories, &mut message_total, &mut record_total);
            let added = posts.len() + message_total + record_total - before;
            if matches!(lower.rsplit('/').next(), Some("index.html" | "index.htm")) {
                report("Navigation index", 0);
            } else if added == 0 {
                empty_pages += 1;
                report(if recognized { "No preview records" } else { "Unrecognized HTML layout" }, 0);
            } else {
                report("Previewed", added);
            }
            html_files_read += 1;
            files_read += 1;
            continue;
        }
        let value: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => {
                invalid_files += 1;
                report("Invalid JSON", 0);
                if warnings.len() < 8 {
                    warnings.push(format!("Could not parse JSON: {}", friendly_file_name(&path)));
                }
                continue;
            }
        };
        files_read += 1;
        json_files_read += 1;
        if is_message_file(&lower) {
            ingest_messages(&value, &path, &mut conversations, &mut message_total);
        } else if lower.contains("posts/") || lower.contains("/posts") || lower.contains("status_update") {
            ingest_posts(&value, &path, &mut posts);
        } else {
            collect_data(&value, &path, &mut categories, &mut record_total);
        }
        let added = posts.len() + message_total + record_total - before;
        report(if added == 0 { "No preview records" } else { "Previewed" }, added);
    }

    posts.sort_by(|a, b| b.timestamp.cmp(&a.timestamp).then_with(|| a.id.cmp(&b.id)));
    let mut threads: Vec<Conversation> = conversations.into_values().filter(|c| !c.messages.is_empty()).collect();
    for thread in &mut threads {
        thread.messages.sort_by(|a, b| a.timestamp.cmp(&b.timestamp).then_with(|| a.id.cmp(&b.id)));
        thread.last_timestamp = thread.messages.iter().filter_map(|m| m.timestamp).max();
    }
    threads.sort_by(|a, b| b.last_timestamp.cmp(&a.last_timestamp).then_with(|| a.title.cmp(&b.title)));
    let mut data_categories: Vec<DataCategory> = categories.into_values()
        .filter(|category| !category.records.is_empty()).collect();
    data_categories.sort_by(|a, b| b.file_count.cmp(&a.file_count).then_with(|| a.label.cmp(&b.label)));
    for item in &mut data_categories {
        item.records.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    }
    if posts.len() >= MAX_POSTS {
        warnings.push(format!("Showing at most {MAX_POSTS} posts in this preview."));
    }
    if message_total >= MAX_MESSAGES {
        warnings.push(format!("Showing at most {MAX_MESSAGES} messages in this preview."));
    }
    if threads.len() >= MAX_CONVERSATIONS {
        warnings.push(format!("Showing at most {MAX_CONVERSATIONS} conversations."));
    }
    if record_total >= MAX_DATA_RECORDS {
        warnings.push(format!("Showing at most {MAX_DATA_RECORDS} data records."));
    }
    let files_skipped = invalid_files + over_size + over_count + over_total;
    for (count, reason) in [
        (invalid_files, "invalid JSON or non-UTF-8 HTML".to_owned()),
        (over_size, format!("larger than {} MiB each", MAX_TEXT_FILE_BYTES >> 20)),
        (over_count, format!("beyond the {MAX_TEXT_FILES} file limit")),
        (over_total, format!("outside the {} MiB text budget", MAX_TOTAL_TEXT_BYTES >> 20)),
    ] {
        if count > 0 {
            let noun = if count == 1 { "file" } else { "files" };
            warnings.push(format!("Skipped {count} {noun} ({reason})."));
        }
    }
    if empty_pages > 0 {
        warnings.push(format!("HTML pages without preview records: {empty_pages}. These may be empty, use an unfamiliar layout or fall outside the preview limits."));
    }
    if json_files_read > 0 && html_files_read > 0 {
        warnings.push("This ZIP contains both formats. Records repeated across HTML and JSON may appear twice.".into());
    }
    let format_hint = match (json_files_read > 0, html_files_read > 0) {
        (true, true) => "Mixed JSON and HTML",
        (true, false) => "JSON",
        (false, true) => "HTML",
        (false, false) => "No supported files",
    }.to_owned();
    Ok(SocialArchive {
        sources,
        posts, conversations: threads, data_categories,
        files_read, json_files_read, html_files_read, format_hint, files_skipped, warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    fn scan(archive: ZipArchive<Cursor<Vec<u8>>>) -> Result<SocialArchive, String> {
        super::scan(archive, |_| Ok(()))
    }

    fn fixture(files: &[(&str, &str)]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in files {
            writer.start_file(*name, SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        let data = writer.finish().unwrap().into_inner();
        ZipArchive::new(Cursor::new(data)).unwrap()
    }

    #[test]
    fn paired_exports_agree_on_posts_messages_and_activity() {
        let json = scan(fixture(&[
            ("downloads/posts/posts.json", r#"[{"author":"Mo","data":[{"post":"Café 🌿"}],"timestamp":"1577836800"}]"#),
            ("downloads/messages/archived_threads/mo/message_1.json", r#"{"title":"Mo","messages":[{"sender_name":"Mo","timestamp_ms":"1577836800000","content":"Hello"}]}"#),
            ("downloads/search_history/searches.json", r#"[{"query":"Garden","value":"Plants","timestamp":1577836800}]"#),
        ])).unwrap();
        let html = scan(fixture(&[
            ("downloads/posts/posts.html", r#"<article class="_a6-g"><div class="_a6-h">Mo</div><div class="_a6-p">Café 🌿<script>ignore</script><style>ignore</style></div><time>Jan 1, 2020 at 12:00 AM</time></article>"#),
            ("downloads/messages/archived_threads/mo/message_1.html", r#"<h1>Mo</h1><div class="_a6-g"><div class="_a6-h">Mo</div><div class="_a6-p">Hello</div><time datetime="2020-01-01T01:00:00+01:00">Later</time></div>"#),
            ("downloads/search_history/searches.html", r#"<div class="_a6-g"><div class="_a6-h">Garden</div><div class="_a6-p">Plants</div><time>2020-01-01T00:00:00Z</time></div>"#),
        ])).unwrap();
        for (archive, extension) in [(&json, ".json"), (&html, ".html")] {
            assert_eq!(archive.posts[0].text, "Café 🌿");
            assert_eq!(archive.posts[0].author.as_deref(), Some("Mo"));
            let message = &archive.conversations[0].messages[0];
            assert_eq!(message.sender, "Mo");
            assert_eq!(message.text, "Hello");
            assert_eq!(archive.data_categories[0].id, "searches");
            let record = &archive.data_categories[0].records[0];
            assert_eq!(record.title, "Garden");
            assert_eq!(record.detail, "Plants");
            for time in [archive.posts[0].timestamp, message.timestamp, record.timestamp] {
                assert_eq!(time, Some(1_577_836_800));
            }
            for path in [&archive.posts[0].source_path, &message.source_path, &record.source_path] {
                assert!(path.ends_with(extension));
                assert!(archive.sources.iter().any(|s| &s.path == path && s.records == 1));
            }
        }
    }

    #[test]
    fn distinguishes_empty_invalid_unrecognized_and_navigation_sources() {
        let archive = scan(fixture(&[
            ("searches/empty.json", "[]"),
            ("posts/page.html", "<p>Other layout</p>"),
            ("posts/index.html", "Navigation"),
            ("posts/bad.json", "{"),
        ])).unwrap();
        assert!(archive.data_categories.is_empty());
        assert_eq!(archive.sources.iter().map(|s| s.outcome).collect::<Vec<_>>(),
            ["No preview records", "Unrecognized HTML layout", "Navigation index", "Invalid JSON"]);
        assert!(archive.sources.iter().all(|s| s.records == 0));
    }

    #[test]
    fn reads_posts_and_merges_messenger_parts_by_folder() {
        let archive = fixture(&[
            ("your_facebook_activity/posts/your_posts_1.json", r#"{"posts_v2":[{"timestamp":1600000000,"data":[{"post":"Hello again!"}],"attachments":[{"data":[{"media":{"uri":"photos/a.jpg"}}]}]}]}"#),
            ("your_facebook_activity/messages/inbox/erin_123/message_1.json", r#"{"title":"Erin","participants":[{"name":"Erin"},{"name":"Me"}],"messages":[{"sender_name":"Erin","timestamp_ms":1700000000000,"content":"Hi!"}]}"#),
            ("your_facebook_activity/messages/inbox/erin_123/message_2.json", r#"{"title":"Erin","messages":[{"sender_name":"Me","timestamp_ms":1600000000000,"content":"Hey there"}]}"#),
        ]);
        let result = scan(archive).unwrap();
        assert_eq!(result.posts.len(), 1);
        assert_eq!(result.posts[0].text, "Hello again!");
        assert_eq!(result.posts[0].media_count, 1);
        assert_eq!(result.conversations.len(), 1);
        assert_eq!(result.conversations[0].messages.len(), 2);
        assert_eq!(result.conversations[0].messages[0].text, "Hey there");
    }

    #[test]
    fn reports_skips_separately_from_readable_pages_without_records() {
        let oversized = " ".repeat(MAX_TEXT_FILE_BYTES as usize + 1);
        let result = scan(fixture(&[
            ("index.html", "Directory"),
            ("messages/inbox/test/message_1.html", "<h1>Unknown layout</h1>"),
            ("posts/large.json", &oversized),
            ("posts/broken.json", "{"),
            ("posts/valid.json", r#"[{"text":"Still available"}]"#),
        ])).unwrap();
        assert_eq!(result.files_skipped, 2);
        assert_eq!(result.files_read, 3);
        assert_eq!(result.posts.len(), 1);
        assert!(result.conversations.is_empty());
        for expected in ["without preview records: 1", "larger than 4 MiB", "invalid JSON"] {
            assert!(result.warnings.iter().any(|w| w.contains(expected)));
        }
    }

    #[test]
    fn caps_large_message_history_and_reports_the_limit() {
        let json = format!("[{}]", vec![r#"{"content":"synthetic"}"#; 100_000].join(","));
        let result = scan(fixture(&[("messages/inbox/test/message_1.json", &json)])).unwrap();
        assert_eq!(result.conversations[0].messages.len(), MAX_MESSAGES);
        assert!(result.warnings.iter().any(|w| w.contains("12000 messages")));
    }

    #[test]
    fn categorizes_data_that_meta_may_record() {
        let archive = fixture(&[
            ("ads_information/advertisers.json", r#"{"advertisers":[{"name":"Example Business"}]}"#),
            ("your_facebook_activity/search_history/your_searches.json", r#"[{"query":"coffee shops","timestamp":1690000000}]"#),
            ("security_and_login_information/logins.json", r#"{"logins":[{"name":"Device"}]}"#),
        ]);
        let result = scan(archive).unwrap();
        assert_eq!(result.data_categories.len(), 3);
        assert!(result.data_categories.iter().any(|x| x.id == "advertising"));
        assert!(result.data_categories.iter().any(|x| x.id == "searches"));
        assert!(result.data_categories.iter().any(|x| x.id == "security"));
    }

    #[test]
    fn ignores_untrusted_html_and_bounds_bad_json() {
        let archive = fixture(&[
            ("your_facebook_activity/posts/index.html", "<script>alert('x')</script>"),
            ("posts/invalid.json", "{not valid json"),
        ]);
        let result = scan(archive).unwrap();
        assert_eq!(result.posts.len(), 0);
        assert_eq!(result.files_skipped, 1);
    }

    #[test]
    fn refuses_path_traversal() {
        assert!(!safe_name("../private.json"));
        assert!(!safe_name("C:\\Users\\private.json"));
        assert!(!safe_name("/secret.json"));
        assert!(!safe_name("a\0b.json"));
    }
    #[test]
    fn reads_html_only_post_and_conversation_from_zip() {
        let archive = fixture(&[
            ("index.html", "<html><h1>Private export</h1></html>"),
            ("your_facebook_activity/posts/your_posts_1.html",
                r#"<div class="_a6-g"><div class="_a6-h">Alex</div><div class="_a6-p">Family picnic!</div><time>2020-06-01T10:30:00Z</time><img src="../pic.jpg"></div>"#),
            ("messages/inbox/morgan_004/message_1.html",
                r#"<h1>Morgan</h1><div class="_a6-g"><div class="_a6-h">Morgan</div><div class="_a6-p">Hello Alex!</div><time>2021-06-01T10:30:00Z</time></div>"#),
        ]);
        let result = scan(archive).expect("read HTML export");
        assert_eq!(result.format_hint, "HTML");
        assert_eq!(result.html_files_read, 3);
        assert_eq!(result.json_files_read, 0);
        assert_eq!(result.posts.len(), 1);
        assert_eq!(result.posts[0].text, "Family picnic!");
        assert_eq!(result.conversations.len(), 1);
        assert_eq!(result.conversations[0].title, "Morgan");
        assert_eq!(result.conversations[0].messages[0].sender, "Morgan");
    }

    #[test]
    fn archived_parts_preserve_unicode_audio_and_unknown_dates() {
        let result = scan(fixture(&[
            ("messages/archived_threads/team/message_2.json",
                r#"{"messages":[{"sender_name":"Ana","timestamp_ms":-1,"audio_files":[{}]}]}"#),
            ("messages/archived_threads/team/message_1.json",
                r#"{"title":"Café","messages":[{"sender_name":"李","content":"🌻","timestamp_ms":1000}]}"#),
            ("messages/archived_threads/other/message.json",
                r#"{"title":"Café","messages":[{"content":"Another thread"}]}"#),
        ])).unwrap();
        assert_eq!(result.conversations.len(), 2);
        let team = &result.conversations[0];
        assert_eq!(team.title, "Café");
        assert_eq!(team.messages.len(), 2);
        assert_eq!(team.messages[0].timestamp, None);
        assert_eq!(team.messages[0].attachments, 1);
        assert_eq!(team.messages[1].text, "🌻");
        assert_eq!(team.messages[1].sender, "李");
    }

    #[test]
    fn reads_json_and_html_into_the_same_model() {
        let archive = fixture(&[
            ("your_facebook_activity/posts/your_posts_1.json",
                r#"{"posts":[{"timestamp":1700000000,"text":"Recent JSON post"}]}"#),
            ("your_facebook_activity/posts/your_posts_2.html",
                r#"<div class="_a6-g"><div class="_a6-h">Alex</div><div class="_a6-p">Older HTML post</div><time>2020-06-01T10:30:00Z</time></div>"#),
            ("ads_information/advertisers.json", r#"[{"name":"Example Advertiser"}]"#),
        ]);
        let result = scan(archive).expect("read mixed export");
        assert_eq!(result.format_hint, "Mixed JSON and HTML");
        assert!(result.warnings.iter().any(|w| w.contains("twice")));
        assert_eq!(result.json_files_read, 2);
        assert_eq!(result.html_files_read, 1);
        assert_eq!(result.posts.len(), 2);
        assert_eq!(result.posts[0].text, "Recent JSON post");
        assert!(result.data_categories.iter().any(|cat| cat.id == "advertising"));
    }

}
