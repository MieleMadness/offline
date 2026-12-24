//! Opt-in public-model downloads and SHA-bound, read-locked original ZIPs.
#[path = "zip_input.rs"]
mod zip_input;
#[path = "source_hash.rs"]
mod source_hash;
#[path = "source_open.rs"]
mod source_open;
pub(crate) use source_open::open_locked;
#[cfg(test)]
pub(crate) use source_open::probe;
use crate::media::library::stream::VideoStream;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc, Condvar, Mutex, Weak},
};
use tauri::{Manager, State};

#[derive(Deserialize)]
struct Model {
    id: String,
    file: String,
    directory: String,
    bytes: u64,
    sha256: String,
}
#[derive(Deserialize)]
struct Manifest {
    revision: String,
    models: Vec<Model>,
}
fn manifest() -> Manifest {
    serde_json::from_str(include_str!("../../models/faces.manifest.json"))
        .expect("compiled model manifest")
}
fn model(id: &str) -> Result<Model, String> {
    manifest()
        .models
        .into_iter()
        .find(|m| m.id == id)
        .ok_or("Unknown local face model.".into())
}
#[cfg(test)]
fn hash(file: &mut File) -> Result<String, String> {
    hash_checked(file, |_, _| Ok(()))
}

fn hash_checked(file: &mut File, check: impl FnMut(u64, u64) -> Result<(), String>) -> Result<String, String> {
    let total = file.metadata().map_err(|_| "Could not read local source size.")?.len();
    // Always address the next verified byte explicitly. Do not depend on
    // the implicit file cursor surviving between consecutive large reads.
    let fingerprint = hash_ranges(total, |at, buffer| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            file.seek_read(buffer, at)
        }
        #[cfg(not(windows))]
        {
            file.seek(SeekFrom::Start(at))?;
            file.read(buffer)
        }
    }, check)?;
    if file.metadata().map_err(|_| "Could not recheck local source size.")?.len() != total {
        return Err(SIZE_CHANGED.into());
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Could not rewind local source.")?;
    Ok(fingerprint)
}

const SIZE_CHANGED: &str = "The local source size changed or the read was incomplete. Retry verification.";

#[cfg(test)]
fn hash_reader(
    reader: &mut impl Read, total: u64, check: impl FnMut(u64, u64) -> Result<(), String>,
) -> Result<String, String> {
    hash_ranges(total, |_, buffer| reader.read(buffer), check)
}

fn hash_ranges(
    total: u64, mut read_at: impl FnMut(u64, &mut [u8]) -> std::io::Result<usize>,
    mut check: impl FnMut(u64, u64) -> Result<(), String>,
) -> Result<String, String> {
    let mut done = 0;
    let mut digest = source_hash::SourceHash::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        check(done, total)?;
        // Probe one byte at the recorded end. A short file or an extra
        // byte is a failed verification, never a successful partial hash.
        let wanted = (total - done).clamp(1, buffer.len() as u64) as usize;
        let count = match read_at(done, &mut buffer[..wanted]) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("Could not verify local source.".into()),
            Ok(0) if done == total => return digest.finish(),
            Ok(n) if n > 0 && n <= wanted && done < total => n,
            Ok(_) => return Err(SIZE_CHANGED.into()),
        };
        done += count as u64;
        digest.update(&buffer[..count])?;
    }
}
pub(crate) fn bound_source(path: &str, expected: &str) -> Result<File, String> {
    verified_media(path, expected, |_, _| Ok(())).map(|(file, _)| file)
}

fn verified_media(
    path: &str, expected: &str, check: impl FnMut(u64, u64) -> Result<(), String>,
) -> Result<(File, Option<MediaZip>), String> {
    #[cfg(feature = "gallery-qa")]
    let start = std::time::Instant::now();
    let mut file = open_locked(path)?;
    #[cfg(feature = "gallery-qa")]
    let locked = start.elapsed();
    if hash_checked(&mut file, check)? != expected {
        return Err("This ZIP does not match the workspace's verified original.".to_owned());
    }
    #[cfg(feature = "gallery-qa")]
    let hashed = start.elapsed();
    let zip = open_verified_zip(&mut file)?;
    #[cfg(feature = "gallery-qa")]
    let parsed = start.elapsed();
    let directory = retain_small(&file, zip);
    #[cfg(feature = "gallery-qa")]
    eprintln!("Native ZIP ms lock={} hash={} parse={} retain_or_drop={}",
        locked.as_millis(), (hashed - locked).as_millis(), (parsed - hashed).as_millis(),
        (start.elapsed() - parsed).as_millis());
    Ok((file, directory))
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSource {
    report: crate::archive::ArchiveReport,
    social: crate::social::SocialArchive,
    source_sha256: String,
}
// Keep the ephemeral capability out of ImportedSource, which can be saved or backed up.
#[derive(Serialize)]
pub struct ConnectedImport {
    archive: ImportedSource,
    token: String,
}

type Imported = (ImportedSource, File, Origin, Option<MediaZip>, Option<crate::media::ReopenIndex>);

// Opens the ZIP once. Everything after this shares the returned handle.
fn import_source(path: &str, mut job: crate::import_job::Reporter) -> Result<Imported, String> {
    job.check()?;
    #[cfg(feature = "gallery-qa")]
    let start = std::time::Instant::now();
    let mut file = open_locked(path)?;
    #[cfg(feature = "gallery-qa")]
    let locked = start.elapsed();
    let source_sha256 = hash_checked(&mut file, |n, total| job.report("verify", n, total))?;
    #[cfg(feature = "gallery-qa")]
    let hashed = start.elapsed();
    let name = Path::new(path).file_name().and_then(|name| name.to_str())
        .unwrap_or("Archive.zip").to_owned();
    let mut directory = open_verified_zip(&mut file)?;
    #[cfg(feature = "gallery-qa")]
    let parsed = start.elapsed();
    #[cfg(feature = "gallery-qa")]
    let mut inventoried = parsed;
    let (report, social) = crate::social::scan_profile(&mut directory, name, |stage, n, total| {
        #[cfg(feature = "gallery-qa")]
        if stage == "organize" { inventoried = start.elapsed(); }
        job.report(stage, n as u64, total as u64)
    })?;
    #[cfg(feature = "gallery-qa")]
    let previewed = start.elapsed();
    // Inventory has already touched the local headers. Reuse the parsed
    // directory only for photo-heavy ZIPs too large for a gallery reader.
    // Regular reconnects remain lazy and never pre-read the photo payloads.
    let oversized = cfg!(windows) && file.metadata().is_ok_and(|meta|
        !gallery_budget(directory.len(), directory.central_directory_start(), meta.len()));
    const MIN_IMPORT_PHOTOS: usize = 4096;
    let gallery_index = if oversized && directory.file_names()
        .filter(|name| crate::media::preview_extension(name).is_some())
        .nth(MIN_IMPORT_PHOTOS - 1).is_some() {
        crate::media::index_imported_photos(&mut directory, &mut file, || job.check()).ok().flatten()
    } else { None };
    // An optional gallery index may fail independently of the inventory,
    // but cancellation must always prevent registering the source.
    job.report("preview", 1, 1)?;
    #[cfg(feature = "gallery-qa")]
    let indexed = start.elapsed();
    let directory = retain_small(&file, directory);
    #[cfg(feature = "gallery-qa")]
    eprintln!("Native import ms lock={} hash={} parse={} inventory={} preview={} gallery={} retain_or_drop={} cached={}",
        locked.as_millis(), (hashed - locked).as_millis(), (parsed - hashed).as_millis(),
        (inventoried - parsed).as_millis(), (previewed - inventoried).as_millis(),
        (indexed - previewed).as_millis(), (start.elapsed() - indexed).as_millis(), gallery_index.is_some());
    let origin = Origin::of(path, &source_sha256, &file)?;
    Ok((ImportedSource { report, social, source_sha256 }, file, origin, directory, gallery_index))
}

#[tauri::command]
pub async fn read_profile_archive(
    job_id: String, webview: tauri::Webview, progress: Option<tauri::ipc::JavaScriptChannelId>,
    imports: State<'_, crate::import_job::Imports>, path: String, sources: State<'_, MediaSources>,
) -> Result<ConnectedImport, String> {
    let generation = sources.generation();
    let job = imports.start(&job_id, progress.map(|p| p.channel_on(webview)))?;
    let result = tauri::async_runtime::spawn_blocking(move || import_source(&path, job)).await;
    imports.stop(Some(&job_id));
    let (archive, file, origin, directory, gallery_index) = result.map_err(|_| "Archive verification interrupted.")??;
    Ok(ConnectedImport { archive, token: sources.register_media(file, Some(origin), directory, gallery_index, generation)? })
}

// Clones share both revocation and generation with the optional photo worker.
#[derive(Clone, Default)]
pub struct MediaSources {
    generation: Arc<AtomicUsize>,
    active: Arc<Mutex<HashMap<String, Arc<VerifiedSource>>>>,
}

// What was hashed on the handle this source still holds.
struct Origin { path: String, sha256: String, length: u64 }
impl Origin {
    fn of(path: &str, sha256: &str, file: &File) -> Result<Self, String> {
        let length = file.metadata().map_err(|_| "Could not check the verified ZIP size.")?.len();
        Ok(Self { path: path.into(), sha256: sha256.into(), length })
    }
}

// First come, first served. A plain mutex lets one busy reader keep retaking
// the file, so a long gallery scan and a history import could starve each other.
#[derive(Default)]
struct Turns { next: Mutex<(u64, u64)>, ready: Condvar }
struct Turn<'a>(&'a Turns);
impl Turns {
    fn wait(&self) -> Turn<'_> {
        let mut state = self.next.lock().unwrap_or_else(|error| error.into_inner());
        let ticket = state.0;
        state.0 += 1;
        while state.1 != ticket {
            state = self.ready.wait(state).unwrap_or_else(|error| error.into_inner());
        }
        Turn(self)
    }
}
impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.next.lock().unwrap_or_else(|error| error.into_inner()).1 += 1;
        self.0.ready.notify_all();
    }
}

pub(crate) struct VerifiedSource {
    origin: Option<Origin>,
    turns: Turns,
    // The cloned ZIP reader shares the same seek position as the verified
    // file. Both live under this lock and expire with this source token.
    file: Mutex<MediaFile>,
    gallery: Mutex<Option<Arc<GalleryReader>>>,
    pub(crate) video: Mutex<Option<Arc<VideoStream>>>,
    closed: AtomicBool,
}

pub(crate) type MediaZip = zip::ZipArchive<zip_input::ZipInput<File>>;

/// Reads a live connection from another job. It never holds the file between
/// reads, keeps its own position and cannot keep a closed source open.
pub(crate) struct SharedRead { source: Weak<VerifiedSource>, position: u64 }
pub(crate) type SharedInput = zip_input::ZipInput<SharedRead>;

impl Read for SharedRead {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        let source = self.source.upgrade().ok_or_else(|| std::io::Error::other("Source closed"))?;
        let count = source.read_video_at(self.position, out)?;
        self.position += count as u64;
        Ok(count)
    }
}
impl Seek for SharedRead {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        // ZipInput only seeks to absolute offsets.
        let SeekFrom::Start(at) = to else { return Err(std::io::ErrorKind::Unsupported.into()) };
        self.position = at;
        Ok(at)
    }
}

fn retain_small(file: &File, zip: MediaZip) -> Option<MediaZip> {
    let keep = reusable_directory(zip.len(), zip.central_directory_start(), file.metadata().ok()?.len());
    keep.then_some(zip)
}

pub(crate) struct MediaFile {
    pub(crate) gallery_index: Option<crate::media::ReopenIndex>,
    thumbnails: crate::media::Thumbnails,
    motion: crate::media::live_photo::MotionIndex,
    file: File,
    directory: Option<MediaZip>,
}

const MAX_REUSED_ENTRIES: usize = 32_768;
const MAX_REUSED_DIRECTORY: u64 = 4 * 1024 * 1024;

fn reusable_directory(entries: usize, start: u64, length: u64) -> bool {
    entries <= MAX_REUSED_ENTRIES && length.checked_sub(start)
        .is_some_and(|bytes| bytes <= MAX_REUSED_DIRECTORY)
}

// The source owns the cloned handle. Ending a gallery detaches its slot
// without waiting for an in-flight decode or keeping the source alive.
type GalleryReader = Mutex<Option<MediaZip>>;

#[derive(Default)]
pub(crate) struct GalleryLease {
    source: std::sync::Weak<VerifiedSource>,
    reader: std::sync::Weak<GalleryReader>,
}

impl GalleryLease {
    pub(crate) fn active(&self) -> bool {
        self.source.upgrade().is_some_and(|source| {
            source.check().is_ok() && source.gallery.lock().is_ok_and(|current| {
                current.as_ref().is_some_and(|slot| self.reader.ptr_eq(&Arc::downgrade(slot)))
            })
        })
    }
}

impl Drop for GalleryLease {
    fn drop(&mut self) {
        if let Some(source) = self.source.upgrade() {
            if let Ok(mut current) = source.gallery.lock() {
                if current.as_ref().is_some_and(|r| self.reader.ptr_eq(&Arc::downgrade(r))) {
                    *current = None;
                }
            }
        }
    }
}

fn gallery_budget(entries: usize, start: u64, length: u64) -> bool {
    entries <= 120_000 && length.checked_sub(start)
        .is_some_and(|bytes| bytes <= 40 * 1024 * 1024)
}

impl MediaFile {
    fn with_directory<T>(
        &mut self, read: impl FnOnce(&mut MediaZip) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_reader(None, |zip, _| read(zip))
    }

    pub(crate) fn gallery_file(&mut self) -> &mut File { &mut self.file }

    // Only expose the shared cursor when the ZIP reader will be discarded.
    // A page must borrow its own session's slot, even when another gallery
    // replaces it while this request is waiting for the verified file lock.
    pub(crate) fn gallery_page<T>(
        &mut self, lease: &GalleryLease,
        read: impl FnOnce(&mut MediaZip, Option<&mut File>) -> Result<T, String>,
    ) -> Result<T, String> {
        let reader = lease.reader.upgrade().ok_or("This photo gallery is no longer open.")?;
        self.with_reader(Some(&reader), read)
    }

    fn with_reader<T>(
        &mut self, gallery: Option<&GalleryReader>,
        read: impl FnOnce(&mut MediaZip, Option<&mut File>) -> Result<T, String>,
    ) -> Result<T, String> {
        if let Some(zip) = &mut self.directory { return read(zip, None); }
        let mut slot = gallery.map(|reader| reader.lock()).transpose()
            .map_err(|_| "Gallery reader unavailable.")?;
        if let Some(zip) = slot.as_deref_mut().and_then(Option::as_mut) { return read(zip, None); }
        let file = &mut self.file;
        let length = file.metadata().map_err(|_| "Could not check the verified ZIP size.")?.len();
        let mut zip = open_verified_zip(file)?;
        let keep = reusable_directory(zip.len(), zip.central_directory_start(), length);
        let keep_gallery = slot.is_some() && gallery_budget(zip.len(), zip.central_directory_start(), length);
        let result = read(&mut zip, (!keep && !keep_gallery).then_some(&mut self.file));
        if result.is_ok() {
            if keep {
                self.directory = Some(zip);
            } else if let Some(mut slot) = slot.filter(|_| keep_gallery) {
                *slot = Some(zip);
            }
        }
        result
    }
}

impl VerifiedSource {
    pub(crate) fn begin_gallery(self: &Arc<Self>) -> Result<GalleryLease, String> {
        let reader = Arc::new(Mutex::new(None));
        let lease = GalleryLease { source: Arc::downgrade(self), reader: Arc::downgrade(&reader) };
        *self.gallery.lock().map_err(|_| "Gallery unavailable.")? = Some(reader);
        Ok(lease)
    }

    pub(crate) fn check(&self) -> Result<(), String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("The verified ZIP connection is closed.".into());
        }
        Ok(())
    }

    // The ZIP reader and this handle share a cursor. Keep individual disk
    // reads short and release the lock before inflating or returning a range.
    pub(crate) fn read_video_at(&self, offset: u64, out: &mut [u8]) -> std::io::Result<usize> {
        self.with_file(|state| {
            state.file.seek(SeekFrom::Start(offset))?;
            state.file.read(out)
        }).map_err(std::io::Error::other)?
    }

    fn with_file<T>(&self, read: impl FnOnce(&mut MediaFile) -> T) -> Result<T, String> {
        let _turn = self.turns.wait();
        let mut file = self.file.lock().map_err(|_| "Source session unavailable.")?;
        self.check()?;
        Ok(read(&mut file))
    }

    // Serialize seeks on this handle only. Close never waits on decompression.
    pub(crate) async fn read<T: Send + 'static>(
        self: &Arc<Self>,
        read: impl FnOnce(&mut File) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        self.access(move |state| read(&mut state.file)).await
    }

    pub(crate) async fn read_directory<T: Send + 'static>(
        self: &Arc<Self>,
        read: impl FnOnce(&mut MediaZip) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let source = Arc::clone(self);
        self.access(move |state| {
            // Video lookup and playback share the current gallery's verified
            // directory when it fits, including the 4–40 MiB tier.
            let gallery = source.gallery.lock().map_err(|_| "Gallery unavailable.")?.clone();
            match gallery {
                Some(slot) => state.with_reader(Some(&slot), |zip, _| read(zip)),
                None => state.with_directory(read),
            }
        }).await
    }

    // Serialize cache lookup and population with reads on this verified handle.
    // access() checks revocation before and after a hit, just like a ZIP read.
    pub(crate) async fn read_photo(
        self: &Arc<Self>, path: String, index: Option<usize>, thumbnail: bool, cache: bool, session: Option<Arc<crate::media::GallerySession>>,
    ) -> Result<crate::media::ArchiveImage, String> {
        let source = Arc::clone(self);
        self.access(move |state| {
            if cache {
                if let Some(cached) = state.thumbnails.get(&path, index) { return Ok(cached); }
            }
            if let (Some(session), Some(index)) = (session, index) {
                if let Some(location) = session.location(&mut state.file, index, &path) {
                    let bytes = location.read(&mut state.file, &path)?;
                    if let Some(image) = session.range_preview(&path, bytes, location, thumbnail, &mut state.motion, &mut state.file)? {
                        if cache { state.thumbnails.insert(path, Some(index), &image); }
                        return Ok(image);
                    }
                }
            }
            let gallery = source.gallery.lock().map_err(|_| "Gallery unavailable.")?.clone();
            let mut motion = std::mem::take(&mut state.motion);
            let result = state.with_reader(gallery.as_deref(), |zip, _| {
                crate::media::read_preview(zip, &path, index, thumbnail, Some(&mut motion))
            });
            state.motion = motion;
            let image = result?;
            if cache { state.thumbnails.insert(path, index, &image); }
            Ok(image)
        }).await
    }

    pub(crate) async fn access<T: Send + 'static>(
        self: &Arc<Self>,
        read: impl FnOnce(&mut MediaFile) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let source = Arc::clone(self);
        let result = tauri::async_runtime::spawn_blocking(move || {
            source.with_file(read)?
        }).await.map_err(|_| "Reading the verified ZIP was interrupted.")?;
        self.check()?;
        result
    }
}

impl MediaSources {
    #[cfg(feature = "native-ai-host")]
    pub(crate) fn native_registry_poisoned(&self) -> bool {
        self.active.is_poisoned()
    }

    pub(crate) fn generation(&self) -> usize {
        self.generation.load(Ordering::Acquire)
    }

    // Reload can destroy the renderer without running React cleanup. Revoke
    // its handles and prevent a verification already in flight from leaking one.
    pub(crate) fn reset(&self) {
        if let Ok(mut active) = self.active.lock() {
            self.generation.fetch_add(1, Ordering::AcqRel);
            for (_, source) in active.drain() {
                source.closed.store(true, Ordering::Release);
            }
        }
    }

    #[cfg(any(test, feature = "native-ai-host"))]
    pub(crate) fn register(&self, file: File, generation: usize) -> Result<String, String> {
        self.register_media(file, None, None, None, generation)
    }

    fn register_media(
        &self, file: File, origin: Option<Origin>, directory: Option<MediaZip>, gallery_index: Option<crate::media::ReopenIndex>,
        generation: usize,
    ) -> Result<String, String> {
        let mut active = self.active.lock().map_err(|_| "Source session unavailable.")?;
        if generation != self.generation() {
            return Err("The workspace closed during verification.".into());
        }
        if active.len() >= 4 {
            return Err("Close another ZIP connection before connecting this archive.".into());
        }
        let token = uuid::Uuid::new_v4().to_string();
        active.insert(token.clone(), Arc::new(VerifiedSource {
            origin, turns: Turns::default(), gallery: Mutex::new(None), video: Mutex::new(None), file: Mutex::new(MediaFile {gallery_index, motion: Default::default(), thumbnails: Default::default(), file, directory}), closed: AtomicBool::new(false),
        }));
        Ok(token)
    }

    pub(crate) fn video_stream(&self, id: &str) -> Option<Arc<VideoStream>> {
        self.active.lock().ok()?.values().find_map(|source| {
            let current = source.video.lock().ok()?;
            current.as_ref().filter(|s| s.id == id).cloned()
        })
    }

    /// A live connection to exactly this path and fingerprint. The whole file
    /// was hashed on the handle it still holds, and Windows has refused writes
    /// and deletion since. Anything else must be opened and hashed again.
    #[cfg(windows)]
    pub(crate) fn verified_input(&self, path: &str, sha256: &str) -> Option<(SharedInput, Weak<VerifiedSource>)> {
        let active = self.active.lock().ok()?;
        active.values().find_map(|source| {
            let origin = source.origin.as_ref()?;
            if origin.path != path || origin.sha256 != sha256 || source.check().is_err() { return None; }
            let weak = Arc::downgrade(source);
            let input = SharedRead { source: weak.clone(), position: 0 };
            Some((SharedInput::new(input, origin.length), weak))
        })
    }

    pub(crate) fn source(&self, token: &str) -> Result<Arc<VerifiedSource>, String> {
        self.active.lock().map_err(|_| "Source session unavailable.")?
            .get(token).cloned()
            .ok_or_else(|| "The verified ZIP connection is closed. Connect the original ZIP again.".into())
    }

    pub(crate) fn close(&self, token: &str) {
        if let Ok(mut active) = self.active.lock() {
            if let Some(source) = active.remove(token) {
                source.closed.store(true, Ordering::Release);
            }
        }
    }
}

pub(crate) fn open_verified_zip(file: &mut File) -> Result<MediaZip, String> {
    let length = file.metadata().map_err(|_| "Could not check the verified ZIP size.")?.len();
    let reader = file.try_clone().map_err(|_| "The verified photo source is unavailable.")?;
    MediaZip::new(zip_input::ZipInput::new(reader, length)).map_err(|_| "The original ZIP is damaged or unsupported.".into())
}

// A cancelled job never registers, even when the blocked open finishes later.
pub(crate) fn connect_source(
    sources: &MediaSources, generation: usize, mut job: Option<crate::import_job::Reporter>,
    path: &str, expected: &str,
) -> Result<String, String> {
    if expected.len() != 64 || !expected.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err("Re-import this workspace to verify its original ZIP.".into());
    }
    let (file, directory) = verified_media(path, expected, |done, total| {
        job.as_mut().map_or(Ok(()), |job| job.report("verify", done, total))
    })?;
    if let Some(job) = &job { job.check()?; }
    let origin = Origin::of(path, expected, &file)?;
    sources.register_media(file, Some(origin), directory, None, generation)
}

#[tauri::command]
pub async fn open_media_source(
    path: String, expected: String, job_id: Option<String>, webview: tauri::Webview,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
    imports: State<'_, crate::import_job::Imports>, sources: State<'_, MediaSources>,
) -> Result<String, String> {
    let generation = sources.generation();
    let channel = progress.map(|p| p.channel_on(webview));
    let job = match &job_id {
        Some(id) => Some(imports.start(id, channel)?),
        None => None,
    };
    let sources = sources.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move ||
        connect_source(&sources, generation, job, &path, &expected)).await;
    if let Some(id) = &job_id { imports.stop(Some(id)); }
    result.map_err(|_| "Source verification interrupted.")?
}

#[tauri::command]
pub fn close_media_source(app: tauri::AppHandle, token: String, sources: State<'_, MediaSources>) {
    sources.close(&token);
    crate::desktop_photos::clear(&app, Some(&token));
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("OFFLINE_FACE_TEST_CACHE") {
        let root = PathBuf::from(path);
        fs::create_dir_all(&root).map_err(|_| "Could not open the development model cache.")?;
        return Ok(root);
    }
    let path = app
        .path()
        .app_data_dir()
        .map_err(|_| "Local app storage unavailable.")?
        .join("models")
        .join("faces");
    fs::create_dir_all(&path).map_err(|_| "Could not create the local model cache.")?;
    Ok(path)
}
fn verified(path: &Path, model: &Model) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() != model.bytes {
        return false;
    }
    File::open(path)
        .ok()
        .is_some_and(|file| local_ai_contract::verify_asset(file, &model.sha256, model.bytes).is_ok())
}
fn checked_model_bytes(path: &Path, model: &Model) -> Result<Vec<u8>, String> {
    if model.bytes == 0 || model.bytes > 1024 * 1024 * 1024 {
        return Err("The face model has unsupported pinned size metadata.".into());
    }
    let meta = fs::symlink_metadata(path).map_err(|_| "Set up the local face models first.")?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() != model.bytes {
        return Err("The cached face model has an invalid size or path.".into());
    }
    let mut bytes = Vec::with_capacity(model.bytes as usize);
    File::open(path)
        .map_err(|_| "Could not open the cached model.")?
        .take(model.bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the cached model.")?;
    if local_ai_contract::verify_asset(bytes.as_slice(), &model.sha256, model.bytes).is_err() {
        return Err("The local face model failed checksum verification. Set it up again.".into());
    }
    Ok(bytes)
}
#[tauri::command]
pub async fn face_models_ready(app: tauri::AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = directory(&app)?;
        Ok(manifest()
            .models
            .iter()
            .all(|m| verified(&root.join(&m.file), m)))
    })
    .await
    .map_err(|_| "Model check interrupted.")?
}
#[tauri::command]
pub async fn download_face_models(app: tauri::AppHandle) -> Result<(), String> {
    let root = directory(&app)?;
    let spec = manifest();
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|_| "Secure model downloader unavailable.")?;
    for m in spec.models {
        let destination = root.join(&m.file);
        if verified(&destination, &m) {
            continue;
        }
        let url = format!(
            "https://media.githubusercontent.com/media/opencv/opencv_zoo/{}/models/{}/{}",
            spec.revision, m.directory, m.file
        );
        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|_| "Model download failed. Check your connection and retry.")?;
        if !response.status().is_success() {
            return Err("The pinned public model could not be downloaded.".into());
        }
        let temporary = root.join(format!("{}.partial", uuid::Uuid::new_v4()));
        let result = async {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)
                .map_err(|_| "Could not stage the model download.")?;
            let mut size = 0_u64;
            let mut digest = Sha256::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "Model download interrupted.")?
            {
                size = size.saturating_add(chunk.len() as u64);
                if size > m.bytes {
                    return Err("Downloaded model exceeded its pinned size.".to_owned());
                }
                file.write_all(&chunk)
                    .map_err(|_| "Could not save the model download.")?;
                digest.update(&chunk);
            }
            if size != m.bytes || format!("{:x}", digest.finalize()) != m.sha256 {
                return Err("Model checksum verification failed. Nothing was activated.".into());
            }
            file.sync_all()
                .map_err(|_| "Could not finish saving the model.")?;
            drop(file);
            if destination.exists() {
                fs::remove_file(&destination)
                    .map_err(|_| "Could not replace the damaged cached model.")?;
            }
            fs::rename(&temporary, &destination)
                .map_err(|_| "Could not activate the verified model.")?;
            Ok(())
        }
        .await;
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result?;
    }
    Ok(())
}
#[tauri::command]
pub async fn load_face_model(
    id: String,
    app: tauri::AppHandle,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let m = model(&id)?;
        let path = directory(&app)?.join(&m.file);
        Ok(tauri::ipc::Response::new(checked_model_bytes(&path, &m)?))
    })
    .await
    .map_err(|_| "Model loading interrupted.")?
}

/// The import command without its webview.
#[cfg(test)]
pub(crate) fn import_for_test(
    sources: &MediaSources, jobs: &crate::import_job::Imports, path: &str,
) -> Result<String, String> {
    let generation = sources.generation();
    let id = jobs.reserve()?;
    let result = import_source(path, jobs.start(&id, None)?);
    jobs.stop(Some(&id));
    let (_, file, origin, directory, gallery_index) = result?;
    sources.register_media(file, Some(origin), directory, gallery_index, generation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_job::Imports;

    #[test]
    fn import_and_reconnect_each_open_the_archive_once() {
        let path = fixture("[]");
        let name = path.to_str().unwrap();
        let expected = hash(&mut File::open(&path).unwrap()).unwrap();
        let sources = MediaSources::default();
        let imported = import_for_test(&sources, &Imports::default(), name).unwrap();
        assert_eq!(probe::opens(name), 1);
        let first_use = |token: &str| {
            let source = sources.source(token).unwrap();
            let _gallery = source.begin_gallery().unwrap();
            tauri::async_runtime::block_on(source.read_directory(|zip| Ok(zip.len()))).unwrap();
            tauri::async_runtime::block_on(source.read(|file| open_verified_zip(file).map(|zip| zip.len()))).unwrap();
            source.read_video_at(0, &mut [0; 4]).unwrap();
        };
        first_use(&imported);
        assert_eq!(probe::opens(name), 1);
        let reconnected = connect_source(&sources, sources.generation(), None, name, &expected).unwrap();
        first_use(&reconnected);
        assert_eq!(probe::opens(name), 2);
        sources.reset();
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn cancelling_a_slow_open_frees_the_job_and_discards_the_late_result() {
        let path = fixture("[]");
        let name = path.to_str().unwrap();
        let expected = hash(&mut File::open(&path).unwrap()).unwrap();
        for reconnect in [false, true] {
            let (sources, jobs) = (MediaSources::default(), Imports::default());
            let (started, resume) = probe::hold_next(name);
            std::thread::scope(|scope| {
                let resume = resume; // Dropped on a failed assertion, so the worker always ends.
                let id = jobs.reserve().unwrap();
                let job = jobs.start(&id, None).unwrap();
                let worker = scope.spawn(|| if reconnect {
                    connect_source(&sources, sources.generation(), Some(job), name, &expected).err()
                } else {
                    import_source(name, job).err()
                });
                started.recv_timeout(probe::LIMIT).unwrap();
                jobs.stop(Some(&id));
                // The open is still blocked, yet the next job can already begin.
                let next = jobs.reserve().unwrap();
                resume.send(()).unwrap();
                assert_eq!(worker.join().unwrap().unwrap(), "Import cancelled.");
                assert!(jobs.start(&next, None).is_ok(), "a late job must not disturb the next one");
            });
            assert!(sources.active.lock().unwrap().is_empty());
            assert!(OpenOptions::new().write(true).open(&path).is_ok());
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn source_turns_are_served_in_arrival_order() {
        let turns = Turns::default();
        let order = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            let first = turns.wait();
            for i in 0..4 {
                let (turns, order) = (&turns, &order);
                scope.spawn(move || {
                    let _turn = turns.wait();
                    order.lock().unwrap().push(i);
                });
                while turns.next.lock().unwrap().0 != i + 2 { std::thread::yield_now(); }
            }
            assert!(order.lock().unwrap().is_empty());
            drop(first);
        });
        assert_eq!(order.into_inner().unwrap(), [0, 1, 2, 3]);
    }

    #[test]
    fn verification_reads_explicit_ranges_even_if_the_shared_cursor_moves() {
        let data: Vec<u8> = (0..2_100_007).map(|i| (i % 251) as u8).collect();
        let path = std::env::temp_dir().join(format!("offline-ranges-{}.zip", uuid::Uuid::new_v4()));
        fs::write(&path, &data).unwrap();
        let mut file = open_locked(path.to_str().unwrap()).unwrap();
        let mut other = file.try_clone().unwrap();
        let mut visits = Vec::new();
        let result = hash_checked(&mut file, |done, total| {
            assert_eq!(total, data.len() as u64);
            visits.push(done);
            other.seek(SeekFrom::Start(17)).unwrap();
            Ok(())
        });
        let position = file.stream_position().unwrap();
        drop((file, other));
        fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap(), format!("{:x}", Sha256::digest(&data)));
        assert_eq!(position, 0);
        assert_eq!(visits, [0, 1_048_576, 2_097_152, 2_100_007]);
    }

    #[test]
    fn verification_requires_exact_bytes_and_honors_cancellation() {
        use std::io::{BufReader, Cursor, ErrorKind};
        struct InterruptedOnce(bool);
        impl Read for InterruptedOnce {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                if std::mem::take(&mut self.0) { Err(ErrorKind::Interrupted.into()) } else { Ok(0) }
            }
        }
        for size in [2, 4] {
            assert_eq!(hash_reader(&mut &b"abc"[..], size, |_, _| Ok(())).unwrap_err(), SIZE_CHANGED);
        }
        let mut input = InterruptedOnce(true).chain(Cursor::new(b"a")).chain(Cursor::new(b"bc"));
        let mut progress = Vec::new();
        let result = hash_reader(&mut input, 3, |n, _| { progress.push(n); Ok(()) }).unwrap();
        assert_eq!(result, format!("{:x}", Sha256::digest(b"abc")));
        assert_eq!(progress, [0, 0, 1, 3]);
        assert_eq!(hash_reader(&mut std::io::empty(), 0, |_, _| Ok(())).unwrap(), format!("{:x}", Sha256::digest(b"")));
        let mut input = BufReader::new(Cursor::new(b"abc"));
        assert_eq!(hash_reader(&mut input, 3, |n, _| if n > 0 { Err("cancel".into()) } else { Ok(()) }).unwrap_err(), "cancel");
    }

    fn fixture(body: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("offline-faces-{}.zip", uuid::Uuid::new_v4()));
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        zip.start_file(
            "posts/fixture.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(body.as_bytes()).unwrap();
        zip.finish().unwrap();
        path
    }
    #[cfg(feature = "native-ai-host")]
    #[test]
    fn native_load_guard_checks_revocation_without_waiting_on_registry() {
        let path = fixture("synthetic");
        let sources = MediaSources::default();
        for reset in [false, true] {
            let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
            let guard = sources.native_load_guard(&token).unwrap();
            let source = sources.source(&token).unwrap();
            let weak = Arc::downgrade(&source);

            let (send, recv) = std::sync::mpsc::channel();
            let result = std::thread::scope(|scope| {
                let lock = sources.active.lock().unwrap();
                scope.spawn(|| send.send(guard()).unwrap());
                let result = recv.recv_timeout(std::time::Duration::from_secs(5));
                // Release before joining even if the poll blocked on this lock.
                drop(lock);
                result
            });
            result.unwrap().unwrap();

            if reset {
                sources.reset();
            } else {
                sources.close(&token);
            }
            // Revocation must work even while another read owns the source.
            assert!(guard().is_err());
            drop(source);
            assert!(weak.upgrade().is_none());
            assert!(guard().is_err());
        }
        fs::remove_file(path).unwrap();
    }

    #[cfg(feature = "native-ai-host")]
    #[test]
    fn native_load_guard_fails_closed_on_registry_poisoning() {
        let path = fixture("synthetic");
        {
            let sources = MediaSources::default();
            let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
            let guard = sources.native_load_guard(&token).unwrap();
            std::thread::scope(|scope| {
                let poison = scope.spawn(|| {
                    let _lock = sources.active.lock().unwrap();
                    panic!("simulate a failed registry update");
                });
                assert!(poison.join().is_err());
            });
            assert!(guard().is_err());
            assert!(sources.native_load_guard(&token).is_err());
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn directory_budget_skips_large_metadata_without_rejecting_reads() {
        assert!(reusable_directory(32_768, 10, 10 + 4 * 1024 * 1024));
        assert!(!reusable_directory(32_769, 0, 512));
        assert!(!reusable_directory(1, 0, 4 * 1024 * 1024 + 1));
        assert!(!reusable_directory(1, 100, 99));
        let path = std::env::temp_dir().join(format!("offline-large-directory-{}.zip", uuid::Uuid::new_v4()));
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        for i in 0..=MAX_REUSED_ENTRIES {
            writer.start_file(format!("photos/{i}.png"), zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored)).unwrap();
        }
        drop(writer.finish().unwrap());
        let mut state = MediaFile {gallery_index: None, motion: Default::default(), thumbnails: Default::default(), file:File::open(&path).unwrap(), directory:None};
        assert_eq!(state.with_directory(|zip| Ok(zip.len())).unwrap(), MAX_REUSED_ENTRIES+1);
        assert!(state.directory.is_none());
        drop(state);
        assert!(gallery_budget(120_000, 10, 10 + 40 * 1024 * 1024));
        assert!(!gallery_budget(120_001, 0, 1024));
        assert!(!gallery_budget(100_000, 0, 40 * 1024 * 1024 + 1));
        assert!(!gallery_budget(1, 100, 99));
        let sources = MediaSources::default();
        let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
        let source = sources.source(&token).unwrap();
        let previous = source.begin_gallery().unwrap();
        assert!(previous.active());
        let retained = previous.reader.upgrade().unwrap();
        let current = source.begin_gallery().unwrap();
        assert!(!previous.active(), "a retained reader must not authorize reuse after replacement");
        assert!(current.active());
        drop(retained);
        drop(previous);
        let reader = current.reader.upgrade().unwrap();
        assert!(source.gallery.lock().unwrap().is_some());
        source.file.lock().unwrap().gallery_page(&current, |zip, overflow| { assert!(overflow.is_none()); Ok(zip.len()) }).unwrap();
        assert!(reader.lock().unwrap().is_some());
        let name = reader.lock().unwrap().as_ref().unwrap().name_for_index(0).unwrap().as_ptr() as usize;
        let reused = tauri::async_runtime::block_on(source.read_directory(|zip| {
            Ok(zip.name_for_index(0).unwrap().as_ptr() as usize)
        })).unwrap();
        assert_eq!(reused, name);
        assert!(source.file.lock().unwrap().directory.is_none());
        drop(current);
        assert!(source.gallery.lock().unwrap().is_none());
        // An in-flight reader finishes safely after detach.
        assert_eq!(reader.lock().unwrap().as_ref().unwrap().len(), MAX_REUSED_ENTRIES + 1);
        drop(reader);
        sources.close(&token);
        drop(source);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn directory_reuse_is_bound_to_one_live_source_and_survives_interleaved_seeks() {
        let path = fixture("one verified source");
        let sources = MediaSources::default();
        let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
        let source = sources.source(&token).unwrap();
        assert!(tauri::async_runtime::block_on(source.read_directory::<()>(|_| Err("Rejected".into()))).is_err());
        assert!(source.file.lock().unwrap().directory.is_none());
        for _ in 0..3 {
            let body = tauri::async_runtime::block_on(source.read_directory(|zip| {
                let mut text = String::new();
                zip.by_index(0).unwrap().read_to_string(&mut text).unwrap();
                Ok(text)
            })).unwrap();
            assert_eq!(body, "one verified source");
            assert!(source.file.lock().unwrap().directory.is_some());
            tauri::async_runtime::block_on(source.read(|file| {
                open_verified_zip(file)?;
                Ok(())
            })).unwrap();
        }
        sources.close(&token);
        assert!(tauri::async_runtime::block_on(source.read_directory::<()>(|_| panic!("closed"))).is_err());
        drop(source);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn renderer_reload_drops_live_sources_and_rejects_late_verification() {
        let path = fixture("synthetic");
        let sources = MediaSources::default();
        let generation = sources.generation();
        let token = sources.register(File::open(&path).unwrap(), generation).unwrap();
        let provider_registry = sources.clone();
        sources.reset();
        assert!(provider_registry.source(&token).is_err());
        assert!(sources.source(&token).is_err());
        assert!(sources.register(File::open(&path).unwrap(), generation).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn verified_directory_survives_initial_scans_and_hash_cancellation() {
        let path = fixture("[]");
        let mut file = File::open(&path).unwrap();
        let result = hash_checked(&mut file, |done, _| {
            if done > 0 { return Err("cancelled".into()); }
            Ok(())
        });
        assert_eq!(result.unwrap_err(), "cancelled");
        let expected = hash(&mut file).unwrap();
        drop(file);
        let (bound, directory) = verified_media(path.to_str().unwrap(), &expected, |_, _| Ok(())).unwrap();
        let mut zip = directory.unwrap();
        let report = crate::archive::scan_zip_checked(&mut zip, "synthetic.zip".into(), |_, _| Ok(())).unwrap();
        assert_eq!(serde_json::to_value(report).unwrap()["totalFiles"], 1);
        crate::social::scan_checked(&mut zip, |_, _| Ok(())).unwrap();
        let mut text = String::new();
        zip.by_index(0).unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "[]");
        drop(zip);
        drop(bound);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn concurrent_media_reads_share_one_handle_and_close_revokes_pending_work() {
        let path = fixture("synthetic fixture");
        let expected = hash(&mut File::open(&path).unwrap()).unwrap();
        let sources = MediaSources::default();
        let token = sources.register(bound_source(path.to_str().unwrap(), &expected).unwrap(), sources.generation()).unwrap();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            for _ in 0..2 {
                scope.spawn(|| {
                    barrier.wait();
                    for _ in 0..16 {
                        let source = sources.source(&token).unwrap();
                        let value = tauri::async_runtime::block_on(source.read(|file| {
                            let mut zip = open_verified_zip(file)?;
                            let mut text = String::new();
                            zip.by_name("posts/fixture.json").unwrap().read_to_string(&mut text).unwrap();
                            Ok(text)
                        })).unwrap();
                        assert_eq!(value, "synthetic fixture");
                    }
                });
            }
        });
        let queued = sources.source(&token).unwrap();
        let started = Arc::new(std::sync::Barrier::new(2));
        let resume = Arc::new(std::sync::Barrier::new(2));
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| {
                let source = sources.source(&token).unwrap();
                let start = Arc::clone(&started);
                let end = Arc::clone(&resume);
                tauri::async_runtime::block_on(source.read(move |_| {
                    start.wait();
                    end.wait();
                    Ok("stale result")
                }))
            });
            started.wait();
            sources.close(&token);
            resume.wait();
            assert!(reader.join().unwrap().is_err());
        });
        assert!(sources.source(&token).is_err());
        assert!(tauri::async_runtime::block_on(queued.read::<()>(|_| panic!("closed"))).is_err());
        drop(queued);
        assert_eq!(hash(&mut File::open(&path).unwrap()).unwrap(), expected);
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn same_names_and_sizes_do_not_authenticate_another_sources_content() {
        let (left, right) = (fixture("one"), fixture("two"));
        let expected = hash(&mut File::open(&left).unwrap()).unwrap();
        assert!(bound_source(right.to_str().unwrap(), &expected).is_err());
        let bound = bound_source(left.to_str().unwrap(), &expected).unwrap();
        let zip = zip::ZipArchive::new(bound.try_clone().unwrap()).unwrap();
        assert!(crate::media::read_ai_image(zip, "posts/fixture.json", Some(0)).is_err());
        drop(bound);
        fs::remove_file(left).unwrap();
        fs::remove_file(right).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn verified_windows_source_cannot_be_modified_until_the_binding_is_closed() {
        let path = fixture("[]");
        let expected = hash(&mut File::open(&path).unwrap()).unwrap();
        let bound = bound_source(path.to_str().unwrap(), &expected).unwrap();
        assert!(OpenOptions::new().write(true).open(&path).is_err());
        assert!(fs::remove_file(&path).is_err());
        drop(bound);
        assert!(OpenOptions::new().write(true).open(&path).is_ok());
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn never_loads_a_corrupt_or_oversized_model() {
        let path = std::env::temp_dir().join(format!("offline-model-{}", uuid::Uuid::new_v4()));
        fs::write(&path, b"abc").unwrap();
        let model = Model {
            id: "fixture".into(),
            file: "unused".into(),
            directory: "unused".into(),
            bytes: 3,
            sha256: format!("{:x}", Sha256::digest(b"abc")),
        };
        assert_eq!(checked_model_bytes(&path, &model).unwrap(), b"abc");
        assert!(verified(&path, &model));
        fs::write(&path, b"xyz").unwrap();
        assert!(checked_model_bytes(&path, &model).is_err());
        assert!(!verified(&path, &model));
        fs::write(&path, b"abcd").unwrap();
        assert!(checked_model_bytes(&path, &model).is_err());
        assert!(!verified(&path, &model));
        fs::write(&path, b"ab").unwrap();
        assert!(checked_model_bytes(&path, &model).is_err());
        assert!(!verified(&path, &model));
        assert!(super::model("../outside").is_err());
        fs::remove_file(path).unwrap();
    }
}
