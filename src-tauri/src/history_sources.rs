//! Ephemeral, context-bound source leases. No archive paths or session tokens are persisted.
use super::*;
use std::{collections::HashMap, io, sync::Mutex};

type Registry = Arc<Mutex<HashMap<String, Arc<Source>>>>;
#[derive(Clone, Default)]
pub struct HistorySources(Registry);
type Connection = std::sync::Weak<crate::faces::VerifiedSource>;
struct Bound {
    archive: ZipArchive<crate::faces::zip_input::ZipInput<CheckedFile>>,
    order: Vec<usize>,
    connection: Option<Connection>,
}

fn active(connection: &Connection) -> Result<Arc<crate::faces::VerifiedSource>, String> {
    let source = connection.upgrade().ok_or("The verified ZIP connection is closed.")?;
    source.check()?;
    Ok(source)
}
struct Source {
    scope: Cursor,
    stop: Arc<AtomicBool>,
    retire: AtomicBool,
    busy: AtomicBool,
    bound: Mutex<Option<Bound>>,
}
// A history session never extends a media connection's lifetime. All shared
// reads use an explicit offset under the same lock as video and gallery reads.
enum Input {
    Original(File),
    Connected { source: Connection, offset: u64, length: u64 },
}
struct CheckedFile { file: Input, stop: Arc<AtomicBool> }
impl Read for CheckedFile {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        // Interrupted would be retried by Read helpers, so cancellation is a terminal I/O error.
        check_stop(Some(&self.stop)).map_err(io::Error::other)?;
        match &mut self.file {
            Input::Original(file) => file.read(bytes),
            Input::Connected { source, offset, .. } => {
                let file = active(source).map_err(io::Error::other)?;
                let n = file.read_at(*offset, bytes)?;
                *offset += n as u64;
                Ok(n)
            }
        }
    }
}
impl Seek for CheckedFile {
    fn seek(&mut self, position: io::SeekFrom) -> io::Result<u64> {
        check_stop(Some(&self.stop)).map_err(io::Error::other)?;
        match &mut self.file {
            Input::Original(file) => file.seek(position),
            Input::Connected { offset, length, .. } => {
                *offset = match position {
                    io::SeekFrom::Start(n) => Some(n),
                    io::SeekFrom::Current(n) => offset.checked_add_signed(n),
                    io::SeekFrom::End(n) => length.checked_add_signed(n),
                }.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid history seek"))?;
                Ok(*offset)
            }
        }
    }
}

fn verify_hash<R: Read + Seek>(reader: &mut R, length: u64, expected: &str, stop: &AtomicBool) -> Result<(), String> {
    reader.seek(io::SeekFrom::Start(0)).map_err(|_| "Could not seek the history source.")?;
    let actual = crate::faces::hash_reader(reader, length, |_, _| check_stop(Some(stop)))?;
    check_stop(Some(stop))?;
    if actual != expected { return Err("This ZIP does not match the workspace's verified original.".into()); }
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
    fn open(self, path: &str, connection: Option<Connection>) -> Result<(), String> {
        #[cfg(not(windows))]
        let result = { let _ = path; Err("Verified history source sessions currently require Windows locking.".into()) };
        #[cfg(windows)]
        let result = (|| {
            check_stop(Some(&self.source.stop))?;
            let mut bound = self.source.bound.lock().map_err(|_| "The history source is unavailable.")?;
            if bound.is_some() { return Err("This history source is already open.".into()); }
            let (file, length) = if let Some(source) = &connection {
                if !path.is_empty() { return Err("Choose only one history source.".into()); }
                let length = active(source)?.source_length()?;
                (Input::Connected {source: source.clone(), offset: 0, length}, length)
            } else {
                let file = crate::faces::open_locked(path)?;
                let meta = file.metadata().map_err(|_| "Could not inspect the source ZIP.")?;
                if !meta.is_file() { return Err("Choose a regular ZIP file.".into()); }
                (Input::Original(file), meta.len())
            };
            let mut reader = CheckedFile {file, stop: self.source.stop.clone()};
            verify_hash(&mut reader, length, &self.source.scope.source_sha256, &self.source.stop)?;
            let input = crate::faces::zip_input::ZipInput::new(reader, length);
            let mut archive = ZipArchive::new(input).map_err(|_| "The original ZIP is damaged.")?;
            if archive.len() > MAX_ENTRIES { return Err("This ZIP exceeds the 250,000-entry safety limit.".into()); }
            let order = balanced_text_order_checked(&mut archive, || check_stop(Some(&self.source.stop)))?;
            check_stop(Some(&self.source.stop))?;
            if let Some(source) = &connection { active(source)?; }
            *bound = Some(Bound {archive, order, connection});
            Ok(())
        })();
        if result.is_err() { self.source.retire.store(true, Ordering::SeqCst); }
        result
    }
    fn read(self, cursor: Cursor) -> Result<HistoryPage, String> {
        let result = (|| {
            check_stop(Some(&self.source.stop))?;
            let mut guard = self.source.bound.lock().map_err(|_| "The history source is unavailable.")?;
            let Bound {archive, order, connection} = guard.as_mut().ok_or("Open and verify this source before reading it.")?;
            // Even a page served entirely from read-ahead must honor revocation.
            if let Some(source) = &connection { active(source)?; }
            let page = read_window(archive, order, cursor, Some(self.source.stop.clone()))?;
            check_stop(Some(&self.source.stop))?;
            if let Some(source) = &connection { active(source)?; }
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
    media_token: Option<String>, media: tauri::State<'_, crate::faces::MediaSources>,
    sources: tauri::State<'_, HistorySources>) -> Result<(), String> {
    let connection = media_token.map(|id| media.source(&id).map(|source| Arc::downgrade(&source))).transpose()?;
    let lease = sources.lookup(&token, &owner, &epoch, &expected)?;
    tauri::async_runtime::spawn_blocking(move || lease.open(&path, connection)).await.map_err(|_| "History source verification was interrupted.")?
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
        assert!(verify_hash(&mut reader, 4 * 1024 * 1024, &"0".repeat(64), &stop).unwrap_err().contains("cancelled"));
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
    #[ignore = "manual Windows comparison, creates a 640 MB synthetic ZIP"]
    fn compare_connected_history_open() {
        use std::time::Instant;
        struct Fixture(std::path::PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); }
        }
        let name = std::env::temp_dir().join(format!("offline-timing-{}.zip", uuid::Uuid::new_v4()));
        let out = File::create_new(&name).unwrap();
        let path = Fixture(name);
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let mut zip = zip::ZipWriter::new(io::BufWriter::new(out));
        zip.start_file("posts/one.json", options).unwrap();
        zip.write_all(br#"[{"text":"Fictional timing entry"}]"#).unwrap();
        for i in 0..200_000 {
            zip.start_file(format!("photos/{i}/photo.jpg"), options).unwrap();
            zip.write_all(&[42; 3072]).unwrap();
        }
        zip.finish().unwrap().flush().unwrap();
        let original = path.0.to_str().unwrap();
        let mut file = crate::faces::open_locked(original).unwrap();
        let size = file.metadata().unwrap().len();
        let expected = crate::faces::hash_reader(&mut file, size, |_, _| Ok(())).unwrap();
        let media = crate::faces::MediaSources::default();
        let id = media.register(file, media.generation()).unwrap();
        let sources = HistorySources::default();
        for connected in [true, false, false, true] {
            let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
            let lease = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap();
            let start = Instant::now();
            if connected {
                lease.open("", Some(Arc::downgrade(&media.source(&id).unwrap()))).unwrap();
            } else {
                lease.open(original, None).unwrap();
            }
            let elapsed = start.elapsed().as_millis();
            let page = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap()
                .read(context(OWNER, EPOCH, &expected, None).unwrap()).unwrap();
            assert_eq!(page.records.len(), 1);
            sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
            eprintln!("History prepare bytes={size} connected={connected} ms={elapsed}");
        }
    }
    #[cfg(windows)]
    #[test]
    fn connected_history_rechecks_hash_and_respects_media_revocation() {
        let bytes = fixture("posts/one.json", 501);
        let expected = format!("{:x}", Sha256::digest(&bytes));
        let path = std::env::temp_dir().join(format!("offline-connected-{}.zip", uuid::Uuid::new_v4()));
        std::fs::write(&path, &bytes).unwrap();
        let media = crate::faces::MediaSources::default();
        let file = crate::faces::open_locked(path.to_str().unwrap()).unwrap();
        let id = media.register(file, media.generation()).unwrap();
        let connection = Arc::downgrade(&media.source(&id).unwrap());
        let sources = HistorySources::default();
        let start = |hash: &str| {
            let token = sources.reserve(OWNER, EPOCH, hash).unwrap();
            let lease = sources.lookup(&token, OWNER, EPOCH, hash).unwrap();
            lease.open("", Some(connection.clone())).map(|_| token)
        };
        assert!(start(&"0".repeat(64)).unwrap_err().contains("does not match"));
        let token = start(&expected).unwrap();
        let first = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap()
            .read(context(OWNER, EPOCH, &expected, None).unwrap()).unwrap();
        assert_eq!(first.records.len(), 500);
        let next = context(OWNER, EPOCH, &expected, first.next_cursor.as_deref()).unwrap();
        sources.cancel(&token, OWNER, EPOCH, &expected).unwrap();
        // Resume on the same handle after an unrelated media seek.
        let token = start(&expected).unwrap();
        let mut header = [0; 2];
        media.source(&id).unwrap().read_at(0, &mut header).unwrap();
        assert_eq!(&header, b"PK");
        let last = sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().read(next).unwrap();
        assert_eq!(last.records.len(), 1);
        let token = start(&expected).unwrap();
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_err());
        media.reset();
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok());
        assert!(sources.lookup(&token, OWNER, EPOCH, &expected).unwrap()
            .read(context(OWNER, EPOCH, &expected, None).unwrap()).is_err());
        assert!(sources.0.lock().unwrap().is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        std::fs::remove_file(path).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_verified_session_reuses_locked_source_and_retires_at_eof() {
        let bytes = fixture("posts/one.json", 501);
        let path = std::env::temp_dir().join(format!("offline-session-fictional-{}.zip", uuid::Uuid::new_v4()));
        std::fs::write(&path, &bytes).unwrap();
        let expected = format!("{:x}", Sha256::digest(&bytes)); let sources = HistorySources::default();
        let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
        sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), None).unwrap();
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
            sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), None).unwrap();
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
    #[test]
    fn windows_failed_verification_and_unsafe_zip_release_reservations() {
        for unsafe_path in [false, true] {
            let bytes = fixture(if unsafe_path {"../private.json"} else {"posts/one.json"}, 1);
            let path = std::env::temp_dir().join(format!("offline-reject-fictional-{}.zip", uuid::Uuid::new_v4()));
            std::fs::write(&path, &bytes).unwrap();
            let expected = if unsafe_path {format!("{:x}", Sha256::digest(&bytes))} else {"0".repeat(64)};
            let sources = HistorySources::default(); let token = sources.reserve(OWNER, EPOCH, &expected).unwrap();
            assert!(sources.lookup(&token, OWNER, EPOCH, &expected).unwrap().open(path.to_str().unwrap(), None).is_err());
            assert_eq!(sources.0.lock().unwrap().len(), 0);
            assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok()); std::fs::remove_file(path).unwrap();
        }
    }
}
