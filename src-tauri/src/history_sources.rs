//! Ephemeral, context-bound source leases. No archive paths or session tokens are persisted.
use super::*;
use crate::faces::{MediaSources, SharedInput, VerifiedSource};
use std::{collections::HashMap, io, sync::{Mutex, Weak}};

type Registry = Arc<Mutex<HashMap<String, Arc<Source>>>>;
#[derive(Clone, Default)]
pub struct HistorySources(Registry);
struct Bound { archive: ZipArchive<CheckedFile>, order: Vec<usize>, shared: Option<Weak<VerifiedSource>> }
const CLOSED: &str = "The ZIP connection closed during this import. Choose the original ZIP again.";
// Losing a shared connection must never look like damage or the end of the source.
fn while_connected<T>(shared: Option<&Weak<VerifiedSource>>, result: Result<T, String>) -> Result<T, String> {
    if shared.is_some_and(|s| s.upgrade().is_none_or(|source| source.check().is_err())) { return Err(CLOSED.into()); }
    result
}
struct Source {
    scope: Cursor,
    stop: Arc<AtomicBool>,
    retire: AtomicBool,
    busy: AtomicBool,
    bound: Mutex<Option<Bound>>,
}
enum Input { Own(File), Shared(SharedInput) }
struct CheckedFile { input: Input, stop: Arc<AtomicBool> }
impl Read for CheckedFile {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        // Interrupted would be retried by Read helpers, so cancellation is a terminal I/O error.
        check_stop(Some(&self.stop)).map_err(io::Error::other)?;
        match &mut self.input { Input::Own(file) => file.read(bytes), Input::Shared(zip) => zip.read(bytes) }
    }
}
impl Seek for CheckedFile {
    fn seek(&mut self, position: io::SeekFrom) -> io::Result<u64> {
        check_stop(Some(&self.stop)).map_err(io::Error::other)?;
        match &mut self.input { Input::Own(file) => file.seek(position), Input::Shared(zip) => zip.seek(position) }
    }
}

fn verify_hash<R: Read + Seek>(reader: &mut R, expected: &str, stop: &AtomicBool) -> Result<(), String> {
    reader.seek(io::SeekFrom::Start(0)).map_err(|_| "Could not seek the history source.")?;
    let mut digest = Sha256::new();
    let mut bytes = vec![0_u8; 1024 * 1024];
    loop {
        check_stop(Some(stop))?;
        let count = reader.read(&mut bytes).map_err(|_| "Could not hash the history source.")?;
        check_stop(Some(stop))?;
        if count == 0 { break; }
        digest.update(&bytes[..count]);
    }
    if format!("{:x}", digest.finalize()) != expected { return Err("This ZIP does not match the workspace's verified original.".into()); }
    reader.seek(io::SeekFrom::Start(0)).map_err(|_| "Could not rewind the history source.")?;
    Ok(())
}

struct Lease { source: Arc<Source>, registry: Registry, token: String }
impl Drop for Lease {
    fn drop(&mut self) {
        if std::thread::panicking() { self.source.retire.store(true, Ordering::SeqCst); }
        let mut map = self.registry.lock().unwrap_or_else(|error| error.into_inner());
        self.source.busy.store(false, Ordering::SeqCst);
        if self.source.retire.load(Ordering::SeqCst) || self.source.stop.load(Ordering::SeqCst) {
            self.source.bound.lock().unwrap_or_else(|error| error.into_inner()).take();
            map.remove(&self.token);
        }
    }
}
impl HistorySources {
    fn reserve(&self, owner: &str, epoch: &str, expected: &str) -> Result<String, String> {
        let scope = context(owner, epoch, expected, None)?;
        let mut map = self.0.lock().map_err(|_| "History source sessions are unavailable.")?;
        if map.len() >= 4 { return Err("Close another history source before opening one.".into()); }
        let token = uuid::Uuid::new_v4().to_string();
        map.insert(token.clone(), Arc::new(Source {scope, stop: Arc::new(AtomicBool::new(false)),
            retire: AtomicBool::new(false), busy: AtomicBool::new(false), bound: Mutex::new(None)}));
        Ok(token)
    }
    fn lookup(&self, token: &str, owner: &str, epoch: &str, expected: &str) -> Result<Lease, String> {
        let scope = context(owner, epoch, expected, None)?;
        let map = self.0.lock().map_err(|_| "History source sessions are unavailable.")?;
        let source = map.get(token).ok_or("This history source session is closed.")?;
        if source.scope.owner != scope.owner || source.scope.epoch != scope.epoch || source.scope.source_sha256 != scope.source_sha256 {
            return Err("This source session belongs to another workspace generation or ZIP.".into());
        }
        check_stop(Some(&source.stop))?;
        if source.retire.load(Ordering::SeqCst) || source.busy.swap(true, Ordering::SeqCst) {
            return Err("This history source is already working or closing.".into());
        }
        Ok(Lease {source: source.clone(), registry: self.0.clone(), token: token.into()})
    }
    fn cancel(&self, token: &str, owner: &str, epoch: &str, expected: &str) -> Result<(), String> {
        let mut map = self.0.lock().map_err(|_| "History source sessions are unavailable.")?;
        let Some(source) = map.get(token).cloned() else { return Ok(()); };
        if source.scope.owner != owner || source.scope.epoch != epoch || source.scope.source_sha256 != expected {
            return Err("Cannot close another workspace's source session.".into());
        }
        source.stop.store(true, Ordering::SeqCst);
        source.retire.store(true, Ordering::SeqCst);
        // Busy cancelled jobs retain their capacity slot until the worker drops its lease.
        if !source.busy.load(Ordering::SeqCst) {
            source.bound.lock().unwrap_or_else(|error| error.into_inner()).take();
            map.remove(token);
        }
        Ok(())
    }
}
impl Lease {
    fn open(self, path: &str, media: &MediaSources) -> Result<(), String> {
        #[cfg(not(windows))]
        let result = { let _ = (path, media); Err("Verified history source sessions currently require Windows locking.".into()) };
        #[cfg(windows)]
        let result = (|| {
            check_stop(Some(&self.source.stop))?;
            let mut bound = self.source.bound.lock().map_err(|_| "The history source is unavailable.")?;
            if bound.is_some() { return Err("This history source is already open.".into()); }
            let expected = &self.source.scope.source_sha256;
            let stop = self.source.stop.clone();
            // Opening can block for seconds, so prefer a connection that already verified this exact file.
            let (reader, shared) = if let Some((input, source)) = media.verified_input(path, expected) {
                (CheckedFile {input: Input::Shared(input), stop}, Some(source))
            } else {
                let file = crate::faces::open_locked(path)?;
                // A cancelled run must say so, not report that the ZIP is unreadable.
                check_stop(Some(&self.source.stop))?;
                if !file.metadata().map_err(|_| "Could not inspect the source ZIP.")?.is_file() { return Err("Choose a regular ZIP file.".into()); }
                let mut reader = CheckedFile {input: Input::Own(file), stop};
                verify_hash(&mut reader, expected, &self.source.stop)?;
                (reader, None)
            };
            let parsed = (|| -> Result<_, String> {
                let mut archive = ZipArchive::new(reader).map_err(|_| "The original ZIP is damaged.")?;
                if archive.len() > MAX_ENTRIES { return Err("This ZIP exceeds the 250,000-entry safety limit.".into()); }
                let order = balanced_text_order_checked(&mut archive, || check_stop(Some(&self.source.stop)))?;
                Ok((archive, order))
            })();
            check_stop(Some(&self.source.stop))?;
            let (archive, order) = while_connected(shared.as_ref(), parsed)?;
            *bound = Some(Bound {archive, order, shared});
            Ok(())
        })();
        if result.is_err() { self.source.retire.store(true, Ordering::SeqCst); }
        result
    }
    fn read(self, cursor: Cursor) -> Result<HistoryPage, String> {
        let result = (|| {
            check_stop(Some(&self.source.stop))?;
            let mut guard = self.source.bound.lock().map_err(|_| "The history source is unavailable.")?;
            let Bound {archive, order, shared} = guard.as_mut().ok_or("Open and verify this source before reading it.")?;
            let page = read_window(archive, order, cursor, Some(self.source.stop.clone()));
            check_stop(Some(&self.source.stop))?;
            let page = while_connected(shared.as_ref(), page)?;
            if page.next_cursor.is_none() { self.source.retire.store(true, Ordering::SeqCst); }
            Ok(page)
        })();
        if result.is_err() { self.source.retire.store(true, Ordering::SeqCst); }
        result
    }
}

#[tauri::command]
pub fn reserve_history_source(owner: String, epoch: String, expected: String, sources: tauri::State<'_, HistorySources>) -> Result<String, String> {
    sources.reserve(&owner, &epoch, &expected)
}
#[tauri::command]
pub async fn open_history_source(token: String, path: String, owner: String, epoch: String, expected: String,
    sources: tauri::State<'_, HistorySources>, media: tauri::State<'_, MediaSources>) -> Result<(), String> {
    let media = media.inner().clone();
    let lease = sources.lookup(&token, &owner, &epoch, &expected)?;
    tauri::async_runtime::spawn_blocking(move || lease.open(&path, &media)).await.map_err(|_| "History source verification was interrupted.")?
}
#[tauri::command]
pub async fn read_history_source(token: String, owner: String, epoch: String, expected: String, cursor: Option<String>,
    sources: tauri::State<'_, HistorySources>) -> Result<HistoryPage, String> {
    let cursor = context(&owner, &epoch, &expected, cursor.as_deref())?;
    let lease = sources.lookup(&token, &owner, &epoch, &expected)?;
    tauri::async_runtime::spawn_blocking(move || lease.read(cursor)).await.map_err(|_| "History source reading was interrupted.")?
}
#[tauri::command]
pub fn cancel_history_source(token: String, owner: String, epoch: String, expected: String,
    sources: tauri::State<'_, HistorySources>) -> Result<(), String> {
    sources.cancel(&token, &owner, &epoch, &expected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, io::{Cursor as Memory, Write}};
    const OWNER: &str = "fictional-source-owner";
    const EPOCH: &str = "12345678-1234-4234-8234-123456789abc";
    fn fixture(name: &str, records: usize) -> Vec<u8> {
        let body = serde_json::to_vec(&vec![serde_json::json!({"text":"Fictional source record"}); records]).unwrap();
        let mut zip = zip::ZipWriter::new(Memory::new(Vec::new()));
        zip.start_file(name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
        zip.write_all(&body).unwrap(); zip.finish().unwrap().into_inner()
    }
    #[test]
    fn cancelled_busy_leases_keep_the_capacity_bound_until_workers_exit() {
        let sources = HistorySources::default(); let expected = "a".repeat(64);
        let mut leases = Vec::new();
        for _ in 0..4 {
            let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
            leases.push(sources.lookup(&token, OWNER, EPOCH, &expected).unwrap());
            sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        }
        assert!(sources.reserve(OWNER, EPOCH, &expected).is_err());
        drop(leases); assert_eq!(sources.0.lock().unwrap().len(), 0);
        let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
    }
    #[test]
    fn tokens_are_context_bound_and_reject_overlapping_work() {
        let sources = HistorySources::default(); let expected = "a".repeat(64);
        let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
        assert!(sources.lookup(&token, "fictional-other", EPOCH, &expected).is_err());
        assert!(sources.lookup(&token, OWNER, EPOCH, &"b".repeat(64)).is_err());
        assert!(sources.cancel(&token, "fictional-other", EPOCH, &expected).is_err());
        let lease = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap();
        assert!(sources.lookup(&token, OWNER, EPOCH, &expected).is_err());
        drop(lease); sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
    }
    #[test]
    fn hashing_polls_cancellation_during_reads() {
        struct CancellingReader {inner: Memory<Vec<u8>>, stop: Arc<AtomicBool>, reads: usize}
        impl Read for CancellingReader {
            fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
                self.reads += 1; let count = self.inner.read(bytes)?;
                if self.reads == 2 { self.stop.store(true, Ordering::SeqCst); } Ok(count)
            }
        }
        impl Seek for CancellingReader {
            fn seek(&mut self, position: io::SeekFrom) -> io::Result<u64> { self.inner.seek(position) }
        }
        let stop = Arc::new(AtomicBool::new(false));
        let mut reader = CancellingReader {inner: Memory::new(vec![0; 4 * 1024 * 1024]), stop: stop.clone(), reads: 0};
        assert!(verify_hash(&mut reader, &"0".repeat(64), &stop).unwrap_err().contains("cancelled"));
        assert_eq!(reader.reads, 2);
    }
    #[test]
    fn directory_and_record_traversal_have_cancellation_checkpoints() {
        let bytes = fixture("posts/one.json", 1);
        let mut archive = ZipArchive::new(Memory::new(bytes)).unwrap();
        let checks = Cell::new(0);
        assert!(balanced_text_order_checked(&mut archive, || { checks.set(checks.get() + 1); Err("Fictional cancellation".into()) }).is_err());
        assert_eq!(checks.get(), 1);
        let cursor = context(OWNER, EPOCH, &"a".repeat(64), None).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let mut pager = Pager::new(&cursor, 0, "posts/one.json"); pager.stop = Some(stop.clone());
        pager.visit(0, None).unwrap(); stop.store(true, Ordering::SeqCst);
        assert!(pager.visit(1, None).unwrap_err().contains("cancelled"));
    }
    #[cfg(windows)]
    #[test]
    fn windows_verified_session_reuses_locked_source_and_retires_at_eof() {
        let bytes = fixture("posts/one.json", 501);
        let path = std::env::temp_dir().join(format!("offline-session-fictional-{}.zip", uuid::Uuid::new_v4()));
        std::fs::write(&path, &bytes).unwrap();
        let expected = format!("{:x}", Sha256::digest(&bytes)); let sources = HistorySources::default();
        let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
        sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), &MediaSources::default()).unwrap();
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_err());
        let first = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().read(context(OWNER, EPOCH, &expected, None).unwrap()).unwrap();
        assert_eq!(first.records.len(), 500); assert_eq!(sources.0.lock().unwrap().len(), 1);
        let next = context(OWNER, EPOCH, &expected, first.next_cursor.as_deref()).unwrap();
        let last = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().read(next).unwrap();
        assert_eq!(last.records.len(), 1); assert!(last.next_cursor.is_none()); assert_eq!(sources.0.lock().unwrap().len(), 0);
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok());
        assert_eq!(std::fs::read(&path).unwrap(), bytes); std::fs::remove_file(path).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_cancel_releases_idle_and_busy_source_handles() {
        for busy in [false, true] {
            let bytes = fixture("posts/one.json", 1);
            let path = std::env::temp_dir().join(format!("offline-cancel-fictional-{}.zip", uuid::Uuid::new_v4()));
            std::fs::write(&path, &bytes).unwrap();
            let expected = format!("{:x}", Sha256::digest(&bytes)); let sources = HistorySources::default();
            let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
            sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), &MediaSources::default()).unwrap();
            let lease = busy.then(|| sources.lookup(&token, OWNER, EPOCH, &expected).unwrap());
            sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
            if let Some(lease) = lease {
                assert_eq!(sources.0.lock().unwrap().len(), 1);
                assert!(std::fs::OpenOptions::new().write(true).open(&path).is_err());
                assert!(lease.read(context(OWNER, EPOCH, &expected, None).unwrap()).is_err());
            }
            assert_eq!(sources.0.lock().unwrap().len(), 0);
            assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
        }
    }
    #[cfg(windows)]
    fn saved(bytes: &[u8]) -> (std::path::PathBuf, String) {
        let path = std::env::temp_dir().join(format!("offline-shared-fictional-{}.zip", uuid::Uuid::new_v4()));
        std::fs::write(&path, bytes).unwrap();
        (path, format!("{:x}", Sha256::digest(bytes)))
    }
    #[cfg(windows)]
    fn started(sources: &HistorySources, media: &MediaSources, path: &str, expected: &str) -> Result<String, String> {
        let token = sources.reserve(OWNER, EPOCH, expected)?;
        sources.lookup(&token, OWNER, EPOCH, expected)?.open(path, media).map(|_| token)
    }
    #[cfg(windows)]
    fn page(sources: &HistorySources, token: &str, expected: &str, cursor: Option<&str>) -> Result<HistoryPage, String> {
        sources.lookup(token, OWNER, EPOCH, expected)?.read(context(OWNER, EPOCH, expected, cursor)?)
    }
    #[cfg(windows)]
    #[test]
    fn windows_history_shares_an_import_connection_without_opening_again() {
        use crate::faces::{import_for_test, probe};
        let (path, expected) = saved(&fixture("posts/one.json", 501));
        let name = path.to_str().unwrap();
        let (media, sources) = (MediaSources::default(), HistorySources::default());
        let connection = import_for_test(&media, &Default::default(), name).unwrap();
        let source = media.source(&connection).unwrap();
        let busy = AtomicBool::new(true);
        let pages = |media: &MediaSources| {
            let token = started(&sources, media, name, &expected).unwrap();
            let first = page(&sources, &token, &expected, None).unwrap();
            let last = page(&sources, &token, &expected, first.next_cursor.as_deref()).unwrap();
            assert_eq!((first.records.len(), last.records.len()), (500, 1));
            serde_json::to_value([first, last]).unwrap()
        };
        // Gallery reads keep moving the shared file position while history reads.
        let shared = std::thread::scope(|scope| {
            scope.spawn(|| while busy.load(Ordering::SeqCst) {
                tauri::async_runtime::block_on(source.read(|file| {
                    file.seek(io::SeekFrom::Start(17)).map_err(|e| e.to_string())?;
                    crate::faces::open_verified_zip(file).map(|zip| assert_eq!(zip.len(), 1))
                })).unwrap();
            });
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| pages(&media)));
            busy.store(false, Ordering::SeqCst);
            result.unwrap()
        });
        assert_eq!(probe::opens(name), 1);
        assert_eq!(sources.0.lock().unwrap().len(), 0);
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_err());
        assert_eq!(shared, pages(&MediaSources::default()), "sharing must not change the records");
        assert_eq!(probe::opens(name), 2);
        drop(source); media.close(&connection);
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_history_opens_and_hashes_again_unless_the_connection_matches_exactly() {
        use crate::faces::{connect_source, probe};
        let bytes = fixture("posts/one.json", 1);
        let ((path, expected), (copy, _)) = (saved(&bytes), saved(&bytes));
        let (name, other) = (path.to_str().unwrap(), copy.to_str().unwrap());
        let (media, sources) = (MediaSources::default(), HistorySources::default());
        let connection = connect_source(&media, media.generation(), None, name, &expected).unwrap();
        assert_eq!((probe::opens(name), probe::opens(other)), (1, 0));
        // Same bytes at another path.
        let token = started(&sources, &media, other, &expected).unwrap();
        assert_eq!(probe::opens(other), 1);
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        // Same path, another expected fingerprint: the full hash rejects it.
        assert!(started(&sources, &media, name, &"0".repeat(64)).unwrap_err().contains("does not match"));
        assert_eq!(probe::opens(name), 2);
        // A closed connection.
        media.close(&connection);
        let token = started(&sources, &media, name, &expected).unwrap();
        assert_eq!(probe::opens(name), 3);
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        // A live handle that was never recorded as hashed.
        media.register(File::open(&path).unwrap(), media.generation()).unwrap();
        let token = started(&sources, &media, name, &expected).unwrap();
        assert_eq!(probe::opens(name), 4);
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        media.reset();
        assert_eq!(sources.0.lock().unwrap().len(), 0);
        for path in [path, copy] { std::fs::remove_file(path).unwrap(); }
    }
    #[cfg(windows)]
    #[test]
    fn windows_lock_close_and_reload_end_shared_history_with_a_clear_error() {
        use crate::faces::connect_source;
        for ending in ["lock", "close", "reload", "close while waiting"] {
            let (path, expected) = saved(&fixture("posts/one.json", 501));
            let (media, sources) = (MediaSources::default(), HistorySources::default());
            let connection = connect_source(&media, media.generation(), None, path.to_str().unwrap(), &expected).unwrap();
            let token = started(&sources, &media, path.to_str().unwrap(), &expected).unwrap();
            let first = page(&sources, &token, &expected, None).unwrap();
            let next = first.next_cursor.as_deref();
            let result = match ending {
                "lock" => {
                    // The app stops the import and drops the connection together.
                    let lease = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap();
                    sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
                    media.close(&connection);
                    lease.read(context(OWNER, EPOCH, &expected, next).unwrap())
                }
                "close" => { media.close(&connection); page(&sources, &token, &expected, next) }
                "reload" => { media.reset(); page(&sources, &token, &expected, next) }
                _ => {
                    let source = media.source(&connection).unwrap();
                    let (entered, holding) = std::sync::mpsc::channel();
                    let (resume, release) = std::sync::mpsc::channel::<()>();
                    std::thread::scope(|scope| {
                        scope.spawn(|| tauri::async_runtime::block_on(source.read(move |_| {
                            entered.send(()).unwrap();
                            let _ = release.recv_timeout(crate::faces::probe::LIMIT);
                            Ok(())
                        })));
                        holding.recv().unwrap();
                        let reader = scope.spawn(|| page(&sources, &token, &expected, next));
                        media.close(&connection);
                        resume.send(()).unwrap();
                        reader.join().unwrap()
                    })
                }
            };
            let error = result.err().expect("no page may be returned after the connection ends");
            if ending == "lock" { assert!(error.contains("cancelled")); } else { assert_eq!(error, CLOSED, "{ending}"); }
            assert_eq!(sources.0.lock().unwrap().len(), 0);
            assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
        }
    }
    #[cfg(windows)]
    #[test]
    fn windows_cancelling_a_slow_history_open_returns_at_once_and_releases_later() {
        let (path, expected) = saved(&fixture("posts/one.json", 1));
        let name = path.to_str().unwrap(); let sources = HistorySources::default();
        let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
        let lease = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap();
        let (entered, resume) = crate::faces::probe::hold_next(name);
        std::thread::scope(|scope| {
            let resume = resume;
            let worker = scope.spawn(|| lease.open(name, &MediaSources::default()));
            entered.recv_timeout(crate::faces::probe::LIMIT).unwrap();
            sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
            // The blocked worker keeps its slot until Windows returns.
            assert_eq!(sources.0.lock().unwrap().len(), 1);
            resume.send(()).unwrap();
            assert!(worker.join().unwrap().unwrap_err().contains("cancelled"));
        });
        assert_eq!(sources.0.lock().unwrap().len(), 0);
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_failed_verification_and_unsafe_zip_release_reservations() {
        for unsafe_path in [false, true] {
            let bytes = fixture(if unsafe_path {"../private.json"} else {"posts/one.json"}, 1);
            let path = std::env::temp_dir().join(format!("offline-reject-fictional-{}.zip", uuid::Uuid::new_v4()));
            std::fs::write(&path, &bytes).unwrap();
            let expected = if unsafe_path {format!("{:x}", Sha256::digest(&bytes))} else {"0".repeat(64)};
            let sources = HistorySources::default(); let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
            assert!(sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), &MediaSources::default()).is_err());
            assert_eq!(sources.0.lock().unwrap().len(), 0);
            assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
        }
    }
}
