//! Read-only batch producer for encrypted imports.
use super::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
#[path = "history_sources.rs"]
pub(crate) mod sources;

fn check_stop(stop: Option<&AtomicBool>) -> Result<(), String> {
    if stop.is_some_and(|flag| flag.load(Ordering::SeqCst)) { Err("The history source session was cancelled.".into()) } else { Ok(()) }
}

const MAX_RECORDS: usize = 500;
const MAX_RECORD_BYTES: usize = 1024 * 1024;
const REVISION: &str = "offline.facebook-records.v2";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cursor {
    version: u8,
    parser_revision: String,
    owner: String,
    epoch: String,
    source_sha256: String,
    document: usize,
    offset: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord { kind: &'static str, id: String, source_ordinal: usize, value: Value }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Document { entry_index: usize, source_path: String, format: &'static str }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    parser_revision: &'static str,
    owner: String,
    epoch: String,
    source_sha256: String,
    candidate_files: usize,
    document_index: usize,
    document: Option<Document>,
    records: Vec<HistoryRecord>,
    next_cursor: Option<String>,
    diagnostic: Option<&'static str>,
}

fn context(owner: &str, epoch: &str, source: &str, raw: Option<&str>) -> Result<Cursor, String> {
    if owner.is_empty() || owner.len() > 100 || !owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') ||
        uuid::Uuid::parse_str(epoch).map(|id| id.to_string() != epoch).unwrap_or(true) ||
        source.len() != 64 || !source.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("The workspace generation or source fingerprint is invalid.".into());
    }
    let cursor = if let Some(raw) = raw {
        if raw.len() > 8192 { return Err("The history cursor is too large.".into()); }
        serde_json::from_str::<Cursor>(raw).map_err(|_| "The history cursor is malformed.")?
    } else { Cursor {version: 3, parser_revision: REVISION.into(), owner: owner.into(), epoch: epoch.into(), source_sha256: source.into(), document: 0, offset: 0} };
    if !matches!(cursor.version, 2 | 3) || cursor.parser_revision != REVISION || cursor.owner != owner || cursor.epoch != epoch || cursor.source_sha256 != source ||
        cursor.document > MAX_ENTRIES || cursor.offset > MAX_TEXT_FILE_BYTES as usize {
        return Err("The history cursor does not match this workspace, source or parser.".into());
    }
    Ok(cursor)
}

struct Pager<'a> {
    cursor: &'a Cursor, entry: usize, path: &'a str,
    records: Vec<HistoryRecord>, bytes: usize, seen: usize, next: Option<usize>,
    stop: Option<Arc<AtomicBool>>,
}
impl<'a> Pager<'a> {
    fn new(cursor: &'a Cursor, entry: usize, path: &'a str) -> Self {
        Self {cursor, entry, path, records: Vec::new(), bytes: 2, seen: 0, next: None, stop: None}
    }
    fn visit(&mut self, index: usize, item: Option<(&'static str, Value)>) -> Result<bool, String> {
        check_stop(self.stop.as_deref())?;
        self.seen = index + 1;
        if index < self.cursor.offset { return Ok(true); }
        let Some((kind, value)) = item else { return Ok(true); };
        let identity = serde_json::to_vec(&(REVISION, &self.cursor.source_sha256, self.entry, self.path, index))
            .map_err(|_| "Could not identify a history record.")?;
        let record = HistoryRecord {kind, id: format!("{:x}", Sha256::digest(identity)), source_ordinal: index, value};
        let size = serde_json::to_vec(&record).map_err(|_| "Could not encode a history record.")?.len();
        if size + 2 > MAX_RECORD_BYTES { return Err("One history record exceeds the 1 MiB page budget. Nothing was skipped.".into()); }
        let next_bytes = self.bytes + size + usize::from(!self.records.is_empty());
        if self.records.len() >= MAX_RECORDS || next_bytes > MAX_RECORD_BYTES {
            self.next = Some(index); return Ok(false);
        }
        self.bytes = next_bytes; self.records.push(record); Ok(true)
    }
    fn finish(self) -> Result<(Vec<HistoryRecord>, Option<usize>), String> {
        if self.cursor.offset > self.seen { return Err("The history cursor is beyond this document.".into()); }
        Ok((self.records, self.next))
    }
}

fn json_page(value: &Value, path: &str, pager: &mut Pager<'_>) -> Result<(), String> {
    let lower = path.to_ascii_lowercase();
    let expanded = pager.cursor.version == 3;
    let messages = message_document(&lower, expanded);
    if post_document(&lower, expanded) && !messages {
        for (index, entry) in post_entries(value, expanded).into_iter().enumerate() {
            if !pager.visit(index, json_post(entry, path, index).map(|post| ("post", serde_json::json!(post))))? { break; }
        }
    } else if messages {
        let folder = path.rsplit_once('/').map_or(path, |(parent, _)| parent);
        let participants = thread_participants(value, expanded);
        let title = clipped(&string_at(value, &["title"]).filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| if participants.is_empty() {folder.rsplit('/').next().unwrap_or("Conversation").into()} else {participants.join(", ")}));
        for (index, entry) in message_entries(value, expanded).into_iter().enumerate() {
            let item = json_message(entry, path, index).map(|message| ("message", serde_json::json!({
                "conversationId":folder,"title":title,"participants":participants,"sourcePath":path,"message":message})));
            if !pager.visit(index, item)? { break; }
        }
    } else {
        let (category, label) = category_for(path);
        let items: Vec<&Value> = if let Some(array) = value.as_array() { array.iter().collect() }
            else { value.as_object().into_iter().flat_map(|map| map.values()).filter_map(Value::as_array).flatten().collect() };
        if items.is_empty() {
            pager.visit(0, Some(("data", serde_json::json!({"categoryId":category,"categoryLabel":label,"record":DataRecord {
                interaction: None, title: friendly_file_name(path), detail: "Structured export data available in this file.".into(),
                timestamp: time_at(value), source_path: path.into()}}))))?;
        } else {
            for (index, item) in items.into_iter().enumerate() {
                let title = string_at(item, &["title", "name", "query", "search", "label", "name_of_app"])
                    .unwrap_or_else(|| format!("{} · {}", friendly_file_name(path), index + 1));
                let detail = string_at(item, &["description", "value", "text", "activity", "data"])
                    .unwrap_or_else(|| item.to_string().chars().take(240).collect());
                let record = DataRecord {interaction: engagement::action(category, item),
                    title: clipped(&title), detail: clipped(&detail), timestamp: time_at(item), source_path: path.into()};
                if !pager.visit(index, Some(("data", serde_json::json!({"categoryId":category,"categoryLabel":label,"record":record}))))? { break; }
            }
        }
    }
    Ok(())
}

fn read_page<R: Read + Seek>(mut archive: ZipArchive<R>, cursor: Cursor) -> Result<HistoryPage, String> {
    if archive.len() > MAX_ENTRIES { return Err("This ZIP exceeds the 250,000-entry safety limit.".into()); }
    // Validate the entire directory before reading any candidate, including paths after this batch.
    let order = balanced_text_order(&mut archive)?;
    read_window(&mut archive, &order, cursor, None)
}

fn read_window<R: Read + Seek>(archive: &mut ZipArchive<R>, order: &[usize], mut cursor: Cursor,
    stop: Option<Arc<AtomicBool>>) -> Result<HistoryPage, String> {
    check_stop(stop.as_deref())?;
    if cursor.document > order.len() || cursor.document == order.len() && cursor.offset != 0 {
        return Err("The history cursor is beyond this archive.".into());
    }
    let mut result = HistoryPage {parser_revision: REVISION, owner: cursor.owner.clone(), epoch: cursor.epoch.clone(),
        source_sha256: cursor.source_sha256.clone(), candidate_files: order.len(), document_index: cursor.document, document: None,
        records: Vec::new(), next_cursor: None, diagnostic: None};
    if cursor.document == order.len() { return Ok(result); }
    let entry = order[cursor.document];
    let mut file = archive.by_index(entry).map_err(|_| "Could not read history file metadata.")?;
    let path = file.name().replace('\\', "/");
    let lower = path.to_ascii_lowercase();
    let json = lower.ends_with(".json");
    result.document = Some(Document {entry_index: entry, source_path: path.clone(), format: if json {"JSON"} else {"HTML"}});
    let mut bytes = Vec::new();
    if file.size() > MAX_TEXT_FILE_BYTES { result.diagnostic = Some("text-file-too-large"); }
    else {
        let mut chunk = [0_u8; 16 * 1024];
        loop {
            check_stop(stop.as_deref())?;
            let count = file.read(&mut chunk).map_err(|_| "Could not safely decode a history file.")?;
            if count == 0 { break; }
            bytes.extend_from_slice(&chunk[..count]);
            if bytes.len() as u64 > MAX_TEXT_FILE_BYTES { return Err("The history file exceeds its declared safety budget.".into()); }
        }
        if bytes.len() as u64 > MAX_TEXT_FILE_BYTES { return Err("The history file exceeds its declared safety budget.".into()); }
    }
    let mut pager = Pager::new(&cursor, entry, &path);
    pager.stop = stop.clone();
    check_stop(stop.as_deref())?;
    if result.diagnostic.is_none() {
        if json {
            match serde_json::from_slice::<Value>(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes)) {
                Ok(value) => json_page(&value, &path, &mut pager)?,
                Err(_) => result.diagnostic = Some("invalid-json"),
            }
        } else if let Ok(contents) = std::str::from_utf8(&bytes) {
            html::visit_history(&path, contents, cursor.version == 3, |index, record| pager.visit(index, record))?;
        } else { result.diagnostic = Some("unsupported-html-encoding"); }
    }
    check_stop(stop.as_deref())?;
    let (records, offset) = pager.finish()?;
    if records.is_empty() && result.diagnostic.is_none() { result.diagnostic = Some("no-recognized-records"); }
    result.records = records;
    if let Some(offset) = offset { cursor.offset = offset; }
    else { cursor.document += 1; cursor.offset = 0; }
    if cursor.document < order.len() { result.next_cursor = Some(serde_json::to_string(&cursor).map_err(|_| "Could not encode the next history cursor.")?); }
    Ok(result)
}

fn read_verified(path: &str, owner: &str, epoch: &str, expected: &str, raw: Option<&str>) -> Result<HistoryPage, String> {
    let cursor = context(owner, epoch, expected, raw)?;
    // Only Windows currently provides the required deny-write/delete source lock.
    #[cfg(not(windows))]
    { let _ = (path, cursor); Err("Verified history batch reading currently requires Windows source locking.".into()) }
    #[cfg(windows)]
    {
        let file = crate::faces::bound_source(path, expected)?;
        let archive = ZipArchive::new(file).map_err(|_| "The original ZIP is damaged.")?;
        read_page(archive, cursor)
    }
}

#[tauri::command]
pub async fn read_history_page(path: String, owner: String, epoch: String, expected: String, cursor: Option<String>) -> Result<HistoryPage, String> {
    tauri::async_runtime::spawn_blocking(move || read_verified(&path, &owner, &epoch, &expected, cursor.as_deref()))
        .await.map_err(|_| "History batch reading was interrupted.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::HashSet, io::{Cursor as Memory, Write}};
    const OWNER: &str = "fictional-owner";
    const EPOCH: &str = "12345678-1234-4234-8234-123456789abc";
    #[test]
    fn unicode_identity_matches_the_frontend_contract_fixture() {
        let fixture: Value = serde_json::from_str(include_str!("../../fixtures/history-reader-v2.json")).unwrap();
        let cursor = context(OWNER, EPOCH, fixture["sourceSha256"].as_str().unwrap(), None).unwrap();
        let path = fixture["document"]["sourcePath"].as_str().unwrap();
        let mut pager = Pager::new(&cursor, 4, path);
        pager.visit(0, Some(("post", fixture["records"][0]["value"].clone()))).unwrap();
        assert_eq!(serde_json::to_value(pager.finish().unwrap().0.remove(0)).unwrap(), fixture["records"][0]);
        assert_eq!(fixture["parserRevision"], REVISION);
    }
    fn fixture(files: Vec<(String, Vec<u8>)>) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Memory::new(Vec::new()));
        for (name, body) in files {
            zip.start_file(name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
            zip.write_all(&body).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }
    fn page(bytes: &[u8], raw: Option<&str>) -> Result<HistoryPage, String> {
        let source = format!("{:x}", Sha256::digest(bytes));
        read_page(ZipArchive::new(Memory::new(bytes)).unwrap(), context(OWNER, EPOCH, &source, raw)?)
    }
    fn collect(bytes: &[u8]) -> (Vec<HistoryRecord>, Vec<String>, usize) {
        let (mut records, mut diagnostics, mut count) = (Vec::new(), Vec::new(), 0);
        let mut cursor = None;
        loop {
            let result = page(bytes, cursor.as_deref()).unwrap(); count += 1;
            assert!(result.records.len() <= MAX_RECORDS);
            assert!(serde_json::to_vec(&result.records).unwrap().len() <= MAX_RECORD_BYTES);
            if let Some(diagnostic) = result.diagnostic { diagnostics.push(diagnostic.into()); }
            records.extend(result.records);
            assert!(result.next_cursor.is_none() || result.next_cursor != cursor);
            cursor = result.next_cursor;
            if cursor.is_none() { break; }
            assert!(count < 100);
        }
        (records, diagnostics, count)
    }

    #[test]
    fn alternate_exports_agree_in_preview_and_saved_history() {
        let bytes = fixture(vec![
            ("YOUR_POSTS_12.JSON".into(), r#"{"your_posts_v2":[{"text":"湖","timestamp":"2020-12-31T19:00:00-05:00"}]}"#.as_bytes().to_vec()),
            ("posts.html".into(), br#"<div class="_a6-g"><div class="_a6-p">Snow</div><time datetime="2021-01-01T00:00:00Z"></time></div>"#.to_vec()),
            ("messages/inbox/test/messages.json".into(), r#"{"participants":["Zoë",{"name":"Lee"}],"messages_v2":[{"sender":"Zoë","text":"🎵","timestamp":"2021-01-01T00:00:00Z"}]}"#.as_bytes().to_vec()),
            ("messages/inbox/test/message_2.json".into(), br#"{"messages":[{"sender_name":"Lee","content":"Hi","timestamp":"01/02/2021"}]}"#.to_vec()),
            ("your_posts_notes.json".into(), br#"[{"text":"other"}]"#.to_vec()),
            ("other/messages.json".into(), br#"[{"text":"other"}]"#.to_vec()),
        ]);
        let preview = scan(ZipArchive::new(Memory::new(&bytes)).unwrap()).unwrap();
        assert_eq!(preview.posts.len(), 2);
        assert!(preview.posts.iter().all(|p| p.timestamp == Some(1609459200)));
        assert_eq!(preview.conversations.len(), 1);
        let messages = &preview.conversations[0].messages;
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].timestamp, None);
        assert_eq!(messages[1].text, "🎵");
        let (records, warnings, _) = collect(&bytes);
        assert!(warnings.is_empty());
        assert_eq!(records.len(), 6);
        for post in &preview.posts {
            assert!(records.iter().any(|r| r.kind == "post" && r.value == serde_json::json!(post)));
        }
        for message in messages {
            assert!(records.iter().any(|r| r.kind == "message" && r.value["message"] == serde_json::json!(message)));
        }
        assert!(records.iter().any(|r| r.value["participants"] == serde_json::json!(["Zoë", "Lee"])));
        assert_eq!(records.iter().filter(|r| r.kind == "data").count(), 2);
    }

    #[test]
    fn section_cards_and_machine_dates_agree_across_readers() {
        let bytes = fixture(vec![("posts/your_posts.html".into(),
            br#"<section class="_a6-g"><div class="_a6-p">Lake</div><abbr data-utime="1609459200">ambiguous</abbr></section>
                <section class="_a6-g"><div class="_a6-p">Town</div><abbr data-utime="-10">01/02/03</abbr></section>"#.to_vec())]);
        let preview = scan(ZipArchive::new(Memory::new(&bytes)).unwrap()).unwrap();
        assert_eq!(preview.posts.len(), 2);
        assert_eq!(preview.posts[0].timestamp, Some(1609459200));
        assert_eq!(preview.posts[1].timestamp, None);
        let (records, _, _) = collect(&bytes);
        assert_eq!(records.len(), 2);
        for (record,post) in records.iter().zip(&preview.posts) {
            assert_eq!(record.value, serde_json::json!(post));
        }
    }

    #[test]
    fn old_and_new_checkpoints_keep_their_own_layout_across_pages() {
        let rows = vec![serde_json::json!({"text":"fiction"}); 501];
        let bytes = fixture(vec![("your_posts.json".into(), serde_json::to_vec(&rows).unwrap())]);
        let first = page(&bytes, None).unwrap();
        assert_eq!(first.records.len(), 500);
        let mut cursor: Value = serde_json::from_str(first.next_cursor.as_ref().unwrap()).unwrap();
        assert_eq!(cursor["version"], 3);
        for (version, kind) in [(3, "post"), (2, "data")] {
            cursor["version"] = version.into();
            let last = page(&bytes, Some(&cursor.to_string())).unwrap();
            assert_eq!(last.records.len(), 1);
            assert_eq!(last.records[0].kind, kind);
            assert_eq!(last.records[0].source_ordinal, 500);
            assert!(last.next_cursor.is_none());
        }
        cursor["version"] = 4.into();
        assert!(page(&bytes, Some(&cursor.to_string())).is_err());
    }

    // Compare the same fictional account at the preview and paged-reader boundaries.
    // Deliberately keep equal records in separate documents, including a split thread.
    fn paired_export(html: [bool; 4]) -> Vec<u8> {
        let mut files = vec![];
        for (i, stem) in ["posts/your_posts_1", "messages/inbox/湖/message_1",
            "comments/comments", "messages/inbox/湖/message_2"].iter().enumerate() {
            let count = if i == 0 { 501 } else { 2 };
            let mut cards = String::from("<h1>Weekend plans</h1>");
            let mut rows = vec![];
            for ordinal in 0..count {
                let body = if ordinal == 0 { "Zoë & 橋 🌿\nDeux".to_owned() } else { format!("Note {ordinal}") };
                let mut row = match i {
                    0 => serde_json::json!({"author":"Renée","data":[{"post":body}]}),
                    2 => serde_json::json!({"title":"Renée","value":body}),
                    _ => serde_json::json!({"sender_name":"Renée","content":body}),
                };
                let mut time = "";
                if ordinal == 0 {
                    row["timestamp_ms"] = serde_json::json!(1609459200000_i64);
                    time = r#"<time datetime="2021-01-01T00:00:00Z">Jan</time>"#;
                }
                let escaped = body.replace('&', "&amp;").replace('\n', "<br>");
                cards.push_str(&format!(r#"<article class="_a6-g"><div class="_a6-h">Renée</div><div class="_a6-p">{escaped}</div>{time}</article>"#));
                rows.push(row);
            }
            let value = match i {
                0 => serde_json::json!({"posts_v2":rows}),
                2 => serde_json::json!({"comments_v2":rows}),
                _ => serde_json::json!({"title":"Weekend plans","messages":rows}),
            };
            files.push(if html[i] { (format!("{stem}.html"), cards.into_bytes()) }
                else { (format!("{stem}.json"), serde_json::to_vec(&value).unwrap()) });
        }
        fixture(files)
    }

    #[test]
    fn paired_exports_preserve_meaning_multiplicity_and_exact_source_across_resume() {
        let mut baseline = None;
        let mut all_ids = HashSet::new();
        for formats in [[false; 4], [true; 4], [false,true,true,false]] {
            let bytes = paired_export(formats);
            let preview = scan(ZipArchive::new(Memory::new(&bytes)).unwrap()).unwrap();
            assert_eq!(preview.html_files_read, formats.iter().filter(|&&html| html).count());
            assert_eq!((preview.posts.len(), preview.conversations.len(), preview.data_categories.len()), (501,1,1));
            assert_eq!(preview.conversations[0].messages.len(), 4);
            let mut cursor = None;
            let mut canonical = vec![];
            let mut ordinals = [0;4];
            let mut pages = 0;
            loop {
                let result = page(&bytes, cursor.as_deref()).unwrap();
                pages += 1;
                assert_eq!(result.diagnostic, None);
                let doc = result.document.unwrap();
                let entry = doc.entry_index;
                assert_eq!(doc.format, if formats[entry] {"HTML"} else {"JSON"});
                assert_eq!(doc.source_path, ZipArchive::new(Memory::new(&bytes)).unwrap().by_index(entry).unwrap().name());
                for row in result.records {
                    assert!(all_ids.insert(row.id));
                    assert_eq!(row.source_ordinal, ordinals[entry]);
                    ordinals[entry] += 1;
                    let v = row.value;
                    let legacy_id = format!("{}#{}", doc.source_path, row.source_ordinal);
                    let actual = match row.kind {
                        "post" => {
                            assert_eq!(v["sourcePath"], doc.source_path);
                            let post = preview.posts.iter().find(|p| p.id == legacy_id).unwrap();
                            assert_eq!(v, serde_json::json!(post));
                            (&v["author"], &v["text"], &v["timestamp"])
                        }
                        "message" => {
                            assert_eq!(v["sourcePath"], doc.source_path);
                            let chat = &preview.conversations[0];
                            assert_eq!(v["conversationId"], "messages/inbox/湖");
                            assert_eq!(v["title"], chat.title);
                            let message = chat.messages.iter().find(|m| m.id == legacy_id).unwrap();
                            assert_eq!(v["message"], serde_json::json!(message));
                            let m = &v["message"];
                            (&m["sender"], &m["text"], &m["timestamp"])
                        }
                        "data" => {
                            let item = &v["record"];
                            assert_eq!(v["categoryId"], "engagement");
                            assert_eq!(item["sourcePath"], doc.source_path);
                            assert_eq!(*item, serde_json::json!(preview.data_categories[0].records[row.source_ordinal]));
                            (&item["title"], &item["detail"], &item["timestamp"])
                        }
                        _ => unreachable!(),
                    };
                    assert_eq!(actual.0, "Renée");
                    if row.source_ordinal == 0 {
                        assert_eq!(actual.1, "Zoë & 橋 🌿\nDeux");
                        assert_eq!(actual.2, 1609459200);
                    } else { assert!(actual.2.is_null()); }
                    canonical.push(serde_json::json!([row.kind, entry, row.source_ordinal, actual]));
                }
                cursor = result.next_cursor;
                if cursor.is_none() { break; }
                assert!(pages < 5);
            }
            assert_eq!(pages, 5);
            assert_eq!(ordinals, [501,2,2,2]);
            assert_eq!(baseline.get_or_insert_with(||canonical.clone()), &canonical);
        }
    }

    #[test]
    fn engagement_preserves_reported_zero_and_separates_account_actions() {
        let bytes = fixture(vec![
            ("posts/your_posts.json".into(), br#"[
                {"text":"First","views":708,"likes_count":0,"comment_count":5,"share_count":2,"reaction_count":17},
                {"text":"999 likes","views":-1,"comments":[1,2],"likes":"100","shares":0.5,"reaction_count":9007199254740992},
                {"text":"Conflicting","like_count":10,"likes_count":11,"data":[{"views":300}]}
            ]"#.to_vec()),
            ("comments_and_reactions/likes_and_reactions.json".into(), br#"{"reactions_v2":[
                {"data":[{"reaction":{"reaction":"LIKE"}}]},
                {"data":[{"reaction":{"reaction":"LOVE"}}]},
                {"data":[{"comment":{"comment":"Well done"}}]},
                {"title":"Liked a post","data":[{"reaction":{"reaction":"unknown"}}]},
                {"data":[{"comment":{"comment":"Test"},"reaction":{"reaction":"like"}}]}
            ]}"#.to_vec()),
            ("personal_information/profile.json".into(), br#"[{"data":[{"reaction":{"reaction":"LIKE"}}]}]"#.to_vec()),
        ]);
        let preview = scan(ZipArchive::new(Memory::new(&bytes)).unwrap()).unwrap();
        let (rows, diagnostics, _) = collect(&bytes);
        assert!(diagnostics.is_empty());
        assert_eq!(rows.len(), 9);
        let expected = serde_json::json!({"views":708,"likes":0,"comments":5,"shares":2,"reactions":17});
        assert_eq!(rows[0].value["engagement"], expected);
        assert_eq!(serde_json::json!(preview.posts[0].engagement), expected);
        for i in 1..=2 {
            assert!(preview.posts[i].engagement.is_empty());
            assert!(rows[i].value.get("engagement").is_none());
        }
        let actions = [Some("like"), Some("otherReaction"), Some("comment"), None, None];
        let category = preview.data_categories.iter().find(|c| c.id == "engagement").unwrap();
        for (i, action) in actions.into_iter().enumerate() {
            assert_eq!(category.records[i].interaction, action);
            assert_eq!(rows[i+3].value["record"]["interaction"].as_str(), action);
        }
        assert!(rows[8].value["record"].get("interaction").is_none());
    }

    #[test]
    fn json_posts_continue_beyond_preview_cap_with_stable_unique_ids() {
        let mut posts = vec![serde_json::json!({})];
        posts.extend((0..3_501).map(|i| serde_json::json!({"text":format!("Fictional post {i}")})));
        let bytes = fixture(vec![("posts/your_posts_1.json".into(), serde_json::to_vec(&serde_json::json!({"posts_v2":posts})).unwrap())]);
        let first = page(&bytes, None).unwrap();
        assert_eq!(serde_json::to_string(&first).unwrap(), serde_json::to_string(&page(&bytes, None).unwrap()).unwrap());
        assert_eq!(first.records.len(), 500);
        let cursor: Cursor = serde_json::from_str(first.next_cursor.as_deref().unwrap()).unwrap();
        assert_eq!(cursor.offset, 501); // Empty source entries do not shift provenance.
        let (records, diagnostics, count) = collect(&bytes);
        assert_eq!(records.len(), 3_501);
        assert_eq!(records.last().unwrap().value["text"], "Fictional post 3500");
        assert_eq!(records.iter().map(|record| &record.id).collect::<HashSet<_>>().len(), records.len());
        assert!(records.iter().all(|record| record.id.len() == 64 && record.kind == "post"));
        assert!(diagnostics.is_empty()); assert_eq!(count, 8);
    }

    #[test]
    fn json_messages_and_account_arrays_do_not_inherit_preview_record_caps() {
        let messages: Vec<_> = (0..12_050).map(|i| serde_json::json!({"sender_name":"Fictional","content":format!("Message {i}"),"timestamp_ms":1609459200000_i64})).collect();
        let data: Vec<_> = (0..140).map(|i| serde_json::json!({"title":format!("Fictional account row {i}")})).collect();
        let bytes = fixture(vec![
            ("messages/inbox/fictional/message_1.json".into(), serde_json::to_vec(&serde_json::json!({"title":"Fictional thread","participants":[{"name":"Fictional"}],"messages":messages})).unwrap()),
            ("personal_information/profile.json".into(), serde_json::to_vec(&serde_json::json!({"first":&data[..70],"second":&data[70..]})).unwrap()),
        ]);
        let (records, _, _) = collect(&bytes);
        let messages: Vec<_> = records.iter().filter(|record| record.kind == "message").collect();
        assert_eq!(messages.len(), 12_050);
        assert_eq!(messages.last().unwrap().value["message"]["text"], "Message 12049");
        assert_eq!(messages[0].value["message"]["timestamp"], 1609459200_i64);
        assert_eq!(messages[0].value["participants"][0], "Fictional");
        assert_eq!(records.iter().filter(|record| record.kind == "data").count(), 140);
    }

    #[test]
    fn html_posts_and_account_cards_continue_past_preview_caps() {
        let card = r#"<div class="_a6-g"><div class="_a6-h">Fictional</div><div class="_a6-p">Hel<b>lo</b><br>Next line.</div></div>"#;
        let bytes = fixture(vec![
            ("posts/your_posts_1.html".into(), card.repeat(3_105).into_bytes()),
            ("personal_information/profile.html".into(), card.repeat(75).into_bytes()),
        ]);
        let (records, diagnostics, _) = collect(&bytes);
        assert_eq!(records.iter().filter(|record| record.kind == "post").count(), 3_105);
        assert_eq!(records.iter().filter(|record| record.kind == "data").count(), 75);
        assert_eq!(records[0].value["text"], "Hello\nNext line.");
        assert!(diagnostics.is_empty());
    }

    #[test]
    fn html_and_json_messages_share_canonical_text_sender_and_date() {
        let card = r#"<article class="_a6-g"><div class="_a6-h">Zoë</div><div class="_a6-p">Hello<br>Next line.</div><time datetime="2021-01-01T00:00:00Z">localized</time></article>"#;
        let bytes = fixture(vec![
            ("messages/inbox/fictional/message_1.html".into(), format!("<h1>Fictional thread</h1>{}", card.repeat(517)).into_bytes()),
            ("messages/inbox/fictional/message_2.json".into(), serde_json::to_vec(&serde_json::json!({"title":"Fictional thread","messages":[{"sender_name":"Zoë","content":"Hello\nNext line.","timestamp_ms":1609459200000_i64}]})).unwrap()),
        ]);
        let (records, _, _) = collect(&bytes);
        assert_eq!(records.len(), 518);
        for field in ["text", "sender", "timestamp"] { assert_eq!(records[0].value["message"][field], records[517].value["message"][field]); }
        assert_eq!(records[0].value["title"], "Fictional thread");
    }

    #[test]
    fn utf8_payload_budget_produces_continuation_before_record_count_limit() {
        let posts = vec![serde_json::json!({"text":"🦊".repeat(2_000)}); 200];
        let bytes = fixture(vec![("posts/your_posts_1.json".into(), serde_json::to_vec(&posts).unwrap())]);
        let first = page(&bytes, None).unwrap();
        assert!(first.records.len() < 200);
        let (records, diagnostics, count) = collect(&bytes);
        assert_eq!(records.len(), 200); assert!(count > 1); assert!(diagnostics.is_empty());
        assert_eq!(records.last().unwrap().value["text"], "🦊".repeat(2_000));
    }

    #[test]
    fn oversized_single_record_is_rejected_instead_of_silently_skipped() {
        let name = "🦊".repeat(8_000);
        let value = serde_json::json!({"participants":vec![serde_json::json!({"name":name});30],
            "messages":[{"sender_name":name,"content":name}]});
        let bytes = fixture(vec![("messages/inbox/fictional/message_1.json".into(), serde_json::to_vec(&value).unwrap())]);
        assert!(page(&bytes, None).err().unwrap().contains("One history record"));
    }

    #[test]
    fn cursor_rejects_owner_generation_source_parser_and_position_changes() {
        let bytes = fixture(vec![("posts/one.json".into(), b"[]".to_vec())]);
        let source = format!("{:x}", Sha256::digest(&bytes));
        let base = context(OWNER, EPOCH, &source, None).unwrap();
        for field in ["owner", "epoch", "sourceSha256", "parserRevision", "version", "document", "offset", "unknown"] {
            let mut raw = serde_json::to_value(&base).unwrap();
            raw[field] = match field {
                "version" => serde_json::json!(9), "document" => serde_json::json!(MAX_ENTRIES + 1),
                "offset" => serde_json::json!(MAX_TEXT_FILE_BYTES + 1), _ => serde_json::json!("different"),
            };
            assert!(context(OWNER, EPOCH, &source, Some(&raw.to_string())).is_err(), "{field}");
        }
        let mut out_of_range = base.clone(); out_of_range.document = 2;
        assert!(page(&bytes, Some(&serde_json::to_string(&out_of_range).unwrap())).is_err());
        out_of_range.document = 0; out_of_range.offset = 1;
        assert!(page(&bytes, Some(&serde_json::to_string(&out_of_range).unwrap())).is_err());
        assert!(context(OWNER, EPOCH, &source, Some(&" ".repeat(8193))).is_err());
    }

    #[test]
    fn record_ids_distinguish_duplicate_member_positions_and_source_identity() {
        let a = context(OWNER, EPOCH, &"a".repeat(64), None).unwrap();
        let b = context(OWNER, EPOCH, &"b".repeat(64), None).unwrap();
        let mut ids = HashSet::new();
        for (cursor, entry) in [(&a, 0), (&a, 1), (&b, 0)] {
            let mut pager = Pager::new(cursor, entry, "posts/one.json");
            pager.visit(0, Some(("post", serde_json::json!({"text":"Fictional"})))).unwrap();
            ids.insert(pager.finish().unwrap().0.remove(0).id);
        }
        assert_eq!(ids.len(), 3);
    }

    #[test]
    fn unsafe_later_members_are_rejected_before_any_history_is_returned() {
        let bytes = fixture(vec![("posts/one.json".into(), br#"[{"text":"Fictional"}]"#.to_vec()),
            ("../private.json".into(), b"{}".to_vec())]);
        assert!(page(&bytes, None).err().unwrap().contains("Unsafe path"));
    }

    #[test]
    fn malformed_and_oversized_documents_advance_with_explicit_diagnostics() {
        let bytes = fixture(vec![
            ("posts/too_large.json".into(), vec![b' '; MAX_TEXT_FILE_BYTES as usize + 1]),
            ("posts/broken.json".into(), b"{invalid".to_vec()),
            ("posts/encoding.html".into(), vec![0xff,0xfe]),
            ("posts/valid.json".into(), br#"[{"text":"Fictional"}]"#.to_vec()),
        ]);
        let (records, diagnostics, count) = collect(&bytes);
        assert_eq!(records.len(), 1); assert_eq!(count, 4);
        for code in ["text-file-too-large", "invalid-json", "unsupported-html-encoding"] { assert!(diagnostics.iter().any(|d| d == code)); }
    }

    #[test]
    fn candidate_directory_is_not_cut_at_the_preview_file_budget() {
        let files = (0..1_001).map(|i| (format!("posts/part_{i}.json"), br#"[{"text":"Fictional"}]"#.to_vec())).collect();
        let bytes = fixture(files);
        assert_eq!(page(&bytes, None).unwrap().candidate_files, 1_001);
        let source = format!("{:x}", Sha256::digest(&bytes));
        let mut cursor = context(OWNER, EPOCH, &source, None).unwrap(); cursor.document = 1_000;
        let last = page(&bytes, Some(&serde_json::to_string(&cursor).unwrap())).unwrap();
        assert_eq!(last.records.len(), 1); assert!(last.next_cursor.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn verified_native_read_checks_zip_sha_and_releases_read_only_lock() {
        use std::fs;
        let bytes = fixture(vec![("posts/one.json".into(), br#"[{"text":"Fictional native record"}]"#.to_vec())]);
        let path = std::env::temp_dir().join(format!("offline-history-fictional-{}.zip", uuid::Uuid::new_v4()));
        fs::write(&path, &bytes).unwrap();
        let source = format!("{:x}", Sha256::digest(&bytes));
        let name = path.to_str().unwrap();
        assert!(read_verified(name, OWNER, EPOCH, &"0".repeat(64), None).is_err());
        let held = crate::faces::bound_source(name, &source).unwrap();
        assert!(fs::OpenOptions::new().write(true).open(&path).is_err()); drop(held);
        let result = read_verified(name, OWNER, EPOCH, &source, None).unwrap();
        assert_eq!(result.records.len(), 1); assert_eq!(result.source_sha256, source);
        assert!(fs::OpenOptions::new().write(true).open(&path).is_ok());
        assert_eq!(fs::read(&path).unwrap(), bytes); fs::remove_file(path).unwrap();
    }
}
