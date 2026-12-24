//! Bounded on-demand image reads directly from the selected Facebook ZIP.
//! No extraction, temp files, source HTML execution or network requests.
#[path = "live_photo.rs"]
pub(crate) mod live_photo;
#[path = "heic.rs"]
mod heic;
#[path = "media_library.rs"]
pub(crate) mod library;
#[path = "photo_range.rs"]
mod photo_range;
#[path = "photo_search.rs"]
mod photo_search;
#[path = "photo_names.rs"]
mod photo_names;
use photo_range::{PageRanges, PhotoRange};
use crate::faces::{open_verified_zip, MediaSources};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::{
    io::{Read, Seek},
    sync::{Arc, Mutex},
};
use zip::ZipArchive;

const MAX_ZIP_ENTRIES: usize = 250_000;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;
fn image_limit(path: &str) -> u64 {
    if heic::is_heic(path) { heic::MAX_SOURCE } else { MAX_IMAGE_BYTES }
}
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
pub(crate) fn preview_extension(name: &str) -> Option<&'static str> {
    let suffix = name.rsplit('.').next()?;
    if suffix.len() > 4 { return None; }
    let mut bytes = [0u8; 4];
    bytes[..suffix.len()].copy_from_slice(suffix.as_bytes());
    bytes.make_ascii_lowercase();
    match std::str::from_utf8(&bytes[..suffix.len()]).ok()? {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "gif" => Some("gif"),
        "heic" => Some("heic"),
        "heif" => Some("heif"),
        "webp" => Some("webp"),
        _ => None,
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
    zip: &mut ZipArchive<R>, ranges: bool, mut check: impl FnMut() -> Result<(), String>, mut visit: impl FnMut(&str, u64, usize, Option<PhotoRange>, u64),
) -> Result<(), String> {
    scan_members(zip, ranges, |index, _| {
        if index % 512 == 0 { check()?; }
        Ok(true)
    }, |name, size, index, location, header| {
        visit(name, size, index, location, header);
        true
    })
}

/// A native search can reject unrelated names from the central directory
/// before building a reader for each entry. All previewable names still go
/// through the same path, duplicate, index and size checks as the gallery.
pub(crate) fn scan_search_photos<R: Read + Seek>(
    mut zip: ZipArchive<R>, stopped: impl Fn() -> bool,
    mut visit: impl FnMut(&str, u64, &'static str, usize) -> bool,
) -> Result<(), String> {
    scan_members(&mut zip, false, |_, name| {
        if stopped() { return Err("Photo scan cancelled".into()); }
        Ok(preview_extension(name).is_some())
    }, |name, size, index, _, _| {
        visit(name, size, preview_extension(name).expect("validated photo"), index)
    })
}

// `include` runs before an entry is opened. `visit` returns false to stop.
fn scan_members<R: Read + Seek>(
    zip: &mut ZipArchive<R>, ranges: bool, mut include: impl FnMut(usize, &str) -> Result<bool, String>,
    mut visit: impl FnMut(&str, u64, usize, Option<PhotoRange>, u64) -> bool,
) -> Result<(), String> {
    if zip.len() > MAX_ZIP_ENTRIES {
        return Err("The ZIP exceeds the supported directory limit.".into());
    }
    let stems = if ranges { photo_range::MovieStems::collect(zip) } else { None };
    let end = zip.central_directory_start();
    let mut folders = photo_search::Folders::default();
    for index in 0..zip.len() {
        let name = zip.name_for_index(index).ok_or("The ZIP has unreadable media metadata.")?;
        if !include(index, name)? { continue; }
        // Directory metadata only: no images are decompressed by this command.
        let item = crate::archive::checked_metadata(zip, index)
            .map_err(|_| "The ZIP contains unreadable media metadata.".to_string())?;
        if item.is_dir() { continue; }
        if preview_extension(item.name()).is_none() { continue; }
        // The strict member grammar rejects every prefix, root and parent
        // component without allocating a platform PathBuf for each photo.
        if !folders.validate(item.name()) {
            return Err("The archive contains an unsafe photo reference.".into());
        }
        let size = item.size();
        let header = item.central_header_start();
        let location = if ranges { PhotoRange::from_entry(&item, end, stems.is_some()) } else { None };
        drop(item);
        // Require every accepted path to round-trip to this same ZIP slot.
        // This avoids keeping another copy of every name during the scan.
        let name = zip.name_for_index(index).ok_or("The photo name is unavailable.")?;
        if zip.index_for_name(name) != Some(index) {
            return Err("The archive has ambiguous duplicate photo names.".into());
        }
        if size <= image_limit(name)
            && !visit(name, size, index, photo_range::eligible(zip, name, location, stems.as_ref()), header) {
            break;
        }
    }
    Ok(())
}

impl PhotoPage {
    fn new(offset: usize, limit: usize) -> Self {
        Self { total: 0, offset, entries: Vec::with_capacity(limit) }
    }

    fn add(&mut self, limit: usize, path: &str, bytes: u64, zip_index: usize) {
        if self.total >= self.offset && self.entries.len() < limit {
            self.entries.push(PhotoMember { path: path.to_owned(), section: "photos",
                bytes, kind: preview_extension(path).expect("validated photo").to_owned(), zip_index });
        }
        self.total += 1;
    }
}

fn photo_folder_matches(path: &str, folder: Option<&str>) -> bool {
    folder.is_none_or(|name| path.rsplit_once('/').map_or("", |(parent, _)| parent) == name)
}

fn list_photo_members<R: Read + Seek>(
    mut zip: ZipArchive<R>, offset: usize, limit: usize, query: &str,
) -> Result<PhotoPage, String> {
    list_photo_folder(&mut zip, offset, limit, query, None)
}

fn list_photo_folder<R: Read + Seek>(
    zip: &mut ZipArchive<R>, offset: usize, limit: usize, query: &str, folder: Option<&str>,
) -> Result<PhotoPage, String> {
    validate_photo_page(offset, limit, query)?;
    let needle = query.trim().to_lowercase();
    let mut page = PhotoPage::new(offset, limit);
    let mut search = photo_search::Search::default();
    scan_photo_members(zip, false, || Ok(()), |path, bytes, index, _, _| {
        if search.matches(path, folder, &needle) {
            page.add(limit, path, bytes, index);
        }
    })?;
    Ok(page)
}

// One gallery-local result list, in original ZIP order. At most 250,000
// u32 positions. Narrowing the same folder can only remove matches.
struct PhotoMatches {
    needle: String,
    folder: Option<String>,
    positions: Vec<u32>,
}

impl PhotoMatches {
    fn new(needle: String, folder: Option<&str>) -> Self {
        Self { needle, folder: folder.map(str::to_owned), positions: Vec::new() }
    }

}

// Read only the requested rows when the normalized filter has not changed.
fn indexed_page(
    count: usize, cached: &mut Option<PhotoMatches>, offset: usize, limit: usize,
    query: &str, folder: Option<&str>,
    mut row: impl FnMut(usize, &mut String) -> Result<(u64, usize), String>,
) -> Result<PhotoPage, String> {
    let needle = query.trim().to_lowercase();
    let filtered = !needle.is_empty() || folder.is_some();
    let mut path = String::new();
    let selected = if filtered {
        let current = cached.as_ref().filter(|last| last.folder.as_deref() == folder);
        if !current.is_some_and(|last| last.needle == needle) {
            let mut next = PhotoMatches::new(needle, folder);
            let mut positions = match cached.take() {
                Some(last) if last.folder.as_deref() == folder && next.needle.contains(&last.needle) => last.positions,
                _ => (0..count as u32).collect(),
            };
            let mut search = photo_search::Search::default();
            let mut kept = 0;
            for i in 0..positions.len() {
                path.clear();
                let position = positions[i];
                row(position as usize, &mut path)?;
                if search.matches(&path, folder, &next.needle) {
                    positions[kept] = position;
                    kept += 1;
                }
            }
            positions.truncate(kept);
            next.positions = positions;
            *cached = Some(next);
        }
        cached.as_ref().map(|last| &last.positions)
    } else { None };
    let total = selected.map_or(count, Vec::len);
    let mut page = PhotoPage::new(offset, limit);
    page.total = offset;
    for i in offset..total.min(offset.saturating_add(limit)) {
        let at = selected.map_or(i, |positions| positions[i] as usize);
        path.clear();
        let (bytes, index) = row(at, &mut path)?;
        page.add(limit, &path, bytes, index);
    }
    page.total = total;
    Ok(page)
}

// Reuse recently seen folder prefixes. The lookup table contains offsets,
// never a second copy of the strings. Both paths and rows stay bounded.
struct IndexedPhoto {
    folder: std::ops::Range<u32>,
    name: std::ops::Range<u32>,
    index: u32,
    bytes: u32,
    location: Option<PhotoRange>,
}

struct PhotoDirectory {
    paths: String,
    photos: Vec<IndexedPhoto>,
    matches: Option<PhotoMatches>,
}

impl PhotoDirectory {
    #[cfg(test)]
    fn build<R: Read + Seek>(zip: &mut ZipArchive<R>, path_budget: usize) -> Result<Option<Self>, String> {
        Self::build_page(zip, path_budget, 0, 1, "", None).map(|(index, _)| index)
    }

    #[cfg(test)]
    fn build_page<R: Read + Seek>(
        zip: &mut ZipArchive<R>, path_budget: usize, offset: usize, limit: usize,
        query: &str, folder: Option<&str>,
    ) -> Result<(Option<Self>, PhotoPage), String> {
        let (mut directory, page, _) = Self::collect(zip, offset, limit, query, folder)?;
        Ok((directory.pack(zip, path_budget)?.then_some(directory), page))
    }

    fn collect<R: Read + Seek>(
        zip: &mut ZipArchive<R>, offset: usize, limit: usize, query: &str, folder: Option<&str>,
    ) -> Result<(Self, PhotoPage, Vec<u64>), String> {
        Self::collect_checked(zip, offset, limit, query, folder, || Ok(()))
    }

    // Validate the entire ZIP and collect matches before planning any path storage.
    fn collect_checked<R: Read + Seek>(
        zip: &mut ZipArchive<R>, offset: usize, limit: usize, query: &str, folder: Option<&str>,
        check: impl FnMut() -> Result<(), String>,
    ) -> Result<(Self, PhotoPage, Vec<u64>), String> {
        let mut headers = Vec::with_capacity(zip.len().min(MAX_ZIP_ENTRIES));
        let needle = query.trim().to_lowercase();
        let mut page = PhotoPage::new(offset, limit);
        let mut matches = (!needle.is_empty() || folder.is_some())
            .then(|| PhotoMatches::new(needle.clone(), folder));
        let mut photos = Vec::with_capacity(zip.len().min(MAX_ZIP_ENTRIES));
        let mut search = photo_search::Search::default();
        scan_photo_members(zip, true, check, |path, bytes, index, location, header| {
            headers.push(header);
            if search.matches(path, folder, &needle) {
                page.add(limit, path, bytes, index);
                if let Some(last) = &mut matches { last.positions.push(photos.len() as u32); }
            }
            photos.push(IndexedPhoto {
                folder: 0..0, name: 0..0, bytes: bytes as u32, index: index as u32, location,
            });
        })?;
        Ok((Self { paths: String::new(), photos, matches }, page, headers))
    }

    fn pack<R: Read + Seek>(&mut self, zip: &ZipArchive<R>, path_budget: usize) -> Result<bool, String> {
        // Plan the layout against the ZIP's existing names before allocating.
        // For unrelated folders we can stop as soon as the budget is exceeded
        // without first copying and then discarding 32 MiB of path strings.
        let Some(paths) = Self::pack_paths(zip, &mut self.photos, path_budget.min(MAX_INDEX_PATH_BYTES))? else {
            return Ok(false);
        };
        self.paths = paths;
        Ok(true)
    }

    fn pack_paths<R: Read + Seek>(
        zip: &ZipArchive<R>, photos: &mut [IndexedPhoto], budget: usize,
    ) -> Result<Option<String>, String> {
        let mut recent = std::collections::VecDeque::<(&str, usize)>::with_capacity(16);
        let mut used = 0;
        for photo in photos.iter_mut() {
            let path = zip.name_for_index(photo.index as usize).ok_or("The photo name is unavailable.")?;
            let parent = &path[..path.rfind('/').map_or(0, |i| i + 1)];
            // An exact parent takes precedence over its ancestor. Every
            // boundary is a slash, including in a multibyte UTF-8 path.
            let ancestor = &parent[..parent.trim_end_matches('/').rfind('/').map_or(0, |i| i + 1)];
            let mut known = None;
            for &(previous, start) in &recent {
                if previous == parent {
                    known = Some((start, parent.len()));
                    break;
                }
                if known.is_none() && !ancestor.is_empty() && previous.starts_with(ancestor) {
                    known = Some((start, ancestor.len()));
                }
            }
            let (start, prefix) = known.unwrap_or_else(|| {
                if recent.len() == 16 { recent.pop_front(); }
                recent.push_back((parent, used));
                used += parent.len();
                (used - parent.len(), parent.len())
            });
            photo.folder = start as u32..(start + prefix) as u32;
            let tail = used;
            used += path.len() - prefix;
            if used > budget { return Ok(None); }
            photo.name = tail as u32..used as u32;
        }

        let mut paths = String::with_capacity(used);
        for photo in photos {
            let path = zip.name_for_index(photo.index as usize).ok_or("The photo name is unavailable.")?;
            // A newly introduced prefix starts at the end of the last row.
            if paths.len() == photo.folder.start as usize {
                paths.push_str(path);
            } else {
                paths.push_str(&path[photo.folder.len()..]);
            }
            debug_assert_eq!(paths.len(), photo.name.end as usize);
        }
        Ok(Some(paths))
    }

    fn parts<'a>(paths: &'a str, photo: &IndexedPhoto) -> (&'a str, &'a str) {
        let part = |r: &std::ops::Range<u32>| &paths[r.start as usize..r.end as usize];
        (part(&photo.folder), part(&photo.name))
    }

    fn location(&self, index: usize, path: &str) -> Option<PhotoRange> {
        let at = self.photos.binary_search_by_key(&index, |photo| photo.index as usize).ok()?;
        let photo = &self.photos[at];
        let (folder, name) = Self::parts(&self.paths, photo);
        if path.strip_prefix(folder) != Some(name) { return None; }
        photo.location
    }

    fn page(&mut self, offset: usize, limit: usize, query: &str, folder: Option<&str>) -> Result<PhotoPage, String> {
        let Self { paths, photos, matches } = self;
        indexed_page(photos.len(), matches, offset, limit, query, folder, |i, path| {
            let photo = &photos[i];
            let (prefix, rest) = Self::parts(paths, photo);
            path.push_str(prefix);
            path.push_str(rest);
            Ok((u64::from(photo.bytes), photo.index as usize))
        })
    }
}

// Reuse validated names in the live ZIP instead of copying original and
// lowercase paths. Both the directory and image caps fit comfortably in u32.
struct PhotoRef {
    index: u32,
    bytes: u32,
}

struct SharedPhotos {
    photos: Vec<PhotoRef>,
    matches: Option<PhotoMatches>,
}

impl SharedPhotos {
    fn build<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Self, String> {
        let mut photos = Vec::new();
        scan_photo_members(zip, false, || Ok(()), |_, bytes, index, _, _| {
            photos.push(PhotoRef { index: index as u32, bytes: bytes as u32 });
        })?;
        Ok(Self { photos, matches: None })
    }

    fn page<R: Read + Seek>(
        &mut self, zip: &ZipArchive<R>, offset: usize, limit: usize, query: &str, folder: Option<&str>,
    ) -> Result<PhotoPage, String> {
        let Self { photos, matches } = self;
        indexed_page(photos.len(), matches, offset, limit, query, folder, |i, path| {
            let photo = &photos[i];
            let index = photo.index as usize;
            path.push_str(zip.name_for_index(index).ok_or("The photo directory is unavailable.")?);
            Ok((u64::from(photo.bytes), index))
        })
    }
}

enum CachedDirectory {
    Shared(SharedPhotos),
    // Independent path storage for sources without reusable offsets.
    Packed(PhotoDirectory),
    Names(photo_names::Names),
    Scan(PageRanges),
}

// Bound to MediaFile, never to a path or fingerprint. Only a Windows
// read-locked source can reuse positions after its gallery closes.
pub(crate) struct ReopenIndex {
    index: Arc<photo_names::Index>,
    movies: Arc<library::stream::Movies>,
}

// Fresh imports already parsed the directory and checked all local headers.
// Keep only the same bounded offsets a gallery would retain. An unavailable
// optimization leaves the normal validated on-demand path in charge.
pub(crate) fn index_imported_photos<R: Read + Seek>(
    zip: &mut ZipArchive<R>, file: &mut (impl Read + Seek), mut check: impl FnMut() -> Result<(), String>,
) -> Result<Option<ReopenIndex>, String> {
    let (directory, _, headers) = PhotoDirectory::collect_checked(zip, 0, 0, "", None, &mut check)?;
    check()?;
    if directory.photos.is_empty() { return Ok(None); }
    let movies = Arc::new(library::stream::Movies::capture(zip));
    check()?;
    let names = photo_names::Names::build(zip, file, &directory.photos, headers, None)?;
    check()?;
    Ok(names.and_then(|names| names.reusable()).map(|index| ReopenIndex { index, movies }))
}

pub(crate) struct GallerySession {
    lease: crate::faces::GalleryLease,
    id: String,
    token: String,
    cache: Mutex<Option<CachedDirectory>>,
    movies: std::sync::OnceLock<Arc<library::stream::Movies>>,
}

impl CachedDirectory {
    fn oversized<R: Read + Seek>(
        zip: &mut ZipArchive<R>, file: &mut (impl Read + Seek), page: &PhotoPage,
        mut directory: PhotoDirectory, headers: Vec<u64>, prefer_offsets: bool,
    ) -> Result<Self, String> {
        // A Windows read lock lets subsequent visits reuse the verified table.
        // Don't allocate packed paths first, even if many parents are shared.
        if !prefer_offsets && directory.pack(zip, MAX_INDEX_PATH_BYTES)? {
            return Ok(Self::Packed(directory));
        }
        let matches = directory.matches.take();
        if let Some(mut names) = photo_names::Names::build(zip, file, &directory.photos, headers, matches)? {
            names.remember(page);
            return Ok(Self::Names(names));
        }
        // No usable raw headers or too many translated paths. Rebuild any
        // filter on the next query and retain packed paths only if they fit.
        if prefer_offsets && directory.pack(zip, MAX_INDEX_PATH_BYTES)? {
            return Ok(Self::Packed(directory));
        }
        Ok(Self::Scan(PageRanges::capture(zip, page)))
    }
}

impl GallerySession {
    pub(crate) fn location(&self, file: &mut std::fs::File, index: usize, path: &str) -> Option<PhotoRange> {
        let cache = self.cache.lock().ok()?;
        match cache.as_ref()? {
            CachedDirectory::Packed(directory) => directory.location(index, path),
            CachedDirectory::Names(names) => names.location(file, index, path),
            CachedDirectory::Scan(page) => page.get(index, path),
            CachedDirectory::Shared(_) => None,
        }
    }

    fn page(&self, state: &mut crate::faces::MediaFile, offset: usize, limit: usize, query: &str, folder: Option<&str>) -> Result<PhotoPage, String> {
        validate_photo_page(offset, limit, query)?;
        let mut cache = self.cache.lock().map_err(|_| "The photo directory is unavailable.".to_string())?;
        if !self.lease.active() { return Err("This photo gallery is no longer open.".into()); }
        if cache.is_none() {
            if let Some(saved) = &state.gallery_index {
                let _ = self.movies.set(Arc::clone(&saved.movies));
                *cache = Some(CachedDirectory::Names(photo_names::Names::reopen(&saved.index)));
            }
        }
        if let Some(CachedDirectory::Packed(directory)) = cache.as_mut() {
            return directory.page(offset, limit, query, folder);
        }
        if let Some(CachedDirectory::Names(names)) = cache.as_mut() {
            return names.page(state.gallery_file(), offset, limit, query, folder);
        }
        let mut reusable = None;
        let page = state.gallery_page(&self.lease, |zip, overflow| {
            if cache.is_none() {
                if let Some(file) = overflow {
                    let (directory, page, headers) = PhotoDirectory::collect(zip, offset, limit, query, folder)?;
                    let movies = Arc::new(library::stream::Movies::capture(zip));
                    let rows = CachedDirectory::oversized(zip, file, &page, directory, headers, cfg!(windows))?;
                    if cfg!(windows) {
                        if let CachedDirectory::Names(names) = &rows {
                            reusable = names.reusable().map(|index| ReopenIndex {
                                index, movies: Arc::clone(&movies),
                            });
                        }
                    }
                    *cache = Some(rows);
                    let _ = self.movies.set(movies);
                    return Ok(page);
                }
                *cache = Some(CachedDirectory::Shared(SharedPhotos::build(zip)?));
            }
            match cache.as_mut() {
                Some(CachedDirectory::Shared(rows)) => rows.page(zip, offset, limit, query, folder),
                Some(CachedDirectory::Packed(rows)) => rows.page(offset, limit, query, folder),
                Some(CachedDirectory::Scan(_)) => {
                    let page = list_photo_folder(zip, offset, limit, query, folder)?;
                    *cache = Some(CachedDirectory::Scan(PageRanges::capture(zip, &page)));
                    Ok(page)
                }
                Some(CachedDirectory::Names(_)) | None => Err("The photo directory is unavailable.".into()),
            }
        })?;
        if let Some(index) = reusable { state.gallery_index = Some(index); }
        Ok(page)
    }
}

#[derive(Default)]
pub struct PhotoGalleryState(Mutex<Option<Arc<GallerySession>>>);

impl PhotoGalleryState {
    fn movie(&self, token: &str, member: &str, index: Option<usize>) -> Option<library::stream::Member> {
        let current = self.0.lock().ok()?;
        let session = current.as_ref().filter(|session| session.token == token)?;
        session.movies.get()?.get(member, index)
    }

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
    let source = sources.source(&token)?;
    let mut current = state.0.lock().map_err(|_| "The photo gallery is unavailable.".to_string())?;
    *current = Some(Arc::new(GallerySession { lease: source.begin_gallery()?, id: session_id, token, movies: Default::default(), cache: Mutex::new(None) }));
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
    state: tauri::State<'_, PhotoGalleryState>, session_id: String, offset: usize, limit: usize, query: String, folder: Option<String>,
) -> Result<PhotoPage, String> {
    if folder.as_ref().is_some_and(|name| name.len() > 16384 || name.chars().any(char::is_control)) {
        return Err("The photo folder is invalid.".into());
    }
    let session = state.0.lock()
        .map_err(|_| "The photo gallery is unavailable.".to_string())?
        .as_ref().filter(|session| session.id == session_id).cloned()
        .ok_or_else(|| "This photo gallery is no longer open.".to_string())?;
    let source = sources.source(&session.token)?;
    source.access(move |file| session.page(file, offset, limit, &query, folder.as_deref())).await
}

#[tauri::command]
pub async fn list_archive_photos(
    sources: tauri::State<'_, MediaSources>, token: String, offset: usize, limit: usize, query: String,
) -> Result<PhotoPage, String> {
    sources.source(&token)?.read(move |file| {
        list_photo_members(open_verified_zip(file)?, offset, limit, &query)
    }).await
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveImage {
    mime: &'static str,
    data: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset_match: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hdr: Option<bool>,
}

// A filename match is a candidate only. Never merge or hide either original.
// Directory lookups avoid walking the entire ZIP for each visible photo.
const MOV_SUFFIXES: [&str; 8] = ["mov", "moV", "mOv", "mOV", "Mov", "MoV", "MOv", "MOV"];

fn motion_candidate<R: Read + Seek>(zip: &mut ZipArchive<R>, path: &str) -> Option<String> {
    let (stem, ext) = path.rsplit_once('.')?;
    if !matches!(ext.to_ascii_lowercase().as_str(), "heic" | "heif" | "jpeg" | "jpg")
        || stem.rsplit('/').next()?.is_empty() {
        return None;
    }
    let mut found = None;
    for suffix in MOV_SUFFIXES {
        let name = format!("{stem}.{suffix}");
        if let Some(index) = zip.index_for_name(&name) {
            if found.is_some() || !safe_zip_member(&name) { return None; }
            let entry = zip.by_index_raw(index).ok()?;
            if entry.name() != name || !entry.is_file() || entry.enclosed_name().is_none()
                || !(1..=library::stream::MAX_VIDEO_BYTES).contains(&entry.size()) { return None; }
            found = Some(name);
        }
    }
    found
}

#[derive(Default)]
pub(crate) struct Thumbnails(std::collections::VecDeque<(String, Option<usize>, ArchiveImage)>);

impl Thumbnails {
    pub(crate) fn get(&mut self, path: &str, index: Option<usize>) -> Option<ArchiveImage> {
        let at = self.0.iter().position(|(p, i, _)| p == path && *i == index)?;
        let row = self.0.remove(at)?;
        let result = row.2.clone();
        self.0.push_front(row);
        Some(result)
    }

    pub(crate) fn insert(&mut self, path: String, index: Option<usize>, image: &ArchiveImage) {
        const BUDGET: usize = 8 * 1024 * 1024;
        let mut size = image.data.len() + self.0.iter().map(|r| r.2.data.len()).sum::<usize>();
        while self.0.len() >= 128 || size > BUDGET {
            let Some(old) = self.0.pop_back() else { return; };
            size -= old.2.data.len();
        }
        self.0.push_front((path, index, image.clone()));
    }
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
    if name.is_empty() || name.len() > 4096 { return false; }
    // ZIP paths use '/' on every platform. Reject absolute paths, Windows
    // prefixes, empty components, traversal and control characters before
    // using any name. Unicode C1 controls require a character-level check.
    let bytes = name.as_bytes();
    let mut start = 0;
    let mut unicode = false;
    for (i, &byte) in bytes.iter().enumerate() {
        match byte {
            b'/' => {
                if matches!(&bytes[start..i], b"" | b"." | b"..") { return false; }
                start = i + 1;
            }
            b'\\' | b':' | 0..=31 | 127 => return false,
            128.. => unicode = true,
            _ => {}
        }
    }
    !matches!(&bytes[start..], b"" | b"." | b"..")
        && (!unicode || !name.chars().any(char::is_control))
}

// Validated original bytes for native inference. Only the desktop bridge
// needs Base64, so the native adapter takes ownership of this buffer.
pub(crate) struct ImageBytes {
    mime: &'static str,
    pub(crate) bytes: Vec<u8>,
}

impl ImageBytes {
    fn into_response(self) -> ArchiveImage {
        ArchiveImage { mime: self.mime, data: STANDARD.encode(self.bytes), motion: None, asset_match: None, hdr: None }
    }
}

#[cfg(test)]
fn read_image<R: Read + Seek>(mut zip: ZipArchive<R>, path: &str, preferred_index: Option<usize>) -> Result<ArchiveImage, String> {
    read_from_directory(&mut zip, path, preferred_index)
}

#[cfg(test)]
fn read_from_directory<R: Read + Seek>(
    zip: &mut ZipArchive<R>, path: &str, preferred_index: Option<usize>,
) -> Result<ArchiveImage, String> {
    read_preview(zip, path, preferred_index, false, None)
}

pub(crate) fn read_preview<R: Read + Seek>(
    zip: &mut ZipArchive<R>, path: &str, preferred_index: Option<usize>, thumbnail: bool,
    motion_index: Option<&mut live_photo::MotionIndex>,
) -> Result<ArchiveImage, String> {
    let bytes = read_member_bytes(zip, path, preferred_index, None)?;
    let asset = if motion_index.is_some() && (heic::is_heic(path) || supported_mime(path,&bytes)==Some("image/jpeg")) {
        live_photo::photo_id(&bytes)
    } else { None };
    let motion = match (motion_index, asset) {
        (Some(lookup), Some(id)) => lookup.find(zip, id),
        (Some(_), None) => motion_candidate(zip, path),
        _ => None,
    };
    let asset_match = (asset.is_some() && motion.is_some()).then_some(true);
    finish_preview(path, bytes, thumbnail, motion, asset_match)
}

// Identity, path and size checks shared by previews and native inference.
fn read_member_bytes<R: Read + Seek>(
    zip: &mut ZipArchive<R>, path: &str, preferred_index: Option<usize>, stopped: Option<&dyn Fn() -> bool>,
) -> Result<Vec<u8>, String> {
    if zip.len() > MAX_ZIP_ENTRIES { return Err("The ZIP exceeds the supported directory limit.".into()); }
    if !safe_zip_member(path) { return Err("Invalid image reference in archive.".into()); }
    let limit = image_limit(path);
    let too_large = if heic::is_heic(path) { "HEIC source exceeds 16 MiB." }
        else { "This image is above the 4 MiB preview safety limit." };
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
                if member.size() > limit { return Err(too_large.into()); }
                found = Some(candidate);
            }
        }
        found.ok_or("The original ZIP does not contain this image.")?
    };
    let mut entry = zip.by_index(index).map_err(|_| "The image could not be opened.".to_string())?;
    if entry.size() > limit { return Err(too_large.into()); }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    let mut limited = entry.by_ref().take(limit + 1);
    match stopped {
        Some(stop) => crate::desktop_photos::reader::read_member(limited, stop, &mut bytes),
        None => limited.read_to_end(&mut bytes),
    }.map_err(|_| "The archived image could not be read.".to_string())?;
    if bytes.len() as u64 > limit { return Err(too_large.into()); }
    if bytes.len() as u64 != entry.size() {
        return Err("Incomplete image data.".into());
    }
    Ok(bytes)
}

impl GallerySession {
    pub(crate) fn range_preview(
        &self, path: &str, bytes: Vec<u8>, location: PhotoRange, thumbnail: bool,
        lookup: &mut live_photo::MotionIndex, file: &mut (impl Read + Seek),
    ) -> Result<Option<ArchiveImage>, String> {
        let asset = if location.has_movies && (heic::is_heic(path) || supported_mime(path, &bytes) == Some("image/jpeg")) {
            live_photo::photo_id(&bytes)
        } else { None };
        let motion = if let Some(id) = asset {
            if let Some(movies) = self.movies.get() { lookup.prepare_ranges(movies, file); }
            let Some(result) = lookup.cached(id) else { return Ok(None) };
            result
        } else if let Some(suffix) = location.sibling {
            let Some((stem, _)) = path.rsplit_once('.') else { return Ok(None) };
            let name = format!("{stem}.{}", MOV_SUFFIXES[suffix as usize]);
            if self.movies.get().and_then(|m| m.get(&name, None)).is_none() { return Ok(None); }
            Some(name)
        } else { None };
        let asset_match = (asset.is_some() && motion.is_some()).then_some(true);
        finish_preview(path, bytes, thumbnail, motion, asset_match).map(Some)
    }
}

const UNSUPPORTED_IMAGE: &str = "This file is not a supported JPEG, PNG, GIF or WebP image.";

// A small compressed image can still expand to an enormous pixel buffer.
// Apply the existing inference limit before *any* browser or native decode.
fn checked_dimensions(bytes: &[u8]) -> Result<imagesize::ImageSize, String> {
    let dimensions = imagesize::blob_size(bytes)
        .map_err(|_| "This image header is damaged or unsupported.")?;
    if dimensions.width == 0 || dimensions.height == 0
        || dimensions.width.saturating_mul(dimensions.height) > 25_000_000
    {
        return Err("This image is above the 25-megapixel safety limit.".into());
    }
    Ok(dimensions)
}

fn finish_preview(path: &str, mut bytes: Vec<u8>, thumbnail: bool, motion: Option<String>, asset_match: Option<bool>) -> Result<ArchiveImage, String> {
    let mut hdr = None;
    let mime = if heic::is_heic(path) {
        let info=heic::display_info(&bytes).unwrap_or_default();
        hdr=info.hdr.then_some(true);
        bytes = heic::preview(&bytes, thumbnail, &info)?;
        supported_mime("preview.jpg", &bytes)
    } else {
        supported_mime(path, &bytes)
    }.ok_or(UNSUPPORTED_IMAGE)?;
    let dimensions = checked_dimensions(&bytes)?;
    // Keep full-size JPEGs out of the renderer during fast scrolling.
    // A codec failure falls back to the validated browser path.
    #[cfg(windows)]
    if thumbnail && mime == "image/jpeg" && !heic::is_heic(path)
        && dimensions.width * dimensions.height >= 1_000_000
    {
        if let Some(small) = heic::jpeg_thumbnail(&bytes, dimensions.width, dimensions.height) {
            bytes = small;
        }
    }
    Ok(ArchiveImage { mime, data: STANDARD.encode(&bytes), motion, asset_match, hdr })
}

#[tauri::command]
pub async fn read_archive_image(
    sources: tauri::State<'_, MediaSources>, token: String, member: String, index: Option<usize>,
    thumbnail: Option<bool>, state: tauri::State<'_, PhotoGalleryState>,
) -> Result<ArchiveImage, String> {
    let thumbnail = thumbnail.unwrap_or(false);
    let source = sources.source(&token)?;
    let cache = thumbnail && heic::is_heic(&member);
    let session = if index.is_some() {
        state.0.lock().map_err(|_| "Gallery unavailable.")?.as_ref()
            .filter(|session| session.token == token).cloned()
    } else { None };
    source.read_photo(member, index, thumbnail, cache, session).await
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
    mut zip: ZipArchive<R>, path: &str, index: Option<usize>, stopped: Option<&dyn Fn() -> bool>,
) -> Result<ImageBytes, String> {
    if heic::is_heic(path) {
        return Err("AI similarity supports JPEG and PNG images only.".into());
    }
    let bytes = read_member_bytes(&mut zip, path, index, stopped)?;
    let mime = supported_mime(path, &bytes).ok_or(UNSUPPORTED_IMAGE)?;
    if !matches!(mime, "image/jpeg" | "image/png") {
        return Err("AI similarity supports JPEG and PNG images only.".into());
    }
    checked_dimensions(&bytes)?;
    Ok(ImageBytes { mime, bytes })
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
    use std::fs::File;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    pub(super) fn fixture(files: &[(&str, &[u8])]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for &(name, contents) in files {
            writer.start_file(name, SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)).unwrap();
            writer.write_all(contents).unwrap();
        }
        let bytes = writer.finish().unwrap().into_inner();
        ZipArchive::new(Cursor::new(bytes)).unwrap()
    }

    // Sufficient header for a 1x1 PNG. Decoding tests use complete files.
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0";

    #[test]
    fn photo_preview_checks_dimensions_before_sending_encoded_bytes() {
        for (width, height, accepted) in [(5000_u32, 5000_u32, true),
            (5000, 5001, false), (u32::MAX, u32::MAX, false), (0, 1, false)]
        {
            let mut bytes = PNG.to_vec();
            bytes[16..20].copy_from_slice(&width.to_be_bytes());
            bytes[20..24].copy_from_slice(&height.to_be_bytes());
            let archive = fixture(&[("photo.png", &bytes)]);
            assert_eq!(read_image(archive, "photo.png", Some(0)).is_ok(), accepted);
        }
        let broken = fixture(&[("photo.png", &PNG[..12])]);
        assert!(read_image(broken, "photo.png", None).is_err());
    }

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
        scan_photo_members(&mut files.clone(), false, || Ok(()), |path, size, index, _, _| {
            gallery.push((path.to_owned(), size, preview_extension(path).unwrap(), index));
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
    fn repeated_indexed_reads_check_member_identity_and_type_every_time() {
        let mut directory = fixture(&[("photos/one.png", PNG), ("photos/two.png", b"not a png")]);
        for _ in 0..3 {
            assert_eq!(read_from_directory(&mut directory, "photos/one.png", Some(0)).unwrap().mime, "image/png");
            assert!(read_from_directory(&mut directory, "photos/one.png", Some(1)).is_err());
            assert!(read_from_directory(&mut directory, "photos/two.png", Some(1)).is_err());
            assert!(read_from_directory(&mut directory, "../one.png", Some(0)).is_err());
        }
    }

    #[test]
    fn same_folder_mov_is_only_a_candidate_and_ambiguous_clips_are_skipped() {
        let mut zip = fixture(&[("a/IMG_1234.MoV", b"clip"), ("a/b.MOV", b"one"),
            ("a/b.mov", b"two"), ("a/c.MOV", b"")]);
        assert_eq!(motion_candidate(&mut zip, "a/IMG_1234.HEIC").as_deref(), Some("a/IMG_1234.MoV"));
        assert!(motion_candidate(&mut zip, "a/IMG_1234.jpg").is_some());
        for path in ["x/IMG_1234.heic","a/b.jpeg","a/c.heif","a/IMG_1234.png","a/IMG_123.heic"] {
            assert!(motion_candidate(&mut zip, path).is_none());
        }
    }

    #[test]
    fn thumbnails_bound_memory_and_keep_indexed_and_inline_requests_separate() {
        let mut cache = Thumbnails::default();
        let mut image = ArchiveImage { mime:"image/jpeg", data:"test".into(), motion:None, asset_match:None, hdr:None };
        for n in 0..128 { cache.insert(n.to_string(), Some(n), &image); }
        assert!(cache.get("0", None).is_none());
        assert!(cache.get("0", Some(1)).is_none());
        assert!(cache.get("0", Some(0)).is_some());
        cache.insert("new".into(), None, &image);
        assert!(cache.get("1", Some(1)).is_none());
        assert!(cache.get("0", Some(0)).is_some());
        image.data = "x".repeat(4 * 1024 * 1024);
        for key in ["a", "b", "c"] { cache.insert(key.into(), None, &image); }
        assert_eq!(cache.0.len(), 2);
        assert!(cache.get("a", None).is_none());
    }

    #[test]
    fn larger_input_budget_applies_only_to_heic_stills() {
        let large = vec![0; MAX_IMAGE_BYTES as usize + 1];
        let page = list_photo_members(fixture(&[("a.HEIF", &large), ("b.png", &large)]), 0, 10, "").unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].path, "a.HEIF");
        assert_eq!(image_limit("a.HEIC"), 16 * 1024 * 1024);
        assert_eq!(image_limit("a.heic.jpg"), MAX_IMAGE_BYTES);
    }

    #[test]
    fn heic_members_are_listed_but_not_passed_to_ai_or_decoded_by_extension_alone() {
        let open = || fixture(&[("photos/a.HEIC", PNG), ("photos/b.heif", b"broken"),
            ("photo_albums.json", br#"{"title":"Phone","photos":["photos/a.HEIC","photos/b.heif"]}"#)]);
        let page = list_photo_members(open(), 0, 10, "").unwrap();
        assert_eq!(page.total, 2);
        for row in &page.entries {
            assert!(read_image(open(), &row.path, Some(row.zip_index)).unwrap_err().contains("Unsupported HEIC"));
            assert!(read_ai_image(open(), &row.path, None).unwrap_err().contains("JPEG and PNG"));
            assert_eq!(crate::social::media_reference("post.json", &row.path, false).as_ref(), Some(&row.path));
        }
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

        let sources = MediaSources::default();
        let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
        let source = sources.source(&token).unwrap();
        let gallery = Arc::new(GallerySession {
            lease: source.begin_gallery().unwrap(),
            id: "synthetic-gallery".into(),
            token: "synthetic-source".into(),
            movies: Default::default(), cache: Mutex::new(None),
        });
        // The first ZIP member is index.html; member 5,101 is photo #5,100.
        // Exercise the session index against a generated ZIP on disk.
        let fetch = |offset, query: &'static str| {
            let session = Arc::clone(&gallery);
            tauri::async_runtime::block_on(source.access(move |state| session.page(state, offset, 24, query, None)))
        };
        let page = fetch(5_100, "synthetic")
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

        assert!(matches!(gallery.cache.lock().unwrap().as_ref(), Some(CachedDirectory::Shared(_))));
        let last_page = fetch(5_124, "").unwrap();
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
    fn exact_photo_folders_work_with_or_without_the_cache() {
        let files = [("photos/lake/one.png", PNG), ("photos/lakes/not.png", PNG),
            ("photos/lake/sub/not.png", PNG), ("photos/lake/two.png", PNG), ("root.png", PNG)];
        let mut directory = PhotoDirectory::build(&mut fixture(&files), MAX_INDEX_PATH_BYTES).unwrap().unwrap();
        for page in [directory.page(1, 1, "", Some("photos/lake")).unwrap(),
            list_photo_folder(&mut fixture(&files), 1, 1, "", Some("photos/lake")).unwrap()] {
            assert_eq!(page.total, 2);
            assert_eq!(page.entries[0].zip_index, 3);
        }
        assert_eq!(directory.page(0, 24, "TWO", Some("photos/lake")).unwrap().total, 1);
        assert_eq!(directory.page(0, 24, "", Some("")).unwrap().total, 1);
    }

    #[test]
    fn packed_paths_preserve_unicode_without_lowercase_copies() {
        let files = [("lake.jpg", PNG), ("İ.png", PNG)];
        let budget = "lake.jpgİ.png".len();
        let mut directory = PhotoDirectory::build(&mut fixture(&files), budget).unwrap().unwrap();
        assert_eq!(directory.paths.len(), budget);
        assert_eq!(directory.page(0, 1, "İ", None).unwrap().entries[0].path, "İ.png");
        let beyond = directory.page(12, 1, "", None).unwrap();
        assert_eq!(beyond.total, 2);
        assert!(beyond.entries.is_empty());
        assert!(PhotoDirectory::build(&mut fixture(&files), budget - 1).unwrap().is_none());
    }


    #[test]
    fn offset_pages_preserve_zip_order_unicode_filters_and_thumbnail_identity() {
        let names: Vec<_> = (0..650).map(|i| format!("{i}/{}/東京/Été-{i}.PNG", "abc".repeat(90))).collect();
        let mut files: Vec<_> = names.iter().map(|name| (name.as_str(), PNG)).collect();
        files.insert(1, ("notes.txt", PNG));
        let mut zip = fixture(&files);
        let mut file = zip.clone().into_inner();
        let (dir, first, headers) = PhotoDirectory::collect(&mut zip, 0, 3, "Été-6", None).unwrap();
        let mut rows = photo_names::Names::build(&zip, &mut file, &dir.photos, headers, dir.matches).unwrap().unwrap();
        assert_eq!(first.total, 61);
        let folder = names[649].rsplit_once('/').unwrap().0;
        for (offset, query, scope) in [
            (56, " été-6 ", None), (0, "été-649", None), (630, "東京", None),
            (0, "", Some(folder)), (0, "absent", None), (649, "", None), (660, "", None),
        ] {
            let expected = list_photo_folder(&mut zip, offset, 5, query, scope).unwrap();
            let actual = rows.page(&mut file, offset, 5, query, scope).unwrap();
            assert_eq!(serde_json::to_value(actual).unwrap(), serde_json::to_value(expected).unwrap());
        }
        assert!(rows.location(&mut file, 650, &names[649]).is_some());
        assert!(rows.location(&mut file, 650, &names[648]).is_none());
        assert!(rows.location(&mut file, 1, &names[0]).is_none());
        file.get_mut().truncate(10);
        assert!(rows.page(&mut file, 0, 5, "", None).is_err());
        assert!(rows.location(&mut file, 0, &names[0]).is_none());
    }

    #[test]
    fn gallery_paths_reject_unsafe_components_and_preserve_ordinary_unicode() {
        for path in ["", "/", "/a.jpg", "../a.jpg", "a/../b.jpg", "a/./b.jpg",
            "a//b.jpg", "a/", ".", "..", "a/.", "a/..", "C:/a.jpg", "x/a:b.png",
            "\\\\server\\share\\bad.jpg", "a\\b.jpg", "a/\0.jpg", "a/\u{1f}.jpg",
            "a/\u{7f}.jpg", "a/\u{85}.jpg", "a/\u{9f}.png"] {
            assert!(!safe_zip_member(path), "{path:?}");
        }
        let deep = format!("{}{}", "a/".repeat(2046), ".jpg");
        assert!(safe_zip_member(&deep));
        assert!(!safe_zip_member(&format!("a{deep}")));
        for path in ["a.jpg", ".a.jpg", ".../b.jpg", "photos/Été 東京/😀.png", &deep] {
            assert!(safe_zip_member(path));
            let mut archive = fixture(&[(path, PNG)]);
            assert!(archive.by_index_raw(0).unwrap().enclosed_name().is_some());
        }
    }

    #[test]
    fn path_planning_handles_eviction_shared_ancestors_and_exact_budgets() {
        let mut names: Vec<_> = (0..19).map(|n| format!("root-{n}/東京/one.png")).collect();
        names.extend(["root-0/東京/two.png", "root-0/春/three.png", "root-0/東京/four.png",
            "top.png", "other.png"].iter().map(|s| s.to_string()));
        let files: Vec<_> = names.iter().map(|name| (name.as_str(), PNG)).collect();
        let mut zip = fixture(&files);
        let mut packed = PhotoDirectory::build(&mut zip, MAX_INDEX_PATH_BYTES).unwrap().unwrap();
        let used = packed.paths.len();
        let page = packed.page(0, 100, "", None).unwrap();
        assert_eq!(page.entries.iter().map(|r| &r.path).collect::<Vec<_>>(), names.iter().collect::<Vec<_>>());
        assert!(PhotoDirectory::build(&mut zip, used).unwrap().is_some());
        let (overflow, last) = PhotoDirectory::build_page(&mut zip, used-1, names.len()-1, 1, "", None).unwrap();
        assert!(overflow.is_none());
        assert_eq!(last.entries[0].path, "other.png");
    }

    #[test]
    fn imported_index_preserves_exact_names_and_rejects_partial_validation() {
        let mut zip = fixture(&[("trip/Été.jpg", PNG), ("trip/Été.mov", b"movie"), ("trip/blue.jpg", PNG)]);
        let mut file = zip.clone().into_inner();
        let saved = index_imported_photos(&mut zip, &mut file, || Ok(())).unwrap().unwrap();
        let mut rows = photo_names::Names::reopen(&saved.index);
        let page = rows.page(&mut file, 0, 2, "ÉTÉ", Some("trip")).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].path, "trip/Été.jpg");
        assert!(rows.location(&mut file, 0, "trip/Été.jpg").unwrap().sibling.is_some());
        assert!(rows.location(&mut file, 0, "trip/blue.jpg").is_none());
        let mut checks = 0;
        let cancelled = index_imported_photos(&mut zip, &mut file, || {
            checks += 1;
            if checks == 2 { return Err("stop".into()); }
            Ok(())
        });
        assert_eq!(cancelled.err().as_deref(), Some("stop"));
        let mut bad = fixture(&[("ok.jpg", PNG), ("../outside.jpg", PNG)]);
        assert!(index_imported_photos(&mut bad, &mut file, || Ok(())).is_err());
    }

    #[test]
    fn shared_folders_prefer_reusable_offsets_and_can_fall_back_to_packed_paths() {
        for (prefer, valid) in [(true, true), (true, false), (false, true)] {
            let mut zip = fixture(&[("trip/red.jpg", PNG), ("trip/red.mov", b"movie"), ("trip/sky.jpg", PNG)]);
            let mut file = zip.clone().into_inner();
            let (dir, first, headers) = PhotoDirectory::collect(&mut zip, 0, 1, "red", None).unwrap();
            assert_eq!(first.total, 1);
            if !valid { file.get_mut()[headers[0] as usize] = 0; }
            let rows = CachedDirectory::oversized(&mut zip, &mut file, &first, dir, headers, prefer).unwrap();
            if prefer && valid {
                let CachedDirectory::Names(rows) = rows else { panic!("expected reusable index") };
                let mut next = photo_names::Names::reopen(&rows.reusable().unwrap());
                assert_eq!(next.page(&mut file, 0, 2, "", None).unwrap().total, 2);
                assert!(next.location(&mut file, 0, "trip/red.jpg").unwrap().sibling.is_some());
                assert!(next.location(&mut file, 0, "trip/sky.jpg").is_none());
            } else {
                let CachedDirectory::Packed(mut rows) = rows else { panic!("expected packed paths") };
                assert_eq!(rows.page(0, 2, "sky", None).unwrap().entries[0].path, "trip/sky.jpg");
            }
        }
    }

    #[test]
    fn visible_names_skip_seeks_but_reopened_pages_start_without_queries_or_names() {
        let mut zip = fixture(&[("red.jpg", PNG), ("red.mov", b"movie"), ("sky.jpg", PNG)]);
        let mut file = zip.clone().into_inner();
        let (dir, page, headers) = PhotoDirectory::collect(&mut zip, 0, 1, "red", None).unwrap();
        let mut names = photo_names::Names::build(
            &zip, &mut file, &dir.photos, headers, dir.matches,
        ).unwrap().unwrap();
        names.remember(&page);
        let saved = names.reusable().unwrap();
        file.set_position(0);
        let first = names.location(&mut file, 0, "red.jpg").unwrap();
        assert!(first.has_movies && first.sibling.is_some());
        assert!(names.location(&mut file, 0, "sky.jpg").is_none());
        assert!(names.location(&mut file, 1, "red.jpg").is_none());
        assert_eq!(file.position(), 0, "an exact page hit or mismatch needs no directory read");
        drop(names);

        let mut reopened = photo_names::Names::reopen(&saved);
        assert!(reopened.location(&mut file, 0, "red.jpg").is_some());
        assert!(file.position() > 0, "the previous visible page was released");
        let next = reopened.page(&mut file, 0, 1, "sky", None).unwrap();
        assert_eq!(next.total, 1);
        assert_eq!(next.entries[0].zip_index, 2);
        file.set_position(0);
        assert!(reopened.location(&mut file, 2, "sky.jpg").is_some());
        assert!(reopened.location(&mut file, 2, "red.jpg").is_none());
        assert_eq!(file.position(), 0);
        assert!(reopened.location(&mut file, 0, "red.jpg").is_some());
        assert!(file.position() > 0, "off-page requests check the central name");
        assert_eq!(reopened.page(&mut file, 0, 2, "", None).unwrap().total, 2);
    }

    #[test]
    fn offset_names_respect_legacy_encoding_and_short_central_headers() {
        let mut bytes = fixture(&[("X.png", PNG), ("b.png", PNG)]).into_inner().into_inner();
        // CP437 0x82 represents é. Replace the ASCII placeholder in both headers.
        for start in 0..bytes.len() - 5 {
            if &bytes[start..start + 5] == b"X.png" { bytes[start] = 0x82; }
        }
        let mut file = Cursor::new(bytes);
        let mut zip = ZipArchive::new(file.clone()).unwrap();
        assert_eq!(zip.name_for_index(0), Some("é.png"));
        let (dir, _, headers) = PhotoDirectory::collect(&mut zip, 0, 2, "", None).unwrap();
        let mut rows = photo_names::Names::build(&zip, &mut file, &dir.photos, headers, dir.matches).unwrap().unwrap();
        assert_eq!(rows.page(&mut file, 0, 1, "É", None).unwrap().entries[0].path, "é.png");
        assert!(rows.location(&mut file, 0, "é.png").is_some());
        assert!(rows.location(&mut file, 0, "É.png").is_none());
        let (dir, _, headers) = PhotoDirectory::collect(&mut zip, 0, 2, "", None).unwrap();
        file.get_mut().truncate(zip.central_directory_start() as usize + 3);
        assert!(photo_names::Names::build(&zip, &mut file, &dir.photos, headers, dir.matches).is_err());
    }

    #[test]
    fn overflow_keeps_first_page_complete_and_checks_late_paths() {
        let files = [("a.png", PNG), ("b.gif", PNG), ("other/c.png", PNG), ("d.png", PNG)];
        for query in ["", "PNG"] {
            let (index, page) = PhotoDirectory::build_page(&mut fixture(&files), 5, 1, 1, query, Some("")).unwrap();
            let expected = list_photo_folder(&mut fixture(&files), 1, 1, query, Some("")).unwrap();
            assert!(index.is_none());
            assert_eq!(serde_json::to_value(page).unwrap(), serde_json::to_value(expected).unwrap());
        }
        let mut unsafe_zip = fixture(&[("ok.jpg", PNG), ("../late.jpg", PNG)]);
        assert!(PhotoDirectory::build_page(&mut unsafe_zip, 1, 0, 1, "", None).is_err());
    }

    #[test]
    fn shared_gallery_handles_deep_paths_unicode_and_non_photo_offsets() {
        let parent = format!("photos/{}Été", "long folder/".repeat(28));
        let path = format!("{parent}/İmage.PNG");
        let sibling = format!("{parent}s/İmage.png");
        let files = [("index.html", PNG), (path.as_str(), PNG), ("cover.gif", PNG), (sibling.as_str(), PNG)];
        let mut zip = fixture(&files);
        let mut shared = SharedPhotos::build(&mut zip).unwrap();
        assert_eq!(std::mem::size_of::<PhotoRef>(), 8);
        for (offset, query, folder) in [
            (0, " ÉTÉ/İMAGE ", Some(parent.as_str())),
            (0, "png", None), (1, "", None), (20, "", None), (0, "", Some("")),
        ] {
            let cached = shared.page(&zip, offset, 2, query, folder).unwrap();
            let scan = list_photo_folder(&mut zip, offset, 2, query, folder).unwrap();
            assert_eq!(serde_json::to_value(&cached).unwrap(), serde_json::to_value(&scan).unwrap());
        }
        let page = shared.page(&zip, 0, 2, "İmage", Some(&parent)).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.entries[0].zip_index, 1);
        assert_eq!(page.entries[0].path, path);
        assert_eq!(page.entries[0].bytes, PNG.len() as u64);
        assert!(SharedPhotos::build(&mut fixture(&[("photos/../bad.jpg", PNG)])).is_err());
    }

    #[test]
    fn distinct_leaf_folders_share_ancestors_and_preserve_exact_locations() {
        let parent = "Family albums/Été/東京/Camera/";
        let names: Vec<_> = (0..120).map(|i| format!("{parent}Trip-{i}/Photo-{i}.PNG")).collect();
        let files: Vec<_> = names.iter().map(|name| (name.as_str(), PNG)).collect();
        let mut zip = fixture(&files);
        let budget = parent.len() + names.iter().map(|name| name.len() - parent.len()).sum::<usize>();
        let (directory, first) = PhotoDirectory::build_page(&mut zip, budget, 0, 1, "TRIP-1/", None).unwrap();
        let mut directory = directory.unwrap();
        assert_eq!(directory.paths.len(), budget);
        assert_eq!(first.total, 1);
        assert_eq!(directory.matches.as_ref().unwrap().positions, vec![1]);
        assert!(directory.location(119, &names[119]).is_some());
        assert!(directory.location(119, &names[19]).is_none());
        assert!(PhotoDirectory::build(&mut zip, budget - 1).unwrap().is_none());

        let mut shared = SharedPhotos::build(&mut zip).unwrap();
        let folder = format!("{parent}Trip-11");
        for (offset, query, scope) in [
            (0, "TRIP-1/", None), (1, "trip-1", None), (4, " Trip-1 ", None),
            (0, "東京/camera/trip-11", None), (0, "trip-11", Some(folder.as_str())),
            (0, "", Some(folder.as_str())), (0, "missing", None), (0, "missing too", None),
            (114, "", None), (110, "éTÉ", None), (125, "éTÉ", None),
        ] {
            let expected = list_photo_folder(&mut zip, offset, 5, query, scope).unwrap();
            for actual in [directory.page(offset, 5, query, scope).unwrap(),
                shared.page(&zip, offset, 5, query, scope).unwrap()] {
                assert_eq!(serde_json::to_value(actual).unwrap(), serde_json::to_value(&expected).unwrap());
            }
        }
    }

    #[test]
    fn result_paging_reads_only_the_requested_rows_and_narrowing_reuses_matches() {
        let mut cache = None;
        let mut run = |offset, query: &str, folder: Option<&str>| {
            let mut visits = 0;
            let page = indexed_page(100, &mut cache, offset, 3, query, folder, |i, path| {
                visits += 1;
                path.push_str(&format!("album/shot-{i}.jpg"));
                Ok((1, i))
            }).unwrap();
            (page.total, visits)
        };
        assert_eq!(run(0, "shot-1", None), (11, 103));
        assert_eq!(run(4, " SHOT-1 ", None), (11, 3));
        assert_eq!(run(0, "shot-19", None), (1, 12));
        assert_eq!(run(0, "shot-1", None), (11, 103));
        assert_eq!(run(0, "shot-1", Some("other")), (0, 100));
        assert_eq!(run(0, "shot-1", Some("album")), (11, 103));
        assert_eq!(run(99, "", None), (100, 1));
    }

    #[test]
    fn reuses_an_index_for_search_and_pagination() {
        let files = [("index.html", PNG), ("photos/Fleur.PNG", PNG), ("photos/Blue.png", PNG),
            ("photos/fleur_2.gif", PNG)];
        let mut directory = PhotoDirectory::build(&mut fixture(&files), MAX_INDEX_PATH_BYTES)
            .expect("valid directory").expect("small directory fits");
        let filtered = directory.page(1, 1, " FLEUR ", None).unwrap();
        assert_eq!(filtered.total, 2);
        assert_eq!(filtered.entries[0].path, "photos/fleur_2.gif");
        assert_eq!(filtered.entries[0].zip_index, 3);
        let unfiltered = directory.page(1, 1, "", None).unwrap();
        assert_eq!(unfiltered.total, 3);
        assert_eq!(unfiltered.entries[0].path, "photos/Blue.png");
        let streamed = list_photo_members(fixture(&files), 1, 1, " FLEUR ").unwrap();
        assert_eq!(streamed.entries[0].zip_index, filtered.entries[0].zip_index);
        assert!(PhotoDirectory::build(&mut fixture(&files), 1).unwrap().is_none());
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
