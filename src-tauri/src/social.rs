//! Bounded, local-only reader of supported Facebook JSON and HTML exports.
//! ZIP members are read into memory under strict per-file and aggregate budgets.
//! Source ZIPs are never extracted or modified.

#[path = "engagement.rs"]
mod engagement;
#[path = "social_html.rs"]
mod html;
#[path = "social_history.rs"]
pub(crate) mod history;

use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, VecDeque},
    fs::File,
    io::{Read, Seek},
    path::Path,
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
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub engagement: engagement::Counters,
    pub text: String,
    pub media_count: usize,
    pub media_paths: Vec<String>,
    pub source_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub sender: String,
    pub timestamp: Option<i64>,
    pub text: String,
    pub attachments: usize,
    pub media_paths: Vec<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interaction: Option<&'static str>,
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
#[serde(rename_all = "camelCase")]
pub struct SocialArchive {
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

const MAX_UNIX_SECONDS: i64 = 253_402_300_799;

/// Accept numeric timestamps or RFC 3339 with explicit timezone; malformed dates
/// remain unknown rather than being assigned the computer's current time.
fn timestamp_number(raw: &Value, field: &str) -> Option<i64> {
    if field != "timestamp_ms" {
        if let Some(text) = raw.as_str().map(str::trim).filter(|s| s.contains('T')) {
            let seconds = chrono::DateTime::parse_from_rfc3339(text).ok()?.timestamp();
            return (0..=MAX_UNIX_SECONDS).contains(&seconds).then_some(seconds);
        }
    }
    let number = raw.as_i64().or_else(|| raw.as_str()?.trim().parse::<i64>().ok())?;
    if number < 0 { return None; }
    let seconds = if field == "timestamp_ms" ||
        (number >= 1_000_000_000_000 && number <= MAX_UNIX_SECONDS.saturating_mul(1_000).saturating_add(999)) {
        number / 1_000
    } else {
        number
    };
    (0..=MAX_UNIX_SECONDS).contains(&seconds).then_some(seconds)
}

fn time_at(value: &Value) -> Option<i64> {
    ["timestamp", "creation_timestamp", "timestamp_ms"]
        .iter().find_map(|field| value.get(*field).and_then(|raw| timestamp_number(raw, field)))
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
    count + ["photos", "videos", "gifs", "audio", "files"]
        .iter().map(|key| value.get(*key).and_then(Value::as_array).map_or(0, Vec::len)).sum::<usize>()
}


/// Resolve references only within the ZIP root; never fetch external or active URLs.
/// Relative HTML paths use the export document's directory. JSON paths are root-relative.
pub(crate) fn media_reference(source: &str, uri: &str, relative: bool) -> Option<String> {
    let raw = uri.trim().replace('\\', "/");
    if raw.is_empty() || raw.len() > 2048 || raw.starts_with('/')
        || raw.starts_with("//") || raw.contains(':') || raw.contains('?') || raw.contains('#')
        || raw.chars().any(char::is_control) { return None; }
    let lower = raw.to_ascii_lowercase();
    if ![".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif", ".mp4", ".mov", ".m4v", ".webm", ".3gp", ".3gpp"].iter().any(|ext| lower.ends_with(ext)) {
        return None;
    }
    let mut segments: Vec<&str> = if relative {
        source.split('/').take(source.split('/').count().saturating_sub(1)).collect()
    } else { Vec::new() };
    for segment in raw.split('/') {
        match segment {
            "" | "." => continue,
            ".." => { segments.pop()?; }
            _ => segments.push(segment),
        }
    }
    let canonical = segments.join("/");
    if safe_name(&canonical) && !canonical.is_empty() { Some(canonical) } else { None }
}

fn add_media_path(value: &Value, source: &str, out: &mut Vec<String>) {
    if out.len() >= 8 { return; }
    let uri = value.get("uri").and_then(Value::as_str)
        .or_else(|| value.get("path").and_then(Value::as_str));
    if let Some(path) = uri.and_then(|raw| media_reference(source, raw, raw.starts_with('.'))) {
        if !out.contains(&path) { out.push(path); }
    }
}

/// Extract only image and video members whose references were supplied by the export, never web URLs.
fn media_paths(value: &Value, source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for category in ["photos", "videos", "gifs", "attachments"] {
        if let Some(items) = value.get(category).and_then(Value::as_array) {
            for entry in items.iter().take(32) {
                add_media_path(entry, source, &mut out);
                if let Some(media) = entry.get("media") { add_media_path(media, source, &mut out); }
                if let Some(data) = entry.get("data").and_then(Value::as_array) {
                    for item in data.iter().take(16) {
                        add_media_path(item, source, &mut out);
                        if let Some(media) = item.get("media") { add_media_path(media, source, &mut out); }
                    }
                }
                if out.len() >= 8 { break; }
            }
        }
    }
    out
}

// Preserve existing key priority and the source ordinals of the selected array.
fn post_entries(value: &Value, expanded: bool) -> Vec<&Value> {
    let keys: &[&str] = if expanded {
        &["posts_v2", "posts", "your_posts", "status_updates", "posts_v1", "your_posts_v2", "status_updates_v2"]
    } else { &["posts_v2", "posts", "your_posts", "status_updates"] };
    entries_under(value, keys)
}

fn message_entries(value: &Value, expanded: bool) -> Vec<&Value> {
    entries_under(value, if expanded { &["messages", "messages_v2"] } else { &["messages"] })
}

fn thread_participants(value: &Value, expanded: bool) -> Vec<String> {
    value.get("participants").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|p| p.get("name").and_then(Value::as_str)
            .or_else(|| if expanded { p.as_str() } else { None }))
        .filter(|name| !name.trim().is_empty()).take(30).map(clipped).collect()
}

fn ingest_posts(value: &Value, path: &str, posts: &mut Vec<Post>) {
    for (index, entry) in post_entries(value, true)
        .into_iter().enumerate()
    {
        if posts.len() >= MAX_POSTS { break; }
        if let Some(post) = json_post(entry, path, index) { posts.push(post); }
    }
}

fn json_post(entry: &Value, path: &str, index: usize) -> Option<Post> {
    let text = post_text(entry);
    let media = media_count(entry);
    if text.is_empty() && media == 0 { return None; }
    Some(Post {
            id: format!("{path}#{index}"),
            timestamp: time_at(entry),
            author: string_at(entry, &["author"]).map(|name| clipped(&name)),
            text,
            media_count: media,
            engagement: engagement::counters(entry),
            media_paths: media_paths(entry, path),
            source_path: path.to_owned(),
    })
}

fn json_message(entry: &Value, path: &str, index: usize) -> Option<Message> {
    let sender = string_at(entry, &["sender_name", "sender"]).unwrap_or_else(|| "Unknown sender".into());
    let body = string_at(entry, &["content", "text"]).unwrap_or_default();
    let attachments = media_count(entry);
    if body.trim().is_empty() && attachments == 0 { return None; }
    Some(Message {id: format!("{path}#{index}"), sender: clipped(&sender), timestamp: time_at(entry),
        text: clipped(&body), attachments, media_paths: media_paths(entry, path)})
}

fn is_message_file(lower: &str) -> bool {
    let basename = lower.rsplit('/').next().unwrap_or("");
    lower.contains("messages/")
        && (basename.starts_with("message_") || basename.starts_with("messages_"))
        && basename.ends_with(".json")
}

fn is_post_file(lower: &str) -> bool {
    lower.contains("posts/") || lower.contains("/posts") || lower.contains("status_update")
}

// Keep the v2 source order fixed. Existing checkpoints store positions in this order.
fn post_document(lower: &str, expanded: bool) -> bool {
    if is_post_file(lower) { return true; }
    if !expanded { return false; }
    let stem = lower.rsplit('/').next().and_then(|s| s.rsplit_once('.')).map_or("", |(s, _)| s);
    ["posts", "your_posts"].iter().any(|base| stem == *base ||
        stem.strip_prefix(*base).and_then(|s| s.strip_prefix('_'))
            .is_some_and(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())))
}

fn message_document(lower: &str, expanded: bool) -> bool {
    if is_message_file(lower) { return true; }
    expanded && lower.split('/').any(|segment| segment == "messages")
        && matches!(lower.rsplit('/').next(), Some("message.json" | "messages.json"))
}

fn text_group(lower: &str, expanded: bool) -> usize {
    let basename = lower.rsplit('/').next().unwrap_or("");
    if message_document(lower, expanded)
        || (!lower.ends_with(".json") && lower.contains("messages/") && basename.starts_with("message")) {
        1
    } else if post_document(lower, expanded) { 0 } else { 2 }
}

fn message_part(lower: &str) -> u64 {
    let basename = lower.rsplit('/').next().unwrap_or("");
    let stem = basename.rsplit_once('.').map_or(basename, |(stem, _)| stem);
    stem.strip_prefix("message_").or_else(|| stem.strip_prefix("messages_"))
        .and_then(|part| part.parse().ok()).unwrap_or(1)
}

/// Validate the entire directory before reading content, then give posts,
/// messages and account data alternating turns under the shared safety limits.
/// Read first Messenger pages across conversations before later parts of a
/// long thread. Equal part numbers retain directory order; no folder names
/// are copied into an unbounded secondary catalog.
fn balanced_text_order<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Vec<usize>, String> {
    balanced_text_order_checked(archive, || Ok(()))
}

fn balanced_text_order_checked<R: Read + Seek>(archive: &mut ZipArchive<R>, check: impl FnMut() -> Result<(), String>) -> Result<Vec<usize>, String> {
    // Never reorder the documents addressed by saved history cursors.
    ordered_documents(archive, false, check)
}

fn ordered_documents<R: Read + Seek>(archive: &mut ZipArchive<R>, preview: bool,
    mut check: impl FnMut() -> Result<(), String>) -> Result<Vec<usize>, String> {
    let mut documents = Documents::default();
    for index in 0..archive.len() {
        check()?;
        let file = crate::archive::checked_metadata(archive, index)
            .map_err(|_| "Could not inspect ZIP file metadata.".to_owned())?;
        if file.is_dir() { continue; }
        let path = file.name().replace('\\', "/");
        if !safe_name(&path) || file.enclosed_name().is_none() {
            return Err("Unsafe path found in archive. No content was imported.".into());
        }
        documents.include(index, &path.to_ascii_lowercase(), preview);
    }
    Ok(documents.ordered())
}

// Store slots only. The full-history reader retains the original v2 grouping,
// while both preview entry points use the expanded import formats.
#[derive(Default)]
struct Documents {
    groups: [VecDeque<usize>; 3],
    message_pages: Vec<(u64, usize)>,
}

impl Documents {
    fn include(&mut self, index: usize, lower: &str, preview: bool) {
        if !(lower.ends_with(".json") || lower.ends_with(".html") || lower.ends_with(".htm")) {
            return;
        }
        let group = text_group(lower, preview);
        if group == 1 { self.message_pages.push((message_part(lower), index)); }
        else { self.groups[group].push_back(index); }
    }

    fn ordered(self) -> Vec<usize> {
        let Self { mut groups, mut message_pages } = self;
        message_pages.sort_unstable(); // The directory index breaks equal-part ties.
        groups[1].extend(message_pages.into_iter().map(|(_, index)| index));
        let mut order = Vec::with_capacity(groups.iter().map(VecDeque::len).sum());
        while groups.iter().any(|group| !group.is_empty()) {
            for group in &mut groups {
                if let Some(index) = group.pop_front() { order.push(index); }
            }
        }
        order
    }
}

fn ingest_messages(
    value: &Value,
    path: &str,
    conversations: &mut BTreeMap<String, Conversation>,
    message_total: &mut usize,
) {
    if *message_total >= MAX_MESSAGES { return; }
    let folder = path.rsplit_once('/').map_or(path, |(parent, _)| parent);
    if !conversations.contains_key(folder) && conversations.len() >= MAX_CONVERSATIONS { return; }
    let participants = thread_participants(value, true);
    let explicit_title = string_at(value, &["title"]).filter(|x| !x.trim().is_empty());
    let fallback = folder.rsplit('/').next().unwrap_or("Conversation").to_owned();
    let title = explicit_title.or_else(|| {
        if participants.is_empty() { None } else { Some(participants.join(", ")) }
    }).unwrap_or(fallback);
    for (index, entry) in message_entries(value, true).into_iter().enumerate() {
        if *message_total >= MAX_MESSAGES { break; }
        let Some(message) = json_message(entry, path, index) else { continue; };
        // Unrecognized or empty pages must not consume conversation slots.
        let thread = conversations.entry(folder.to_owned()).or_insert_with(|| Conversation {
            id: folder.to_owned(), title: title.clone(), participants: participants.clone(),
            last_timestamp: None, messages: Vec::new(),
        });
        if thread.participants.is_empty() && !participants.is_empty() {
            thread.participants = participants.clone();
        }
        thread.messages.push(message);
        *message_total += 1;
    }
}

fn category_for(path: &str) -> (&'static str, &'static str) {
    let p = path.to_ascii_lowercase();
    if p.contains("ads") || p.contains("advertis") || p.contains("interests") {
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
    name.trim_end_matches(".json").trim_end_matches(".html").trim_end_matches(".htm").replace(['_', '-'], " ")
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
        category.records.push(DataRecord {
            title: friendly_file_name(path),
            detail: "Structured export data available in this file.".into(),
            interaction: None,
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
                interaction: engagement::action(id, item),
                timestamp: time_at(item),
                source_path: path.into(),
            });
            *count += 1;
        }
    }
}

#[tauri::command]
pub fn read_social_archive(path: String) -> Result<SocialArchive, String> {
    let source = Path::new(&path);
    if !source.is_file() || !source.extension()
        .and_then(|x| x.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("Select a valid ZIP file on your computer.".into());
    }
    let file = File::open(source).map_err(|_| "Unable to open this archive.".to_owned())?;
    let archive = ZipArchive::new(file).map_err(|_| "The ZIP is damaged or unsupported.".to_owned())?;
    scan(archive)
}

pub(crate) fn scan<R: Read + Seek>(mut archive: ZipArchive<R>) -> Result<SocialArchive, String> {
    scan_checked(&mut archive, |_, _| Ok(()))
}

// Bind the document slots to the very same ZIP borrow used for validation.
// A late invalid header or cancellation discards the entire plan before
// any preview member is opened. Standalone readers still validate themselves.
pub(crate) fn scan_profile<R: Read + Seek>(
    archive: &mut ZipArchive<R>, name: String,
    mut progress: impl FnMut(&'static str, usize, usize) -> Result<(), String>,
) -> Result<(crate::archive::ArchiveReport, SocialArchive), String> {
    let mut documents = Documents::default();
    let report = crate::archive::inventory_checked(archive, name,
        |n, total| progress("inventory", n, total),
        |index, lower| documents.include(index, lower, true))?;
    progress("organize", 0, 1)?;
    let social = read_documents(archive, documents.ordered(),
        |n, total| progress("preview", n, total))?;
    Ok((report, social))
}

pub(crate) fn scan_checked<R: Read + Seek>(
    archive: &mut ZipArchive<R>, mut check: impl FnMut(usize, usize) -> Result<(), String>,
) -> Result<SocialArchive, String> {
    if archive.len() > MAX_ENTRIES {
        return Err("This ZIP exceeds the 250,000-entry safety limit.".into());
    }
    let order = ordered_documents(archive, true, || check(0, 0))?;
    read_documents(archive, order, check)
}

fn read_documents<R: Read + Seek>(
    archive: &mut ZipArchive<R>, order: Vec<usize>,
    mut check: impl FnMut(usize, usize) -> Result<(), String>,
) -> Result<SocialArchive, String> {
    let mut posts = Vec::new();
    let mut conversations = BTreeMap::new();
    let mut categories = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut files_read = 0_usize;
    let mut json_files_read = 0_usize;
    let mut html_files_read = 0_usize;
    let mut attempts = 0_usize;
    let mut files_skipped = 0_usize;
    let mut bytes_read = 0_u64;
    let mut message_total = 0_usize;
    let mut record_total = 0_usize;
    let mut capped_files = [0_usize; 3];
    let (mut oversized_files, mut file_budget_files, mut byte_budget_files, mut invalid_files) = (0, 0, 0, 0);

    let mut unreadable = [0usize; 2];
    for (position, &i) in order.iter().enumerate() {
        check(position, order.len())?;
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
        let group = text_group(&lower, true);
        let folder = path.rsplit_once('/').map_or(path.as_str(), |(parent, _)| parent);
        let capped = match group {
            0 => posts.len() >= MAX_POSTS,
            1 => message_total >= MAX_MESSAGES ||
                (conversations.len() >= MAX_CONVERSATIONS && !conversations.contains_key(folder)),
            _ => record_total >= MAX_DATA_RECORDS,
        };
        if capped {
            capped_files[group] += 1;
            files_skipped += 1;
            continue;
        }
        if file.size() > MAX_TEXT_FILE_BYTES {
            oversized_files += 1;
            files_skipped += 1;
            continue;
        }
        if attempts >= MAX_TEXT_FILES {
            file_budget_files += 1;
            files_skipped += 1;
            continue;
        }
        if bytes_read.saturating_add(file.size()) > MAX_TOTAL_TEXT_BYTES {
            byte_budget_files += 1;
            files_skipped += 1;
            continue;
        }
        attempts += 1;
        let mut bytes = Vec::with_capacity(file.size() as usize);
        // A checked upper bound also protects against inaccurate ZIP directory sizes.
        file.by_ref().take(MAX_TEXT_FILE_BYTES + 1).read_to_end(&mut bytes)
            .map_err(|_| "An HTML or JSON member could not be read safely.".to_owned())?;
        if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
            oversized_files += 1;
            files_skipped += 1;
            continue;
        }
        bytes_read += bytes.len() as u64;
        let before = posts.len() + message_total;
        if is_html {
            let html_text = match std::str::from_utf8(&bytes) {
                Ok(value) => value,
                Err(_) => {
                    invalid_files += 1;
                    files_skipped += 1;
                    if warnings.len() < 8 {
                        warnings.push(format!("Could not decode HTML as UTF-8: {}", friendly_file_name(&path)));
                    }
                    continue;
                }
            };
            html::ingest_html(&path, html_text, &mut posts, &mut conversations,
                &mut categories, &mut message_total, &mut record_total);
            if group < 2 && before == posts.len() + message_total &&
                !matches!(lower.rsplit('/').next(), Some("index.html" | "index.htm")) {
                unreadable[group] += 1;
            }
            html_files_read += 1;
            files_read += 1;
            continue;
        }
        let value: Value = match serde_json::from_slice(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes)) {
            Ok(v) => v,
            Err(_) => {
                invalid_files += 1;
                files_skipped += 1;
                if warnings.len() < 8 {
                    warnings.push(format!("Could not parse JSON: {}", friendly_file_name(&path)));
                }
                continue;
            }
        };
        files_read += 1;
        json_files_read += 1;
        if message_document(&lower, true) {
            ingest_messages(&value, &path, &mut conversations, &mut message_total);
        } else if post_document(&lower, true) {
            ingest_posts(&value, &path, &mut posts);
        } else {
            collect_data(&value, &path, &mut categories, &mut record_total);
        }
        if group < 2 && before == posts.len() + message_total {
            unreadable[group] += 1;
        }
    }
    for (count, kind) in unreadable.into_iter().zip(["post", "message"]) {
        if count > 0 {
            warnings.push(format!("No readable entries in {count} {kind} file(s). These files may be empty or use an unsupported layout. Check Archive files for the originals."));
        }
    }

    posts.sort_by(|a, b| b.timestamp.cmp(&a.timestamp).then_with(|| a.id.cmp(&b.id)));
    let mut threads: Vec<Conversation> = conversations.into_values().collect();
    for thread in &mut threads {
        thread.messages.sort_by(|a, b| a.timestamp.cmp(&b.timestamp).then_with(|| a.id.cmp(&b.id)));
        thread.last_timestamp = thread.messages.iter().filter_map(|m| m.timestamp).max();
    }
    threads.sort_by(|a, b| b.last_timestamp.cmp(&a.last_timestamp).then_with(|| a.title.cmp(&b.title)));
    let mut data_categories: Vec<DataCategory> = categories.into_values().collect();
    data_categories.sort_by(|a, b| b.file_count.cmp(&a.file_count).then_with(|| a.label.cmp(&b.label)));
    for item in &mut data_categories {
        item.records.sort_by_key(|record| std::cmp::Reverse(record.timestamp));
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
    if files_skipped > 0 {
        warnings.push(format!("{files_skipped} HTML/JSON files were not included. This is a partial preview; your original ZIP is unchanged."));
        for (count, reason) in [
            (capped_files[0], "the post preview limit was reached"),
            (capped_files[1], "a message or conversation preview limit was reached"),
            (capped_files[2], "the account-data preview limit was reached"),
            (oversized_files, "they exceeded the 4 MiB per-file limit"),
            (file_budget_files, "the shared 1,000-file read budget was reached"),
            (byte_budget_files, "they would exceed the shared 48 MiB text budget"),
            (invalid_files, "their JSON or text encoding could not be decoded"),
        ] {
            if count > 0 { warnings.push(format!("{count} files were skipped because {reason}.")); }
        }
    }
    let format_hint = match (json_files_read > 0, html_files_read > 0) {
        (true, true) => "Mixed JSON and HTML",
        (true, false) => "JSON",
        (false, true) => "HTML",
        (false, false) => "No supported files",
    }.to_owned();
    Ok(SocialArchive {
        posts, conversations: threads, data_categories,
        files_read, json_files_read, html_files_read, format_hint, files_skipped, warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    // Compare the two algorithms on identical bytes, independently of Windows
    // file open, hashing and ZIP directory parsing. Do not assert wall times.
    #[test]
    #[ignore = "optimized synthetic import timings"]
    fn compare_inventory_and_preview_passes() {
        let parent = "Family reunion 2025/Camera originals/".repeat(12);
        let names: Vec<_> = (0..100_000).map(|n| format!("photos/{parent}Trip-{n}/image-{n}.jpg")).collect();
        let mut files: Vec<_> = names.iter().map(|name| (name.as_str(), "x")).collect();
        files.extend([("account/about.json", "[]"), ("posts/your_posts_1.json", "[]")]);
        let bytes = fixture(&files).into_inner().into_inner();
        let mut times = [Vec::new(), Vec::new()];
        let mut expected = None;
        for round in 0..6 {
            for step in 0..2 {
                let mode = (step + round) % 2;
                let mut zip = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
                let start = std::time::Instant::now();
                let pair = if mode == 0 {
                    let report = crate::archive::scan_zip_checked(&mut zip, "example.zip".into(), |_, _| Ok(())).unwrap();
                    (report, scan_checked(&mut zip, |_, _| Ok(())).unwrap())
                } else {
                    scan_profile(&mut zip, "example.zip".into(), |_, _, _| Ok(())).unwrap()
                };
                times[mode].push(start.elapsed().as_micros());
                let result = serde_json::to_vec(&pair).unwrap();
                if let Some(previous) = &expected {
                    assert_eq!(previous, &result);
                } else {
                    expected = Some(result);
                }
            }
        }
        for (mode, samples) in times.iter_mut().enumerate() {
            samples.sort_unstable();
            eprintln!("import mode={mode} median_us={} samples={samples:?}", (samples[2] + samples[3])/2);
        }
    }

    #[test]
    fn combined_inventory_matches_standalone_preview_and_keeps_slots_beyond_preview_limit() {
        let names: Vec<_> = (0..5_001).map(|i| format!("photos/Trip-{i}/ÉtÉ.JPG")).collect();
        let mut files: Vec<_> = names.iter().map(|name| (name.as_str(), "image")).collect();
        files.extend([
            ("MESSAGES/inbox/example/message_2.JSON", r#"{"messages":[{"text":"second"}]}"#),
            (r"messages\inbox\example\message_1.json", r#"{"messages":[{"text":"first"}]}"#),
            ("your_posts_2.json", r#"{"posts_v1":[{"text":"snow"}]}"#),
            ("account/profile.htm", "<article>hello</article>"),
            ("facebook/about.json", r#"{"title":"test"}"#),
        ]);
        let mut zip = fixture(&files);
        let independent_report = crate::archive::scan_zip(zip.clone(), "test.zip".into()).unwrap();
        let independent_social = scan(zip.clone()).unwrap();
        let mut stages = Vec::new();
        let (report, social) = scan_profile(&mut zip, "test.zip".into(), |stage, n, total| {
            stages.push((stage, n, total));
            Ok(())
        }).unwrap();
        let report = serde_json::to_value(report).unwrap();
        assert_eq!(report, serde_json::to_value(independent_report).unwrap());
        assert_eq!(report["displayedFiles"], 5000);
        assert_eq!(report["totalFiles"], files.len());
        assert_eq!(report["formatHint"], "Facebook-style export");
        assert_eq!(social.posts.len(), 1);
        assert_eq!(social.conversations.iter().map(|c| c.messages.len()).sum::<usize>(), 2);
        assert_eq!(serde_json::to_value(social).unwrap(), serde_json::to_value(independent_social).unwrap());
        assert_eq!(stages.iter().filter(|s| s.0 == "inventory").count(), files.len());
        assert_eq!(stages[files.len()], ("organize", 0, 1));
        assert_eq!(stages[files.len()+1], ("preview", 0, 5));
    }

    #[test]
    fn late_unsafe_members_abort_before_preview_and_each_stage_can_cancel() {
        for unsafe_name in ["../bad.jpg", "a/../b.json", r"photos\..\broken.png", "C:/unsafe.gif", "bad\u{85}.mp4"] {
            let mut zip = fixture(&[("posts/a.json", "[]"), (unsafe_name, "x")]);
            let result = scan_profile(&mut zip, "bad.zip".into(), |stage, _, _| {
                assert_eq!(stage, "inventory");
                Ok(())
            });
            assert!(result.is_err(), "accepted {unsafe_name:?}");
        }
        for stop in ["inventory", "organize", "preview"] {
            let mut zip = fixture(&[("photos/a.jpg", "x"), ("data.json", "[]")]);
            let result = scan_profile(&mut zip, "test.zip".into(), |stage, _, _| {
                if stage == stop { return Err("stopped".into()); }
                Ok(())
            });
            assert_eq!(result.err().as_deref(), Some("stopped"));
        }
    }

    #[test]
    fn account_limit_cannot_hide_alternate_posts_and_message_parts() {
        let accounts = serde_json::to_string(&vec![serde_json::json!({"title":"fictional"}); MAX_DATA_RECORDS]).unwrap();
        let result = scan(fixture(&[
            ("data.json", &accounts),
            ("your_posts_2.json", r#"{"posts_v1":[{"text":"snow"}]}"#),
            ("messages/inbox/example/message.json", r#"{"messages":[{"text":"rain"}]}"#),
            ("your_posts_3.json", r#"{"unknown":[]}"#),
            ("messages/inbox/empty/message.htm", "<article>Unsupported</article>"),
        ])).unwrap();
        assert_eq!(result.posts.len(), 1);
        assert_eq!(result.conversations.len(), 1);
        assert_eq!(result.files_skipped, 0);
        assert_eq!(result.warnings.iter().filter(|w| w.contains("unsupported layout")).count(), 2);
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

    /// Set OFFLINE_ACCEPTANCE_FIXTURES after generating fictional ZIP archives.
    /// The ordinary local Rust test suite remains self-contained without them.
    /// CI's Windows milestone job MUST set this variable so these tests run.
    fn generated_zip(name: &str) -> Option<ZipArchive<std::fs::File>> {
        let root = std::env::var_os("OFFLINE_ACCEPTANCE_FIXTURES")?;
        let path = std::path::PathBuf::from(root).join(name);
        let file = std::fs::File::open(&path).unwrap_or_else(|err| {
            panic!("Required fictional acceptance fixture {} could not open: {err}", path.display())
        });
        Some(ZipArchive::new(file).expect("synthetic test ZIP should be valid"))
    }

    #[test]
    fn json_message_file_budget_does_not_starve_later_posts_or_account_data() {
        let mut files: Vec<(String, String)> = (0..MAX_TEXT_FILES).map(|i| (
            format!("messages/inbox/fictional/message_{i}.json"),
            r#"{"messages":[{"sender_name":"Fictional","content":"Hello"}]}"#.into(),
        )).collect();
        files.push(("posts/your_posts_1.json".into(),
            r#"{"posts_v2":[{"data":[{"post":"Fictional picnic"}]}]}"#.into()));
        files.push(("personal_information/profile.json".into(),
            r#"[{"title":"Fictional account"}]"#.into()));
        let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
        let result = scan(fixture(&refs)).unwrap();
        assert_eq!(result.posts.len(), 1);
        assert_eq!(result.posts[0].text, "Fictional picnic");
        assert!(!result.data_categories.is_empty());
        assert_eq!(result.conversations[0].messages.len(), MAX_TEXT_FILES - 2);
        assert_eq!(result.files_read, MAX_TEXT_FILES);
        assert_eq!(result.files_skipped, 2);
        assert!(result.warnings.iter().any(|warning| warning.contains("2 files were skipped because the shared 1,000-file")));
    }

    #[test]
    fn empty_message_pages_do_not_block_later_real_conversations_in_either_format() {
        for (extension, empty, message) in [
            ("json", r#"{"messages":[]}"#,
                r#"{"messages":[{"sender_name":"Fictional","content":"A real fixture message"}]}"#),
            ("html", "<html><h1>Empty fictional page</h1></html>",
                r#"<div class="_a6-g"><div class="_a6-h">Fictional</div><div class="_a6-p">A real fixture message</div></div>"#),
        ] {
            let mut files: Vec<(String, String)> = (0..MAX_CONVERSATIONS).map(|i|
                (format!("messages/inbox/empty_{i}/message_1.{extension}"), empty.into())).collect();
            files.push((format!("messages/inbox/valid/message_1.{extension}"), message.into()));
            let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
            let result = scan(fixture(&refs)).unwrap();
            assert_eq!(result.conversations.len(), 1, "{extension}");
            assert_eq!(result.conversations[0].messages.len(), 1);
            assert_eq!(result.conversations[0].id, "messages/inbox/valid");
            assert_eq!(result.files_skipped, 0);
        }
    }

    #[test]
    fn conversation_cap_skips_new_threads_but_still_merges_existing_parts() {
        let body = r#"{"messages":[{"content":"Fictional message"}]}"#;
        let mut files: Vec<(String, String)> = (0..=MAX_CONVERSATIONS).map(|i|
            (format!("messages/inbox/thread_{i}/message_1.json"), body.into())).collect();
        files.push(("messages/inbox/thread_0/message_2.json".into(), body.into()));
        let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
        let result = scan(fixture(&refs)).unwrap();
        assert_eq!(result.conversations.len(), MAX_CONVERSATIONS);
        assert_eq!(result.conversations.iter().find(|thread| thread.id.ends_with("/thread_0")).unwrap().messages.len(), 2);
        assert_eq!(result.files_skipped, 1);
        assert!(result.warnings.iter().any(|warning| warning.contains("1 files were skipped because a message or conversation")));
    }

    #[test]
    fn later_parts_of_one_thread_do_not_hide_another_threads_first_page() {
        let body = serde_json::json!({"messages": vec![serde_json::json!({"content":"Fictional message"}); 2_000]}).to_string();
        let mut files: Vec<(String, String)> = (1..=6).map(|part|
            (format!("messages/inbox/long_thread/message_{part}.json"), body.clone())).collect();
        files.push(("messages/inbox/other_thread/message_1.json".into(),
            r#"{"messages":[{"content":"Another fictional conversation"}]}"#.into()));
        let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
        let result = scan(fixture(&refs)).unwrap();
        assert_eq!(result.conversations.len(), 2);
        assert_eq!(result.conversations.iter().map(|thread| thread.messages.len()).sum::<usize>(), MAX_MESSAGES);
        assert_eq!(result.conversations.iter().find(|thread| thread.id.ends_with("/other_thread")).unwrap().messages.len(), 1);
    }

    #[test]
    fn message_pages_are_scheduled_numerically_for_html_and_json() {
        for extension in ["html", "json"] {
            let names: Vec<_> = [10, 2, 1].iter().map(|part|
                format!("messages/inbox/fictional/message_{part}.{extension}")).collect();
            let refs: Vec<_> = names.iter().map(|name| (name.as_str(), "")).collect();
            let mut zip = fixture(&refs);
            assert_eq!(balanced_text_order(&mut zip).unwrap(), vec![2, 1, 0]);
        }
        assert_eq!(message_part("messages/inbox/fictional/messages_2.json"), 2);
        assert_eq!(message_part("messages/inbox/fictional/message.html"), 1);
    }

    #[test]
    fn capped_post_files_are_not_decoded_and_other_categories_still_import() {
        let posts = serde_json::json!({"posts_v2": vec![serde_json::json!({"data":[{"post":"Fictional post"}]}); MAX_POSTS]}).to_string();
        let result = scan(fixture(&[
            ("posts/part_1.json", &posts),
            ("posts/part_2.json", "not JSON; must never be decoded after the post cap"),
            ("messages/inbox/valid/message_1.json", r#"{"messages":[{"content":"Fictional message"}]}"#),
            ("personal_information/profile.json", r#"[{"title":"Fictional account","value":"Fixture"}]"#),
        ])).unwrap();
        assert_eq!(result.posts.len(), MAX_POSTS);
        assert_eq!(result.conversations[0].messages.len(), 1);
        assert_eq!(result.data_categories[0].records.len(), 1);
        assert_eq!(result.files_read, 3);
        assert_eq!(result.files_skipped, 1);
        assert!(result.warnings.iter().any(|warning| warning.contains("the post preview limit was reached")));
        assert!(!result.warnings.iter().any(|warning| warning.contains("Could not parse JSON")));
    }

    #[test]
    fn skipped_file_reasons_distinguish_oversized_and_invalid_json() {
        let oversized = " ".repeat(MAX_TEXT_FILE_BYTES as usize + 1);
        let result = scan(fixture(&[
            ("posts/huge.json", &oversized),
            ("posts/broken.json", "not JSON"),
            ("posts/valid.json", r#"[{"data":[{"post":"Fictional post"}]}]"#),
        ])).unwrap();
        assert_eq!(result.posts.len(), 1);
        assert_eq!(result.files_skipped, 2);
        assert!(result.warnings.iter().any(|warning| warning.contains("exceeded the 4 MiB per-file limit")));
        assert!(result.warnings.iter().any(|warning| warning.contains("JSON or text encoding could not be decoded")));
    }

    #[test]
    fn html_message_byte_budget_does_not_starve_later_posts_or_account_data() {
        let mut body = "<html></html>".to_owned();
        body.push_str(&" ".repeat(MAX_TEXT_FILE_BYTES as usize - body.len()));
        let mut files: Vec<(String, String)> = (0..12).map(|i| (
            format!("messages/inbox/fictional/message_{i}.html"), body.clone(),
        )).collect();
        files.push(("posts/your_posts_1.html".into(),
            r#"<div class="_a6-g"><div class="_a6-p">Fictional picnic</div></div>"#.into()));
        files.push(("personal_information/profile.html".into(),
            "<html><p>Fictional account</p></html>".into()));
        let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
        let result = scan(fixture(&refs)).unwrap();
        assert_eq!(result.posts.len(), 1);
        // Eleven 4 MiB message pages plus the two small other categories.
        assert_eq!(result.files_read, 13);
        assert_eq!(result.files_skipped, 1);
        assert!(result.warnings.iter().any(|warning| warning.contains("would exceed the shared 48 MiB text budget")));
    }

    #[test]
    fn balancing_still_rejects_unsafe_paths_beyond_the_text_file_budget() {
        let mut files: Vec<(String, String)> = (0..MAX_TEXT_FILES).map(|i|
            (format!("posts/part_{i}.json"), "[]".into())).collect();
        files.push(("../outside.txt".into(), "not imported".into()));
        let refs: Vec<_> = files.iter().map(|(name, body)| (name.as_str(), body.as_str())).collect();
        assert!(scan(fixture(&refs)).unwrap_err().contains("Unsafe path"));
    }

    #[test]
    fn generated_json_export_populates_real_native_post_message_and_data_adapters() {
        let Some(zip) = generated_zip("family-json.zip") else { return; };
        let decoded = scan(zip).expect("parse fictional JSON ZIP");
        assert_eq!(decoded.posts.len(), 3);
        assert!(decoded.posts.iter().any(|post|
            post.text.contains("picnic") &&
            post.media_paths.contains(&"photos/picnic.png".to_owned())));
        assert!(decoded.posts.iter().any(|post| post.timestamp.is_none()));
        assert!(decoded.posts.iter().any(|post| post.timestamp == Some(1_700_000_000)));
        assert_eq!(decoded.conversations.len(), 1);
        assert_eq!(decoded.conversations[0].messages.len(), 3);
        assert!(decoded.data_categories.iter().any(|cat| cat.id == "searches"));
        assert_eq!(decoded.files_skipped, 0);
    }

    #[test]
    fn generated_html_export_populates_real_native_html_adapter_and_local_media() {
        let Some(zip) = generated_zip("family-html.zip") else { return; };
        let decoded = scan(zip).expect("parse fictional HTML ZIP");
        assert_eq!(decoded.posts.len(), 1);
        assert!(decoded.posts[0].text.contains("picnic"));
        assert!(decoded.posts[0].timestamp.is_some());
        assert!(decoded.posts[0].media_paths.iter().any(|path|
            path == "your_facebook_activity/photos/picnic.png"));
        assert_eq!(decoded.conversations.len(), 1);
        assert_eq!(decoded.conversations[0].messages.len(), 2);
        assert_eq!(decoded.files_skipped, 0);
    }

    #[test]
    fn generated_invalid_and_navigation_only_zips_have_no_decoded_memories() {
        for name in ["navigation-only.zip", "invalid-json.zip", "media-only.zip"] {
            let Some(zip) = generated_zip(name) else { return; };
            let decoded = scan(zip).expect("scan fictional edge-case ZIP");
            assert_eq!(decoded.posts.len(), 0, "invented post in {name}");
            assert!(decoded.conversations.is_empty(), "invented messages in {name}");
            assert!(decoded.data_categories.is_empty(), "invented account data in {name}");
            if name == "invalid-json.zip" {
                assert!(decoded.files_skipped >= 1, "malformed JSON was not reported");
            }
        }
    }

    #[test]
    fn generated_numeric_timestamp_variants_have_expected_known_unknown_dates() {
        let Some(zip) = generated_zip("timestamp-variants.zip") else { return; };
        let decoded = scan(zip).expect("scan timestamp variant ZIP");
        assert_eq!(decoded.posts.len(), 4);
        assert_eq!(decoded.posts.iter().filter(|p| p.timestamp.is_none()).count(), 1);
        assert_eq!(decoded.posts.iter().filter(|p| p.timestamp == Some(1_700_000_000)).count(), 3);
    }

    #[test]
    fn normalizes_facebook_json_timestamps_without_inventing_invalid_dates() {
        assert_eq!(time_at(&serde_json::json!({"timestamp": 1_700_000_000})), Some(1_700_000_000));
        assert_eq!(time_at(&serde_json::json!({"timestamp": "1700000000"})), Some(1_700_000_000));
        assert_eq!(time_at(&serde_json::json!({"timestamp_ms": 1_700_000_000_555_i64})), Some(1_700_000_000));
        assert_eq!(time_at(&serde_json::json!({"timestamp_ms": "1700000000555"})), Some(1_700_000_000));
        assert_eq!(time_at(&serde_json::json!({"creation_timestamp": 1_700_000_000_555_i64})), Some(1_700_000_000));
        assert_eq!(time_at(&serde_json::json!({"timestamp": "invalid", "timestamp_ms": 1_600_000_000_000_i64})), Some(1_600_000_000));
        for bad in [
            serde_json::json!({"timestamp":"yesterday"}),
            serde_json::json!({"timestamp":-1}),
            serde_json::json!({"timestamp":253402300800_i64}),
            serde_json::json!({"timestamp_ms":-1000}),
            serde_json::json!({}),
        ] {
            assert_eq!(time_at(&bad), None, "accepted invalid value: {bad}");
        }
    }

    #[test]
    fn links_only_local_json_photo_references_and_rejects_remote_urls() {
        assert_eq!(
            media_reference("posts/part_1.json", "photos/synthetic.jpg", false).as_deref(),
            Some("photos/synthetic.jpg"),
        );
        assert_eq!(
            media_reference("messages/inbox/alex/message_1.json", "../photos/image.png", true).as_deref(),
            Some("messages/inbox/photos/image.png"),
        );
        for bad in ["https://example.com/image.jpg", "data:image/png;base64,a", "/absolute.png",
            "../../outside.jpg", "photos/evil.svg", "photos/x.jpg?token=abc"] {
            assert!(media_reference("posts/part_1.json", bad, false).is_none(), "{bad}");
        }
        let json = serde_json::json!({
            "videos": [{"uri":"clips/trip.mp4"},{"uri":"https://remote.test/clip.mp4"}],
            "photos": [{"uri": "photos/a.jpg"}, {"uri": "https://remote.test/evil.jpg"}],
            "attachments": [{"data": [{"media": {"uri": "photos/b.webp"}},
                                       {"external_context":{"uri":"https://remote.test/pic.jpg"}}]}]
        });
        assert_eq!(media_paths(&json, "posts/part_1.json"),
            vec!["photos/a.jpg", "clips/trip.mp4", "photos/b.webp"]);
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
    fn html_card_text_agrees_with_json_for_posts_messages_and_account_records() {
        let result = scan(fixture(&[
            ("posts/your_posts_1.html", r#"<div class="_a6-g"><div class="_a6-p">Hel<b>lo</b>, Zoë!<br>Second line.</div><div class="_a6-p">Last block.</div></div>"#),
            ("posts/your_posts_2.json", r#"{"posts":[{"text":"Hello, Zoë!\nSecond line.\nLast block."}]}"#),
            ("messages/inbox/fictional/message_1.html", r#"<div class="_a6-g"><div class="_a6-h">Zo<span>ë</span></div><div class="_a6-p">Hel<b>lo</b>, Zoë!<br>Second line.</div><div class="_a6-p">Last block.</div></div>"#),
            ("messages/inbox/fictional/message_2.json", r#"{"messages":[{"sender_name":"Zoë","content":"Hello, Zoë!\nSecond line.\nLast block."}]}"#),
            ("personal_information/profile.html", r#"<div class="_a6-g"><div class="_a6-h">Fictional account</div><div class="_a6-p"><p>First paragraph.</p><p>Second paragraph.</p></div><div class="_a6-p">Last block.</div></div>"#),
        ])).unwrap();
        assert_eq!(result.files_skipped, 0);
        assert_eq!(result.posts.len(), 2);
        assert_eq!(result.posts[0].text, result.posts[1].text);
        let messages = &result.conversations[0].messages;
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, result.posts[0].text);
        assert_eq!(messages[0].text, messages[1].text);
        assert_eq!(messages[0].sender, messages[1].sender);
        assert_eq!(result.data_categories[0].records[0].detail,
            "First paragraph.\nSecond paragraph.\nLast block.");
    }

    #[test]
    fn archived_message_parts_agree_on_sender_and_date_across_formats() {
        let archive = fixture(&[
            ("messages/archived_threads/example/message_1.json",
                "\u{feff}{\"messages\":[{\"sender_name\":\"Example\",\"timestamp_ms\":1609459200000,\"content\":\"JSON part\"}]}"),
            ("messages/archived_threads/example/message_2.html",
                r#"<article class="_a6-g"><b class="_a6-h">Example</b><p class="_a6-p">HTML part</p><time datetime="2021-01-01T00:00:00Z">localized date</time></article>"#),
        ]);
        let result = scan(archive).unwrap();
        assert_eq!(result.files_skipped, 0);
        assert_eq!(result.conversations.len(), 1);
        let messages = &result.conversations[0].messages;
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].sender, messages[1].sender);
        assert_eq!(messages[0].timestamp, Some(1609459200));
        assert_eq!(messages[1].timestamp, messages[0].timestamp);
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
        assert_eq!(result.json_files_read, 2);
        assert_eq!(result.html_files_read, 1);
        assert_eq!(result.posts.len(), 2);
        assert_eq!(result.posts[0].text, "Recent JSON post");
        assert!(result.data_categories.iter().any(|cat| cat.id == "advertising"));
    }

}
