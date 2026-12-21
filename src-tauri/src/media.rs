//! Bounded on-demand image reads directly from the selected Facebook ZIP.
//! No extraction, temp files, source HTML execution or network requests.
use crate::faces::{open_verified_zip, MediaSources};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::{
    collections::HashSet, fs::File, io::{Read, Seek},
    sync::{Arc, Mutex},
};
use zip::ZipArchive;

const MAX_ZIP_ENTRIES: usize = 250_000;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PAGE_ITEMS: usize = 100;
const MAX_PHOTO_QUERY_BYTES: usize = 256;
const MAX_INDEX_PATH_BYTES: usize = 32 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PhotoMember {
    path: String,
    section: &'static str,
    bytes: u64,
    kind: String,
    zip_index: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoPage {
    total: usize,
    offset: usize,
    entries: Vec<PhotoMember>,
}

/// Only list formats the bounded reader can display. Others remain in ZIP.
fn preview_extension(name: &str) -> Option<&'static str> {
    let extension = name.rsplit('.').next()?;
    if extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg") {
        Some("jpg")
    } else {
        ["png", "gif", "webp"].into_iter().find(|kind| extension.eq_ignore_ascii_case(kind))
    }
}

fn validate_photo_page(offset: usize, limit: usize, query: &str) -> Result<(), String> {
    if limit == 0 || limit > MAX_PAGE_ITEMS || offset > MAX_ZIP_ENTRIES {
        return Err("Invalid photograph page bounds.".into());
    }
    if query.len() > MAX_PHOTO_QUERY_BYTES || query.chars().any(char::is_control) {
        return Err("The photo search text is too long or invalid.".into());
    }
    Ok(())
}

fn scan_photo_members<R: Read + Seek>(
    zip: ZipArchive<R>, visit: impl FnMut(&str, u64, &'static str, usize) -> bool,
) -> Result<(), String> {
    scan_members(zip, |_| Ok(true), visit)
}

/// A native search can reject unrelated names from the central directory
/// before building a reader for each entry. All previewable names still go
/// through the same path, duplicate, index and size checks as the gallery.
pub(crate) fn scan_search_photos<R: Read + Seek>(
    zip: ZipArchive<R>, stopped: impl Fn() -> bool,
    visit: impl FnMut(&str, u64, &'static str, usize) -> bool,
) -> Result<(), String> {
    scan_members(zip, |name| {
        if stopped() { return Err("Photo scan cancelled".into()); }
        Ok(preview_extension(name).is_some())
    }, visit)
}

fn scan_members<R: Read + Seek>(
    mut zip: ZipArchive<R>, include: impl Fn(&str) -> Result<bool, String>,
    mut visit: impl FnMut(&str, u64, &'static str, usize) -> bool,
) -> Result<(), String> {
    if zip.len() > MAX_ZIP_ENTRIES {
        return Err("The ZIP exceeds the supported directory limit.".into());
    }
    let mut seen = HashSet::new();
    for index in 0..zip.len() {
        let name = zip.name_for_index(index).ok_or("The ZIP has unreadable media metadata.")?;
        if !include(name)? { continue; }
        // Directory metadata only: no images are decompressed by this command.
        let item = zip.by_index(index)
            .map_err(|_| "The ZIP contains unreadable media metadata.".to_string())?;
        if item.is_dir() { continue; }
        let Some(kind) = preview_extension(item.name()) else { continue; };
        if !safe_zip_member(item.name()) || item.enclosed_name().is_none() {
            return Err("The archive contains an unsafe photo reference.".into());
        }
        if !seen.insert(item.name().to_owned()) {
            return Err("The archive has ambiguous duplicate photo names.".into());
        }
        if item.size() <= MAX_IMAGE_BYTES && !visit(item.name(), item.size(), kind, index) {
            break;
        }
    }
    Ok(())
}

impl PhotoPage {
    fn new(offset: usize, limit: usize) -> Self {
        Self { total: 0, offset, entries: Vec::with_capacity(limit) }
    }

    fn add(&mut self, limit: usize, path: &str, bytes: u64, kind: &'static str, zip_index: usize) {
        if self.total >= self.offset && self.entries.len() < limit {
            self.entries.push(PhotoMember { path: path.to_owned(), section: "photos",
                bytes, kind: kind.to_owned(), zip_index });
        }
        self.total += 1;
    }
}

fn list_photo_members<R: Read + Seek>(
    zip: ZipArchive<R>, offset: usize, limit: usize, query: &str,
) -> Result<PhotoPage, String> {
    validate_photo_page(offset, limit, query)?;
    let needle = query.trim().to_lowercase();
    let mut page = PhotoPage::new(offset, limit);
    scan_photo_members(zip, |path, bytes, kind, index| {
        if needle.is_empty() || path.to_lowercase().contains(&needle) {
            page.add(limit, path, bytes, kind, index);
        }
        true
    })?;
    Ok(page)
}

struct IndexedPhoto {
    path: String,
    search_path: String,
    bytes: u64,
    kind: &'static str,
    index: usize,
}

struct PhotoDirectory(Vec<IndexedPhoto>);

impl PhotoDirectory {
    fn build<R: Read + Seek>(zip: ZipArchive<R>, path_budget: usize) -> Result<Option<Self>, String> {
        let mut photos = Vec::new();
        let mut path_bytes = 0;
        let mut fits = true;
        scan_photo_members(zip, |path, bytes, kind, index| {
            let search_path = path.to_lowercase();
            path_bytes += path.len() + search_path.len();
            fits = path_bytes <= path_budget;
            if fits {
                photos.push(IndexedPhoto { path: path.to_owned(), search_path, bytes, kind, index });
            }
            fits
        })?;
        Ok(fits.then_some(Self(photos)))
    }

    fn page(&self, offset: usize, limit: usize, query: &str) -> PhotoPage {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            let mut page = PhotoPage::new(offset, limit);
            page.total = self.0.len();
            page.entries.extend(self.0.iter().skip(offset).take(limit).map(|photo| PhotoMember {
                path: photo.path.clone(), section: "photos", bytes: photo.bytes,
                kind: photo.kind.to_owned(), zip_index: photo.index,
            }));
            return page;
        }
        let mut page = PhotoPage::new(offset, limit);
        for photo in &self.0 {
            if photo.search_path.contains(&needle) {
                page.add(limit, &photo.path, photo.bytes, photo.kind, photo.index);
            }
        }
        page
    }
}

struct CachedDirectory {
    // Very large sets of paths keep the original bounded-memory paging behavior.
    directory: Option<PhotoDirectory>,
}

struct GallerySession {
    id: String,
    token: String,
    cache: Mutex<Option<CachedDirectory>>,
}

impl GallerySession {
    fn page(&self, file: &mut File, offset: usize, limit: usize, query: &str) -> Result<PhotoPage, String> {
        validate_photo_page(offset, limit, query)?;
        let mut cache = self.cache.lock().map_err(|_| "The photo directory is unavailable.".to_string())?;
        if cache.is_none() {
            let directory = PhotoDirectory::build(open_verified_zip(file)?, MAX_INDEX_PATH_BYTES)?;
            *cache = Some(CachedDirectory { directory });
        }
        if let Some(directory) = cache.as_ref().and_then(|cached| cached.directory.as_ref()) {
            return Ok(directory.page(offset, limit, query));
        }
        list_photo_members(open_verified_zip(file)?, offset, limit, query)
    }
}

#[derive(Default)]
pub struct PhotoGalleryState(Mutex<Option<Arc<GallerySession>>>);

impl PhotoGalleryState {
    pub(crate) fn reset(&self) {
        if let Ok(mut current) = self.0.lock() {
            *current = None;
        }
    }
}

#[tauri::command]
pub fn begin_photo_gallery(
    state: tauri::State<'_, PhotoGalleryState>, session_id: String,
    token: String, sources: tauri::State<'_, MediaSources>,
) -> Result<(), String> {
    sources.source(&token)?;
    let mut current = state.0.lock().map_err(|_| "The photo gallery is unavailable.".to_string())?;
    *current = Some(Arc::new(GallerySession { id: session_id, token, cache: Mutex::new(None) }));
    Ok(())
}

#[tauri::command]
pub fn end_photo_gallery(state: tauri::State<'_, PhotoGalleryState>, session_id: String) {
    if let Ok(mut current) = state.0.lock() {
        if current.as_ref().is_some_and(|session| session.id == session_id) {
            *current = None;
        }
    }
}

#[tauri::command]
pub async fn page_photo_gallery(
    sources: tauri::State<'_, MediaSources>,
    state: tauri::State<'_, PhotoGalleryState>, session_id: String, offset: usize, limit: usize, query: String,
) -> Result<PhotoPage, String> {
    let session = state.0.lock()
        .map_err(|_| "The photo gallery is unavailable.".to_string())?
        .as_ref().filter(|session| session.id == session_id).cloned()
        .ok_or_else(|| "This photo gallery is no longer open.".to_string())?;
    let source = sources.source(&session.token)?;
    source.read(move |file| session.page(file, offset, limit, &query)).await
}

#[tauri::command]
pub async fn list_archive_photos(
    sources: tauri::State<'_, MediaSources>, token: String, offset: usize, limit: usize, query: String,
) -> Result<PhotoPage, String> {
    sources.source(&token)?.read(move |file| {
        list_photo_members(open_verified_zip(file)?, offset, limit, &query)
    }).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveImage {
    mime: &'static str,
    pub(crate) data: String,
}

fn supported_mime(path: &str, bytes: &[u8]) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => Some("image/jpeg"),
        "png" if bytes.starts_with(&[0x89, b'P', b'N', b'G', 13, 10, 26, 10]) => Some("image/png"),
        "gif" if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => Some("image/gif"),
        "webp" if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" => Some("image/webp"),
        _ => None,
    }
}

fn safe_zip_member(name: &str) -> bool {
    !name.is_empty() && name.len() <= 4096 && !name.chars().any(char::is_control)
        && !name.contains('\\') && !name.starts_with('/')
        && !name.split('/').any(|s| s.is_empty() || s == "." || s == ".." || s.contains(':'))
}

// Keep the original compressed bytes through validation. Only the desktop
// bridge needs Base64. Native inference takes ownership of the same buffer.
pub(crate) struct ImageBytes {
    mime: &'static str,
    pub(crate) bytes: Vec<u8>,
}

impl ImageBytes {
    fn into_response(self) -> ArchiveImage {
        ArchiveImage { mime: self.mime, data: STANDARD.encode(self.bytes) }
    }
}

fn read_image<R: Read + Seek>(zip: ZipArchive<R>, path: &str, index: Option<usize>) -> Result<ArchiveImage, String> {
    read_image_bytes(zip, path, index, None).map(ImageBytes::into_response)
}

fn read_image_bytes<R: Read + Seek>(
    mut zip: ZipArchive<R>, path: &str, preferred_index: Option<usize>, stopped: Option<&dyn Fn() -> bool>,
) -> Result<ImageBytes, String> {
    if zip.len() > MAX_ZIP_ENTRIES { return Err("The ZIP exceeds the supported directory limit.".into()); }
    if !safe_zip_member(path) { return Err("Invalid image reference in archive.".into()); }
    let index = if let Some(index) = preferred_index {
        // A native photo-listing result can pass an exact ZIP directory index.
        // Verify the filename before reading; arbitrary indices cannot access
        // another file or bypass the preview MIME and size restrictions.
        if index >= zip.len() {
            return Err("The photo index is no longer valid for this ZIP.".into());
        }
        let item = zip.by_index(index)
            .map_err(|_| "The image entry cannot be inspected.".to_string())?;
        if item.name() != path {
            return Err("This image index does not match the chosen photo.".into());
        }
        if item.is_dir() || item.enclosed_name().is_none() {
            return Err("Unsafe image reference in archive.".into());
        }
        index
    } else {
        // Inline post/message references do not carry a ZIP directory index.
        // Preserve the conservative full-directory ambiguity check for them.
        let mut found = None;
        for candidate in 0..zip.len() {
            let member = zip.by_index(candidate)
                .map_err(|_| "Could not inspect archive media.".to_string())?;
            if member.name() == path {
                if found.is_some() {
                    return Err("Duplicate image filenames are ambiguous.".into());
                }
                if member.is_dir() || member.enclosed_name().is_none() {
                    return Err("Unsafe image reference in archive.".into());
                }
                if member.size() > MAX_IMAGE_BYTES {
                    return Err("This image is above the 4 MiB preview safety limit.".into());
                }
                found = Some(candidate);
            }
        }
        found.ok_or("The original ZIP does not contain this image.")?
    };
    let mut entry = zip.by_index(index).map_err(|_| "The image could not be opened.".to_string())?;
    if entry.size() > MAX_IMAGE_BYTES {
        return Err("This image is above the 4 MiB preview safety limit.".into());
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    let mut limited = entry.by_ref().take(MAX_IMAGE_BYTES + 1);
    match stopped {
        Some(stop) => crate::desktop_photos::reader::read_member(limited, stop, &mut bytes),
        None => limited.read_to_end(&mut bytes),
    }.map_err(|_| "The archived image could not be read.".to_string())?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("This image exceeds the 4 MiB preview safety limit.".into());
    }
    let mime = supported_mime(path, &bytes).ok_or(
        "This file is not a supported JPEG, PNG, GIF or WebP image."
    )?;
    Ok(ImageBytes { mime, bytes })
}

#[tauri::command]
pub async fn read_archive_image(
    sources: tauri::State<'_, MediaSources>, token: String, member: String, index: Option<usize>
) -> Result<ArchiveImage, String> {
    sources.source(&token)?.read(move |file| read_image(open_verified_zip(file)?, &member, index)).await
}

/// A separate, strictly bounded decode gate for local embedding inference.
/// Reject animated, oversized or malformed images before calling MediaPipe.
/// Original source ZIP is read-only and never extracted.
pub(crate) fn read_ai_image<R: Read + Seek>(
    zip: ZipArchive<R>, path: &str, index: Option<usize>,
) -> Result<ArchiveImage, String> {
    read_ai_image_bytes(zip, path, index).map(ImageBytes::into_response)
}

pub(crate) fn read_ai_image_bytes<R: Read + Seek>(
    zip: ZipArchive<R>, path: &str, index: Option<usize>,
) -> Result<ImageBytes, String> {
    read_ai_image_bytes_checked(zip, path, index, None)
}

pub(crate) fn read_ai_image_bytes_checked<R: Read + Seek>(
    zip: ZipArchive<R>, path: &str, index: Option<usize>, stopped: Option<&dyn Fn() -> bool>,
) -> Result<ImageBytes, String> {
    let image = read_image_bytes(zip, path, index, stopped)?;
    if !matches!(image.mime, "image/jpeg" | "image/png") {
        return Err("AI similarity supports JPEG and PNG images only.".into());
    }
    let dimensions = imagesize::blob_size(&image.bytes)
        .map_err(|_| "This image header is damaged or unsupported.")?;
    if dimensions.width == 0 || dimensions.height == 0
        || dimensions.width.saturating_mul(dimensions.height) > 25_000_000
    {
        return Err("This image is above the AI 25-megapixel safety limit.".into());
    }
    Ok(image)
}

#[tauri::command]
pub async fn read_archive_ai_image(
    sources: tauri::State<'_, MediaSources>, token: String, member: String, index: Option<usize>
) -> Result<ArchiveImage, String> {
    sources.source(&token)?.read(move |file| read_ai_image(open_verified_zip(file)?, &member, index)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    fn fixture(files: &[(&str, &[u8])]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for &(name, contents) in files {
            writer.start_file(name, SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)).unwrap();
            writer.write_all(contents).unwrap();
        }
        let bytes = writer.finish().unwrap().into_inner();
        ZipArchive::new(Cursor::new(bytes)).unwrap()
    }

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 13, 10, 26, 10, 0, 0, 0, 0];

    fn synthetic_png() -> Vec<u8> {
        STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==").unwrap()
    }

    #[test]
    #[ignore = "local timing of archive reads and AI input validation only"]
    fn large_ai_image_read_profile() {
        // Padding exercises the 4 MiB input limit without creating a large bitmap.
        let mut png = synthetic_png();
        png.resize(MAX_IMAGE_BYTES as usize, 0);
        let path = "photos/padded.png";
        let zip = fixture(&[(path, &png)]);
        for previous in [true, false] {
            let mut elapsed = std::time::Duration::ZERO;
            for _ in 0..10 {
                let archive = zip.clone();
                let start = std::time::Instant::now();
                let bytes = if previous {
                    let image = read_image(archive, path, Some(0)).unwrap();
                    let decoded = STANDARD.decode(&image.data).unwrap();
                    imagesize::blob_size(&decoded).unwrap();
                    drop(decoded);
                    STANDARD.decode(image.data).unwrap()
                } else {
                    read_ai_image_bytes(archive, path, Some(0)).unwrap().bytes
                };
                elapsed += start.elapsed();
                assert_eq!(bytes, png);
            }
            println!("previous={previous} mean={:?}", elapsed / 10);
        }
    }

    #[test]
    fn native_scan_preserves_gallery_indices_and_checks_every_candidate() {
        let files = fixture(&[
            ("notes/entry.txt", b"text"), ("photos/a.JPEG", PNG),
            ("more.json", b"{}"), ("photos/b.PnG", PNG), ("photos/c.gif", PNG),
        ]);
        let mut found = Vec::new();
        scan_search_photos(files.clone(), || false, |path, size, kind, index| {
            found.push((path.to_owned(), size, kind, index));
            true
        }).unwrap();
        let mut gallery = Vec::new();
        scan_photo_members(files.clone(), |path, size, kind, index| {
            gallery.push((path.to_owned(), size, kind, index));
            true
        }).unwrap();
        assert_eq!(found, gallery);
        assert_eq!(found.iter().map(|entry| entry.3).collect::<Vec<_>>(), [1, 3, 4]);
        assert!(scan_search_photos(files, || true, |_, _, _, _| panic!()).is_err());
        let unsafe_name = fixture(&[("notes.txt", b"ok"), ("../hidden.jpg", PNG)]);
        assert!(scan_search_photos(unsafe_name, || false, |_, _, _, _| panic!()).is_err());
    }

    #[test]
    fn native_ai_and_desktop_keep_identical_compressed_image_bytes() {
        let png = synthetic_png();
        let path = "photos/synthetic.png";
        let open = || fixture(&[(path, &png)]);
        let native = read_ai_image_bytes(open(), path, Some(0)).unwrap();
        assert_eq!(native.bytes, png);
        for image in [read_image(open(), path, None).unwrap(), read_ai_image(open(), path, Some(0)).unwrap()] {
            assert_eq!(image.mime, native.mime);
            assert_eq!(image.data, STANDARD.encode(&png));
        }
    }

    #[test]
    fn ai_image_gate_rejects_animated_wrong_index_and_oversized_pixels() {
        // Completely synthetic 2x2 PNG with no family content.
        let png = synthetic_png();
        let gif = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff";
        let small = fixture(&[("photos/synthetic.png", &png), ("photos/animated.gif", gif)]);
        assert_eq!(read_ai_image(small, "photos/synthetic.png", Some(0)).unwrap().mime, "image/png");

        let only_gif = fixture(&[("photos/animated.gif", gif)]);
        assert!(read_ai_image(only_gif, "photos/animated.gif", Some(0)).unwrap_err().contains("JPEG and PNG"));

        let different = fixture(&[("photos/synthetic.png", &png)]);
        assert!(read_ai_image(different, "photos/wrong.png", Some(0)).is_err());

        // Valid PNG signature and dimensions header, but exceeds 25 MP.
        let mut enormous = png.clone();
        enormous[16..20].copy_from_slice(&100_000_u32.to_be_bytes());
        enormous[20..24].copy_from_slice(&100_000_u32.to_be_bytes());
        let oversize_zip = fixture(&[("photos/too-large.png", &enormous)]);
        assert!(read_ai_image(oversize_zip, "photos/too-large.png", Some(0))
            .unwrap_err().contains("25-megapixel"));
    }

    #[test]
    fn generated_large_zip_lists_real_photo_bytes_after_five_thousand_members() {
        // The Windows [rust] acceptance workflow generates this entirely
        // fictional ZIP. Ordinary local cargo test remains self-contained
        // when OFFLINE_ACCEPTANCE_FIXTURES is not configured.
        let Some(root) = std::env::var_os("OFFLINE_ACCEPTANCE_FIXTURES") else { return; };
        let path = std::path::PathBuf::from(root).join("large-5125-photos.zip");
        let open = || {
            let file = std::fs::File::open(&path).unwrap_or_else(|error| {
                panic!("Required fictional fixture {} could not open: {error}", path.display())
            });
            ZipArchive::new(file).expect("generated ZIP should be valid")
        };

        let gallery = GallerySession {
            id: "synthetic-gallery".into(),
            token: "synthetic-source".into(),
            cache: Mutex::new(None),
        };
        // The first ZIP member is index.html; member 5,101 is photo #5,100.
        // Exercise the session index against a generated ZIP on disk.
        let mut file = File::open(&path).unwrap();
        let page = gallery.page(&mut file, 5_100, 24, "synthetic")
            .expect("list images past the old 5,000-path inventory cutoff");
        assert_eq!(page.total, 5_125);
        assert_eq!(page.offset, 5_100);
        assert_eq!(page.entries.len(), 24);
        assert_eq!(page.entries[0].path, "photos/synthetic_005100.png");
        assert_eq!(page.entries[0].zip_index, 5_101);
        assert_eq!(page.entries[23].path, "photos/synthetic_005123.png");

        let image = read_image(open(), &page.entries[0].path, Some(page.entries[0].zip_index))
            .expect("decode local fictional PNG bytes using the indexed ZIP reader");
        assert_eq!(image.mime, "image/png");
        let bytes = STANDARD.decode(image.data).expect("valid base64 image");
        assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G', 13, 10, 26, 10]));
        assert!(bytes.windows(4).any(|part| part == b"IDAT".as_slice()));

        assert!(gallery.cache.lock().unwrap().as_ref().unwrap().directory.is_some());
        let last_page = gallery.page(&mut file, 5_124, 24, "").unwrap();
        assert_eq!(last_page.total, 5_125);
        assert_eq!(last_page.entries.len(), 1);
        assert_eq!(last_page.entries[0].path, "photos/synthetic_005124.png");

        // An index from this page cannot silently select a different image.
        assert!(read_image(open(), "photos/synthetic_005101.png",
            Some(page.entries[0].zip_index)).is_err());
    }

    #[test]
    fn lists_paginated_photos_across_an_inventory_larger_than_five_thousand() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for index in 0..5_125 {
            let name = format!("photos/synthetic_{index:05}.png");
            writer.start_file(name, SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)).unwrap();
            writer.write_all(PNG).unwrap();
        }
        writer.start_file("photos/not_an_image.svg", SimpleFileOptions::default()).unwrap();
        writer.write_all(b"<svg/>").unwrap();
        let bytes = writer.finish().unwrap().into_inner();

        let page = list_photo_members(
            ZipArchive::new(Cursor::new(bytes.clone())).unwrap(),
            5_100, 24, "synthetic"
        ).unwrap();
        assert_eq!(page.total, 5_125);
        assert_eq!(page.entries.len(), 24);
        assert_eq!(page.entries[0].path, "photos/synthetic_05100.png");
        assert_eq!(page.entries[23].path, "photos/synthetic_05123.png");
        assert_eq!(page.entries[0].zip_index, 5_100);
        let last = list_photo_members(
            ZipArchive::new(Cursor::new(bytes.clone())).unwrap(),
            5_124, 24, ""
        ).unwrap();
        assert_eq!(last.entries.len(), 1);
        assert_eq!(last.entries[0].path, "photos/synthetic_05124.png");

        // Exact-directory-index reads avoid another full scan per thumbnail.
        let image = read_image(
            ZipArchive::new(Cursor::new(bytes.clone())).unwrap(),
            &page.entries[0].path, Some(page.entries[0].zip_index)
        ).unwrap();
        assert_eq!(image.mime, "image/png");
        assert!(read_image(
            ZipArchive::new(Cursor::new(bytes)).unwrap(),
            "photos/synthetic_05101.png", Some(page.entries[0].zip_index)
        ).is_err());
    }

    #[test]
    fn reuses_an_index_for_search_and_pagination() {
        let files = [("index.html", PNG), ("photos/Fleur.PNG", PNG), ("photos/Blue.png", PNG),
            ("photos/fleur_2.gif", PNG)];
        let directory = PhotoDirectory::build(fixture(&files), MAX_INDEX_PATH_BYTES)
            .expect("valid directory").expect("small directory fits");
        let filtered = directory.page(1, 1, " FLEUR ");
        assert_eq!(filtered.total, 2);
        assert_eq!(filtered.entries[0].path, "photos/fleur_2.gif");
        assert_eq!(filtered.entries[0].zip_index, 3);
        let unfiltered = directory.page(1, 1, "");
        assert_eq!(unfiltered.total, 3);
        assert_eq!(unfiltered.entries[0].path, "photos/Blue.png");
        let streamed = list_photo_members(fixture(&files), 1, 1, " FLEUR ").unwrap();
        assert_eq!(streamed.entries[0].zip_index, filtered.entries[0].zip_index);
        assert!(PhotoDirectory::build(fixture(&files), 1).unwrap().is_none());
    }

    #[test]
    fn rejects_invalid_photo_list_requests() {
        assert!(list_photo_members(fixture(&[("photos/a.png", PNG)]), 0, 0, "").is_err());
        assert!(list_photo_members(fixture(&[("photos/a.png", PNG)]), 0, 101, "").is_err());
        assert!(list_photo_members(fixture(&[("photos/a.png", PNG)]), 0, 24, &"a".repeat(257)).is_err());
        assert!(list_photo_members(fixture(&[("photos/a.png", PNG)]), 0, 24, "foo\nbar").is_err());
        assert!(read_image(fixture(&[("photos/a.png", PNG)]), "photos/a.png", Some(999)).is_err());
    }

    #[test]
    fn reads_supported_image_without_extraction() {
        let image = read_image(fixture(&[("photos/a.png", PNG)]), "photos/a.png", None).unwrap();
        assert_eq!(image.mime, "image/png");
        assert_eq!(STANDARD.decode(image.data).unwrap(), PNG);
    }

    #[test]
    fn rejects_unsafe_references_and_non_image_bytes() {
        for unsafe_path in ["../photos/a.png", "photos/../../x.png", "/photos/a.png",
            "C:/photos/a.png", "photos\\a.png", "photos/./a.png", "https://host/a.png"] {
            assert!(read_image(fixture(&[("photos/a.png", PNG)]), unsafe_path, None).is_err());
        }
        assert!(read_image(fixture(&[("photos/a.png", b"<script>")]), "photos/a.png", None).is_err());
        assert!(read_image(fixture(&[("photos/a.svg", b"<svg/>")]), "photos/a.svg", None).is_err());
    }

    #[test]
    fn rejects_missing_oversized_and_mislabeled_members() {
        assert!(read_image(fixture(&[("photos/a.png", PNG)]), "photos/missing.png", None).is_err());
        assert!(read_image(fixture(&[("photos/fake.jpg", PNG)]), "photos/fake.jpg", None).is_err());
        let huge = vec![0u8; MAX_IMAGE_BYTES as usize + 1];
        assert!(read_image(fixture(&[("photos/huge.png", &huge)]), "photos/huge.png", None).is_err());
    }
}
