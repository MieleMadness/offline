//! Read-only ZIP import. Inventory precedes bounded in-memory content parsing.

use serde::Serialize;
use std::{
    fs::File,
    io::{Read, Seek},
    path::Path,
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
};
use zip::ZipArchive;

const MAX_ZIP_ENTRIES: usize = 250_000;
const MAX_NAME_BYTES: usize = 4_096;
const MAX_RETURNED_FILES: usize = 5_000;
const CATEGORIES: [(&str, &str); 9] = [
    ("photos", "Photos"),
    ("videos", "Videos"),
    ("messages", "Messages"),
    ("posts", "Posts"),
    ("comments", "Comments"),
    ("reactions", "Reactions"),
    ("friends", "Friends"),
    ("profile", "Profile"),
    ("other", "Other files"),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SectionSummary {
    id: &'static str,
    label: &'static str,
    count: usize,
    bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveEntry {
    path: String,
    section: &'static str,
    bytes: u64,
    kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveReport {
    archive_name: String,
    format_hint: &'static str,
    total_files: usize,
    total_uncompressed_bytes: u64,
    displayed_files: usize,
    entries: Vec<ArchiveEntry>,
    sections: Vec<SectionSummary>,
}

#[derive(Serialize)]
pub struct ImportedArchive {
    report: ArchiveReport,
    social: crate::social::SocialArchive,
}

#[derive(Default)]
pub struct ImportState(Mutex<Option<(String, Arc<AtomicBool>)>>);

impl ImportState {
    fn begin(&self, id: String) -> Result<Arc<AtomicBool>, String> {
        let mut active = self.0.lock().unwrap_or_else(|err| err.into_inner());
        if active.is_some() { return Err("An import is already in progress.".into()); }
        let flag = Arc::new(AtomicBool::new(false));
        *active = Some((id, flag.clone()));
        Ok(flag)
    }

    fn cancel(&self, id: &str) {
        let active = self.0.lock().unwrap_or_else(|err| err.into_inner());
        if let Some((current, flag)) = active.as_ref() {
            if current == id { flag.store(true, Ordering::Relaxed); }
        }
    }
}

#[tauri::command]
pub fn cancel_import(job_id: String, state: tauri::State<'_, ImportState>) {
    state.cancel(&job_id);
}

#[derive(Serialize)]
pub struct Progress {
    stage: &'static str,
    completed: usize,
    total: usize,
}

/// Keep both passes off the WebView thread and on the same open ZIP.
#[tauri::command]
pub async fn import_archive(
    path: String, job_id: String, progress: tauri::ipc::Channel<Progress>,
    state: tauri::State<'_, ImportState>,
) -> Result<ImportedArchive, String> {
    let cancelled = state.begin(job_id)?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut last = None;
        read_archive(path, |stage, completed, total| {
            if cancelled.load(Ordering::Relaxed) { return Err("Import cancelled.".into()); }
            // Never send filenames or archive content in progress notifications.
            let step = (stage, completed * 100 / total.max(1));
            if last != Some(step) {
                progress.send(Progress { stage, completed, total })
                    .map_err(|_| "The import window closed.".to_owned())?;
                last = Some(step);
            }
            Ok(())
        })
    }).await;
    state.0.lock().unwrap_or_else(|err| err.into_inner()).take();
    result.map_err(|_| "Archive processing stopped unexpectedly.".to_owned())?
}

fn read_archive(
    path: String, mut check: impl FnMut(&'static str, usize, usize) -> Result<(), String>,
) -> Result<ImportedArchive, String> {
    check("opening", 0, 0)?;
    let source = Path::new(&path);
    if !source.is_file() {
        return Err("Choose an existing ZIP file on your computer.".into());
    }
    if !source
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("Offline currently supports .zip archives only.".into());
    }
    let input = File::open(source)
        .map_err(|_| "The archive could not be opened. Check file permissions and try again.")?;
    let mut zip = ZipArchive::new(input)
        .map_err(|_| "This ZIP cannot be read. It may be damaged or use an unsupported format.")?;
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Archive.zip")
        .to_owned();
    let total = zip.len();
    let report = scan_zip(&mut zip, name, |i| check("inventory", i, total))?;
    let social = crate::social::scan(zip, |i| check("preview", i, total))?;
    check("preview", total, total)?;
    Ok(ImportedArchive { report, social })
}

fn safe_entry_name(name: &str) -> Option<String> {
    if name.is_empty() || name.len() > MAX_NAME_BYTES || name.contains('\0') {
        return None;
    }
    let clean = name.replace('\\', "/");
    if clean.starts_with('/')
        || clean.split('/').any(|part| {
            part == ".." || part.contains(':') || part.chars().any(char::is_control)
        })
    {
        return None;
    }
    Some(clean)
}

fn classify(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    let basename = lower.rsplit('/').next().unwrap_or("");
    let extension = basename.rsplit('.').next().unwrap_or("");

    if ["jpg", "jpeg", "png", "gif", "heic", "heif", "webp", "bmp", "tif", "tiff", "avif"]
        .contains(&extension)
    {
        return "photos";
    }
    if ["mp4", "mov", "m4v", "avi", "mkv", "webm", "3gp"].contains(&extension) {
        return "videos";
    }
    if lower.contains("message") || lower.contains("inbox/") || lower.contains("chat") {
        return "messages";
    }
    if lower.contains("comment") {
        return "comments";
    }
    if lower.contains("reaction") || lower.contains("like") {
        return "reactions";
    }
    if lower.contains("friend") || lower.contains("follower") {
        return "friends";
    }
    if lower.contains("posts/") || lower.contains("/posts") || lower.contains("timeline") {
        return "posts";
    }
    if lower.contains("profile") || lower.contains("personal_information") {
        return "profile";
    }
    "other"
}

fn scan_zip<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    archive_name: String,
    mut check: impl FnMut(usize) -> Result<(), String>,
) -> Result<ArchiveReport, String> {
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "This ZIP contains more than {MAX_ZIP_ENTRIES} entries. Large-archive support is planned for a later release."
        ));
    }

    let mut sections: Vec<SectionSummary> = CATEGORIES
        .iter()
        .map(|&(id, label)| SectionSummary {
            id,
            label,
            count: 0,
            bytes: 0,
        })
        .collect();
    let mut entries = Vec::new();
    let mut total_files = 0_usize;
    let mut total_uncompressed_bytes = 0_u64;
    let mut looks_like_facebook = false;

    for index in 0..archive.len() {
        check(index)?;
        // by_index reads the ZIP directory metadata. No uncompression is performed.
        let entry = archive
            .by_index(index)
            .map_err(|_| "The ZIP contains unreadable file metadata.")?;
        if entry.is_dir() {
            continue;
        }
        let name = safe_entry_name(entry.name())
            .ok_or("The archive has an unsafe or unsupported file path.")?;
        if entry.enclosed_name().is_none() {
            return Err("The archive contains a path that could escape its folder.".into());
        }

        let lower = name.to_ascii_lowercase();
        if lower.contains("your_facebook_activity/")
            || lower.starts_with("facebook/")
            || lower.contains("facebook_information/")
            || lower.starts_with("messages/inbox/")
        {
            looks_like_facebook = true;
        }
        let section = classify(&name);
        let bytes = entry.size();
        total_files += 1;
        total_uncompressed_bytes = total_uncompressed_bytes.saturating_add(bytes);
        if let Some(stat) = sections.iter_mut().find(|s| s.id == section) {
            stat.count += 1;
            stat.bytes = stat.bytes.saturating_add(bytes);
        }
        if entries.len() < MAX_RETURNED_FILES {
            let extension = lower
                .rsplit('/')
                .next()
                .and_then(|file| file.rsplit_once('.'))
                .map(|(_, ext)| ext)
                .unwrap_or("file")
                .chars()
                .take(12)
                .collect();
            entries.push(ArchiveEntry {
                path: name,
                section,
                bytes,
                kind: extension,
            });
        }
    }

    let displayed_files = entries.len();
    Ok(ArchiveReport {
        archive_name,
        format_hint: if looks_like_facebook {
            "Facebook-style export"
        } else {
            "ZIP archive"
        },
        total_files,
        total_uncompressed_bytes,
        displayed_files,
        entries,
        sections,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    fn fixture(files: &[(&str, &[u8])]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut output = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in files {
            output
                .start_file(*name, SimpleFileOptions::default().compression_method(CompressionMethod::Stored))
                .expect("create zip member");
            output.write_all(bytes).expect("write zip member");
        }
        let buffer = output.finish().expect("finish zip").into_inner();
        ZipArchive::new(Cursor::new(buffer)).expect("open synthetic zip")
    }

    #[test]
    #[ignore = "requires scripts/new-acceptance-fixtures.ps1 and OFFLINE_FIXTURE_DIR"]
    fn reads_generated_acceptance_archives_without_changing_them() {
        let directory = std::env::var("OFFLINE_FIXTURE_DIR").expect("fixture directory");
        for (profile, keyword, format, messages, skipped) in [
            ("Alex", "Apricot", "JSON", 501, 0),
            ("Bailey", "Blueberry", "HTML", 1, 0),
            ("Casey", "Cherry", "Mixed JSON and HTML", 1, 1),
        ] {
            let path = Path::new(&directory).join(format!("{profile}.zip"));
            let original = std::fs::read(&path).unwrap();
            let imported = read_archive(path.to_str().unwrap().to_owned(), |_, _, _| Ok(())).unwrap();
            assert_eq!(original, std::fs::read(&path).unwrap());
            let payload = serde_json::to_value(imported).unwrap();
            assert_eq!(payload["report"]["archiveName"], format!("{profile}.zip"));
            let social = &payload["social"];
            assert_eq!(social["formatHint"], format);
            assert_eq!(social["filesSkipped"], skipped);
            assert!(social["posts"][0]["text"].as_str().unwrap().contains(keyword));
            assert!(social["dataCategories"][0]["records"][0].to_string().contains(keyword));
            let thread = &social["conversations"][0];
            assert_eq!(thread["title"], "Book club");
            assert_eq!(thread["messages"].as_array().unwrap().len(), messages);
            assert!(thread["messages"][0]["text"].as_str().unwrap().contains(keyword));
        }
    }

    #[test]
    fn recognizes_categories() {
        assert_eq!(classify("your_facebook_activity/posts/your_posts_1.json"), "posts");
        assert_eq!(classify("messages/inbox/A/message_1.json"), "messages");
        assert_eq!(classify("photos/portrait.heic"), "photos");
        assert_eq!(classify("photos/movie.mov"), "videos");
        assert_eq!(classify("connections/friends/your_friends.json"), "friends");
        assert_eq!(classify("account/profile_information.json"), "profile");
    }

    #[test]
    fn rejects_unsafe_paths_before_reading_contents() {
        for bad in ["../secrets.json", "/etc/password", "C:\\Windows\\file", "foo/../../x", "foo\0bar"] {
            assert!(safe_entry_name(bad).is_none(), "accepted {bad:?}");
        }
        assert!(safe_entry_name("messages/inbox/x.json").is_some());
    }

    #[test]
    fn inspects_synthetic_archives_without_extracting_members() {
        let mut zip = fixture(&[
            ("your_facebook_activity/posts/your_posts_1.json", b"{}"),
            ("messages/inbox/person/message_1.json", b"[]"),
            ("photos/childhood.jpg", b"fake-image"),
        ]);
        let report = scan_zip(&mut zip, "test.zip".into(), |_| Ok(())).expect("inspect zip");
        let social = crate::social::scan(zip, |_| Ok(())).expect("read same ZIP after inspection");
        assert_eq!(social.json_files_read, 2);
        assert_eq!(report.total_files, 3);
        assert_eq!(report.total_uncompressed_bytes, 14);
        assert_eq!(report.displayed_files, 3);
        assert_eq!(report.format_hint, "Facebook-style export");
        assert_eq!(report.sections.iter().find(|s| s.id == "photos").unwrap().count, 1);
        assert!(report.entries.iter().any(|entry| entry.section == "messages"));
    }

    #[test]
    fn reports_unknown_file_types_in_other_files() {
        let report = scan_zip(&mut fixture(&[("misc/metadata.xml", b"abc")]), "unknown.zip".into(), |_| Ok(()))
            .expect("inspect zip");
        assert_eq!(report.format_hint, "ZIP archive");
        assert_eq!(report.entries[0].section, "other");
    }

    #[test]
    fn cancellation_targets_only_the_active_import() {
        let state = ImportState::default();
        let flag = state.begin("new".into()).unwrap();
        assert!(state.begin("other".into()).is_err());
        state.cancel("old");
        assert!(!flag.load(Ordering::Relaxed));
        state.cancel("new");
        assert!(flag.load(Ordering::Relaxed));
    }

    #[test]
    fn both_zip_passes_can_stop_between_members_without_returning_partial_results() {
        let mut zip = fixture(&[("posts/a.json", b"[]"), ("posts/b.json", b"[]")]);
        let stop = |i| if i == 1 { Err("cancel".to_string()) } else { Ok(()) };
        assert_eq!(scan_zip(&mut zip, "a.zip".into(), stop).unwrap_err(), "cancel");
        assert_eq!(crate::social::scan(zip, stop).unwrap_err(), "cancel");
    }
}
