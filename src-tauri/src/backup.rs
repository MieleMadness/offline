//! Portable encrypted preview backup. Never writes decrypted social records or an original ZIP.
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BACKUP_BYTES: u64 = 128 * 1024 * 1024;

fn checked_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || !path.extension().and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("offlinevault"))
        || !path.parent().is_some_and(Path::is_dir)
    {
        return Err("Select a local .offlinevault file in an existing folder.".into());
    }
    Ok(())
}

#[cfg(windows)]
fn available_bytes(directory: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(directory: *const u16, available: *mut u64,
            total: *mut u64, free: *mut u64) -> i32;
    }
    let mut name: Vec<u16> = directory.as_os_str().encode_wide().collect();
    if name.contains(&0) { return None; }
    name.push(0);
    let mut available = 0;
    // SAFETY: the NUL-terminated directory and writable u64 live through
    // this synchronous call. The two unused outputs are optional.
    let ok = unsafe {
        GetDiskFreeSpaceExW(name.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut())
    };
    (ok != 0).then_some(available)
}

#[tauri::command]
pub fn backup_free_bytes(app: tauri::AppHandle, path: Option<String>) -> Option<u64> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let directory = match path {
            Some(file) => {
                let target = Path::new(&file);
                checked_path(target).ok()?;
                target.parent()?.to_owned()
            }
            None => app.path().app_local_data_dir().ok()?,
        };
        available_bytes(&directory)
    }
    #[cfg(not(windows))]
    { let _ = (app, path); None }
}

fn read_backup(path: &Path) -> Result<String, String> {
    checked_path(path)?;
    let input = File::open(path).map_err(|_| "The backup file could not be opened.".to_string())?;
    if input.metadata().map_err(|_| "Cannot inspect this backup.".to_string())?.len() > MAX_BACKUP_BYTES {
        return Err("This backup exceeds the 128 MiB safety limit.".into());
    }
    let mut contents = Vec::new();
    input.take(MAX_BACKUP_BYTES + 1).read_to_end(&mut contents)
        .map_err(|_| "The backup file could not be read.".to_string())?;
    if contents.len() as u64 > MAX_BACKUP_BYTES {
        return Err("This backup exceeds the 128 MiB safety limit.".into());
    }
    String::from_utf8(contents).map_err(|_| "The backup must be valid UTF-8.".to_string())
}

fn unique_temporary_path(destination: &Path, attempt: u32) -> Result<PathBuf, String> {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH)
        .map_err(|_| "The computer clock is unavailable.".to_string())?.as_nanos();
    let basename = destination.file_name().and_then(|s| s.to_str()).unwrap_or("backup");
    Ok(destination.with_file_name(format!(".{basename}.{}.{}.{}.tmp", std::process::id(), elapsed, attempt)))
}

fn write_backup(path: &Path, contents: &str) -> Result<(), String> {
    publish_backup(path, contents, |file, bytes| {
        file.write_all(bytes)
    })
}

fn publish_backup(
    path: &Path,
    contents: &str,
    write_and_flush: impl FnOnce(&mut File, &[u8]) -> std::io::Result<()>,
) -> Result<(), String> {
    checked_path(path)?;
    if contents.is_empty() || contents.len() as u64 > MAX_BACKUP_BYTES {
        return Err("Encrypted backup data is empty or exceeds 128 MiB.".into());
    }
    let mut pending = PendingFile::create(path)?;
    write_and_flush(pending.file.as_mut().unwrap(), contents.as_bytes()).map_err(storage_error)?;
    pending.publish(path)
}

// Bound the JSON bridge independently of the on-disk limit. One transfer
// owns at most one encrypted file. Do not publish anything until the caller
// commits the exact advertised byte count. Reload/cancellation discard it.
const MAX_CHUNK: usize = 2 * 1024 * 1024;

const STREAM_LIMIT: usize = 528 * 1024 * 1024;
const PREFIX: &[u8] = b"OFFLINE6 ";

struct PendingFile {
    path: PathBuf,
    file: Option<File>,
}

// Arm deletion on the handle before writing any data. Windows closes the
// handle even when process termination skips Drop. Disarm only after flush.
#[cfg(windows)]
fn discard_on_close(file: &File, discard: bool) -> std::io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "kernel32")]
    extern "system" {
        fn SetFileInformationByHandle(handle: *mut std::ffi::c_void, class: i32,
            info: *const u32, size: u32) -> i32;
    }
    const FILE_DISPOSITION_INFO: i32 = 4;
    let delete = u32::from(discard);
    // SAFETY: the handle is borrowed for this synchronous call and the
    // FILE_DISPOSITION_INFO structure consists of a single Windows BOOL.
    let ok = unsafe {
        SetFileInformationByHandle(file.as_raw_handle(), FILE_DISPOSITION_INFO,
            &delete, std::mem::size_of_val(&delete) as u32)
    };
    if ok == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
}

impl PendingFile {
    fn create(destination: &Path) -> Result<Self, String> {
        if destination.exists() { return Err("A backup already exists at this location. Choose a new filename.".into()); }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // GENERIC_WRITE | DELETE, exclusive until publication.
            options.access_mode(0x4000_0000 | 0x0001_0000).share_mode(0);
        }
        for attempt in 0..5 {
            let path = unique_temporary_path(destination, attempt)?;
            let file = match options.open(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(publication_error(error, "Cannot create a backup in the selected folder.")),
            };
            let pending = Self {path, file: Some(file)};
            #[cfg(windows)]
            discard_on_close(pending.file.as_ref().unwrap(), true)
                .map_err(|e| publication_error(e, "Cannot protect the temporary backup. Choose another drive."))?;
            return Ok(pending);
        }
        Err("Could not reserve a temporary backup filename.".into())
    }

    fn publish(mut self, destination: &Path) -> Result<(), String> {
        let file = self.file.take().ok_or("The backup transfer failed.")?;
        file.sync_all().map_err(storage_error)?;
        #[cfg(windows)]
        discard_on_close(&file, false).map_err(storage_error)?;
        drop(file);
        fs::hard_link(&self.path, destination)
            .map_err(|e| publication_error(e, "Could not safely finalize backup. Check filesystem support or choose a new filename."))
    }
}

impl Drop for PendingFile {
    fn drop(&mut self) {
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}

fn storage_error(error: std::io::Error) -> String {
    publication_error(error, "Could not write and flush the backup. Check disk space and try again.")
}

fn publication_error(error: std::io::Error, fallback: &str) -> String {
    match error.kind() {
        std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded =>
            "Storage is full. Free space or choose another drive, then save the backup again.".into(),
        _ => fallback.into(),
    }
}

enum Stream {
    Read(BufReader<File>),
    Write(PendingFile),
}

struct Transfer {
    stream: Option<Stream>,
    token: String,
    destination: Option<PathBuf>,
    bytes: String,
    size: usize,
    offset: usize,
}

impl Transfer {
    fn new(path: &Path, size: Option<usize>) -> Result<Self, String> {
        checked_path(path)?;
        let mut stream = None;
        let (bytes, destination, size) = if let Some(size) = size {
            if size == 0 || size as u64 > MAX_BACKUP_BYTES {
                return Err("Encrypted backup data is empty or exceeds 128 MiB.".into());
            }
            if path.exists() { return Err("A backup already exists at this location. Choose a new filename.".into()); }
            (String::with_capacity(size), Some(path.to_owned()), size)
        } else {
            let file = File::open(path).map_err(|_| "The backup file could not be opened.")?;
            let len = file.metadata().map_err(|_| "Cannot inspect this backup.")?.len();
            if len > STREAM_LIMIT as u64 { return Err("This backup exceeds the 528 MiB safety limit.".into()); }
            let mut reader = BufReader::new(file);
            if reader.fill_buf().map_err(|_| "Cannot read this backup.")?.starts_with(PREFIX) {
                stream = Some(Stream::Read(reader));
                (String::new(), None, len as usize)
            } else {
                let data = read_backup(path)?;
                let size = data.len();
                (data, None, size)
            }
        };
        Ok(Self {stream, token: uuid::Uuid::new_v4().to_string(), destination, bytes, size, offset: 0})
    }

    fn writer(path: &Path) -> Result<Self, String> {
        checked_path(path)?;
        Ok(Self {stream: Some(Stream::Write(PendingFile::create(path)?)),
            token: uuid::Uuid::new_v4().to_string(), destination: Some(path.into()),
            bytes: String::new(), size: STREAM_LIMIT, offset: 0})
    }

    fn advance(&mut self, offset: usize, chunk: Option<String>) -> Result<(usize, String), String> {
        if offset != self.offset || offset >= self.size {
            return Err("The backup transfer position changed.".into());
        }
        if let Some(stream) = self.stream.as_mut() {
            let data = match stream {
                Stream::Read(input) => {
                    if chunk.is_some() { return Err("The selected backup is read-only.".into()); }
                    let mut line = Vec::new();
                    input.take(MAX_CHUNK as u64).read_until(b'\n', &mut line)
                        .map_err(|_| "Could not read a backup part.")?;
                    if !line.ends_with(b"\n") || line.len() > self.size - offset {
                        return Err("The backup part is truncated or too long.".into());
                    }
                    self.offset += line.len();
                    String::from_utf8(line).map_err(|_| "Invalid backup encoding.")?
                }
                Stream::Write(pending) => {
                    let part = chunk.ok_or("Missing backup part.")?;
                    if part.len() > MAX_CHUNK || part.len() > self.size - offset || !part.ends_with('\n')
                        || (offset == 0 && !part.as_bytes().starts_with(PREFIX)) {
                        return Err("Invalid backup part.".into());
                    }
                    let file = pending.file.as_mut().ok_or("The backup transfer failed.")?;
                    if let Err(error) = file.write_all(part.as_bytes()) {
                        pending.file.take();
                        return Err(storage_error(error));
                    }
                    self.offset += part.len();
                    String::new()
                }
            };
            return Ok((self.offset, data));
        }
        if self.destination.is_some() {
            let part = chunk.ok_or("Missing backup data.")?;
            if part.is_empty() || part.len() > MAX_CHUNK || part.len() > self.size - offset {
                return Err("Invalid backup chunk length.".into());
            }
            self.bytes.push_str(&part);
            self.offset = self.bytes.len();
            Ok((self.offset, String::new()))
        } else {
            if chunk.is_some() { return Err("The selected backup is read-only.".into()); }
            let mut end = (offset + MAX_CHUNK).min(self.size);
            while !self.bytes.is_char_boundary(end) { end -= 1; }
            self.offset = end;
            Ok((end, self.bytes[offset..end].to_owned()))
        }
    }

    fn finish(self) -> Result<(), String> {
        match self.stream {
            Some(Stream::Write(pending)) => {
                if self.offset == 0 { return Err("The backup transfer is incomplete.".into()); }
                return pending.publish(self.destination.as_deref().ok_or("Missing backup destination.")?);
            }
            Some(Stream::Read(mut input)) => {
                if !input.fill_buf().map_err(|_| "Cannot verify backup length.")?.is_empty() {
                    return Err("The backup changed during recovery.".into());
                }
            }
            None => {}
        }
        if self.offset != self.size { return Err("The backup transfer is incomplete.".into()); }
        if let Some(path) = self.destination { write_backup(&path, &self.bytes)?; }
        Ok(())
    }
}

#[derive(Default)]
pub struct BackupTransfers(std::sync::Mutex<Option<Transfer>>);

impl BackupTransfers {
    pub fn reset(&self) {
        if let Ok(mut slot) = self.0.lock() { *slot = None; }
    }
}

#[tauri::command]
pub fn start_backup_transfer(state: tauri::State<'_, BackupTransfers>, path: String, size: Option<usize>, stream: Option<bool>)
    -> Result<(String, usize, bool), String>
{
    let mut slot = state.0.lock().map_err(|_| "Cannot access backup transfer.")?;
    if slot.is_some() { return Err("Finish the previous backup transfer first.".into()); }
    let transfer = if stream == Some(true) {
        Transfer::writer(Path::new(&path))?
    } else {
        Transfer::new(Path::new(&path), size)?
    };
    let result = (transfer.token.clone(), transfer.size, transfer.stream.is_some());
    *slot = Some(transfer);
    Ok(result)
}

#[tauri::command]
pub fn transfer_backup_chunk(state: tauri::State<'_, BackupTransfers>, token: String, offset: usize, chunk: Option<String>)
    -> Result<(usize, String), String>
{
    let mut slot = state.0.lock().map_err(|_| "Cannot access backup transfer.")?;
    slot.as_mut().filter(|t| t.token == token).ok_or("This backup transfer expired.")?.advance(offset, chunk)
}

#[tauri::command]
pub fn end_backup_transfer(state: tauri::State<'_, BackupTransfers>, token: String, commit: bool, length: Option<usize>) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|_| "Cannot access backup transfer.")?;
    if !slot.as_ref().is_some_and(|t| t.token == token) { return Err("This backup transfer expired.".into()); }
    let transfer = slot.take().ok_or("This backup transfer expired.")?;
    if commit {
        if transfer.stream.is_some() && length != Some(transfer.offset) {
            return Err("The backup transfer is incomplete.".into());
        }
        transfer.finish()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn reports_space_for_an_existing_destination_without_creating_anything() {
        let path = test_file("capacity");
        assert!(available_bytes(path.parent().unwrap()).is_some());
        assert!(!path.exists());
        assert!(available_bytes(&path).is_none());
    }

    fn test_file(suffix: &str) -> PathBuf {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("offline-synthetic-{unique}-{suffix}.offlinevault"))
    }

    #[cfg(windows)]
    #[test]
    fn process_exit_discards_incomplete_backup_and_allows_retry() {
        const CHILD: &str = "OFFLINE_EXIT_TEST_ID";
        if let Ok(id) = std::env::var(CHILD) {
            let folder = std::env::temp_dir().join(format!("offline-exit-{}", uuid::Uuid::parse_str(&id).unwrap()));
            let path = folder.join("fictional.offlinevault");
            let mut writer = Transfer::writer(&path).unwrap();
            writer.advance(0, Some("OFFLINE6 fictional\n".into())).unwrap();
            for _ in 0..24 {
                writer.advance(writer.offset, Some("x".repeat(1024 * 1024 - 1) + "\n")).unwrap();
            }
            assert!(!path.exists());
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
            std::process::exit(73); // intentionally skip Drop
        }
        let id = uuid::Uuid::new_v4();
        let folder = std::env::temp_dir().join(format!("offline-exit-{id}"));
        fs::create_dir(&folder).unwrap();
        let prior = folder.join("existing.offlinevault");
        fs::write(&prior, "unchanged").unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "backup::tests::process_exit_discards_incomplete_backup_and_allows_retry"])
            .env(CHILD, id.to_string()).status().unwrap();
        assert_eq!(status.code(), Some(73));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert_eq!(read_backup(&prior).unwrap(), "unchanged");
        let path = folder.join("fictional.offlinevault");
        let mut retry = Transfer::writer(&path).unwrap();
        retry.advance(0, Some("OFFLINE6 retry\n".into())).unwrap();
        retry.finish().unwrap();
        assert_eq!(read_backup(&path).unwrap(), "OFFLINE6 retry\n");
        fs::remove_file(prior).unwrap();
        fs::remove_file(path).unwrap();
        fs::remove_dir(folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires the bounded GitHub-hosted NTFS test volume"]
    fn full_test_volume_rejects_stream_then_accepts_retry() {
        assert_eq!(std::env::var("RUNNER_ENVIRONMENT").unwrap(), "github-hosted");
        let root = PathBuf::from(std::env::var_os("OFFLINE_TEST_VOLUME").unwrap());
        let free = available_bytes(&root).unwrap();
        assert!((4 * 1024 * 1024..64 * 1024 * 1024).contains(&free));
        let folder = root.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&folder).unwrap();
        let path = folder.join("fictional.offlinevault");
        let mut writer = Transfer::writer(&path).unwrap();
        writer.advance(0, Some("OFFLINE6 fictional\n".into())).unwrap();
        let mut failure = None;
        // Fixed upper bound, independent of reported disk space.
        for _ in 0..65 {
            let part = "x".repeat(1024 * 1024 - 1) + "\n";
            if let Err(error) = writer.advance(writer.offset, Some(part)) {
                failure = Some(error);
                break;
            }
        }
        assert!(writer.offset > 1024 * 1024);
        eprintln!("NTFS write stopped after {} bytes, initially {free} free", writer.offset);
        assert!(failure.unwrap().contains("Storage is full"));
        assert!(writer.finish().is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        write_backup(&path, "retry").unwrap();
        assert_eq!(read_backup(&path).unwrap(), "retry");
        fs::remove_file(path).unwrap();
        fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn streamed_file_is_private_until_complete_and_cleans_up_on_cancel() {
        let folder = test_file("stream");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("test.offlinevault");
        let line = "OFFLINE6 fictional\n";
        {
            let mut writer = Transfer::writer(&path).unwrap();
            writer.advance(0, Some(line.into())).unwrap();
            assert!(!path.exists());
            assert!(writer.advance(0, Some("replay\n".into())).is_err());
        }
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        let mut writer = Transfer::writer(&path).unwrap();
        writer.advance(0, Some(line.into())).unwrap();
        writer.advance(line.len(), Some("body\n".into())).unwrap();
        writer.finish().unwrap();
        assert!(Transfer::writer(&path).is_err());
        let mut reader = Transfer::new(&path, None).unwrap();
        assert_eq!(reader.advance(0, None).unwrap().1, line);
        assert_eq!(reader.advance(line.len(), None).unwrap().1, "body\n");
        reader.finish().unwrap();
        fs::write(&path, "OFFLINE6 incomplete").unwrap();
        assert!(Transfer::new(&path, None).unwrap().advance(0, None).is_err());
        fs::remove_file(path).unwrap();
        fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn chunked_transfer_checks_positions_limits_and_complete_publication() {
        let path = test_file("chunks");
        assert!(Transfer::new(&path, Some(MAX_BACKUP_BYTES as usize + 1)).is_err());
        let mut interrupted = Transfer::new(&path, Some(7)).unwrap();
        assert!(interrupted.advance(1, Some("early".into())).is_err());
        assert!(interrupted.advance(0, Some("too many".into())).is_err());
        interrupted.advance(0, Some("a".into())).unwrap();
        assert!(interrupted.advance(0, Some("a".into())).is_err());
        assert!(interrupted.finish().is_err());
        assert!(!path.exists());

        let prefix = "x".repeat(MAX_CHUNK - 1);
        let mut save = Transfer::new(&path, Some(prefix.len() + 4)).unwrap();
        assert!(save.advance(0, Some("x".repeat(MAX_CHUNK + 1))).is_err());
        save.advance(0, Some(prefix.clone())).unwrap();
        save.advance(prefix.len(), Some("🌲".into())).unwrap();
        assert!(!path.exists());
        save.finish().unwrap();
        let mut read = Transfer::new(&path, None).unwrap();
        assert!(read.advance(0, Some("edit".into())).is_err());
        assert_eq!(read.advance(0, None).unwrap(), (prefix.len(), prefix.clone()));
        assert_eq!(read.advance(prefix.len(), None).unwrap().1, "🌲");
        read.finish().unwrap();
        assert!(Transfer::new(&path, Some(1)).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn storage_failure_before_publication_leaves_no_partial_backup_and_allows_retry() {
        for (written, reason) in [
            (3, std::io::ErrorKind::StorageFull),
            (9, std::io::ErrorKind::QuotaExceeded),
        ] {
            let folder = test_file("space");
            fs::create_dir(&folder).unwrap();
            let path = folder.join("fictional.offlinevault");
            let error = publish_backup(&path, "fictional", |file, bytes| {
                file.write_all(&bytes[..written])?;
                Err(reason.into())
            }).unwrap_err();
            assert!(error.contains("Storage is full"));
            assert!(!path.exists());
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
            write_backup(&path, "retry").unwrap();
            assert_eq!(read_backup(&path).unwrap(), "retry");
            fs::remove_file(path).unwrap();
            fs::remove_dir(folder).unwrap();
        }
    }

    #[test]
    fn roundtrip_cannot_overwrite_existing_backup() {
        let file = test_file("roundtrip");
        write_backup(&file, r#"{"format":"offline.encrypted-backup","synthetic":true}"#).unwrap();
        assert_eq!(read_backup(&file).unwrap(), r#"{"format":"offline.encrypted-backup","synthetic":true}"#);
        assert!(write_backup(&file, "second").is_err());
        assert!(read_backup(&file).unwrap().contains("synthetic"));
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn rejects_invalid_utf8_in_a_selected_backup_file() {
        let file = test_file("invalid-utf8");
        fs::write(&file, [0xff_u8, 0xfe_u8, 0xfd_u8]).unwrap();
        assert!(read_backup(&file).unwrap_err().contains("UTF-8"));
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn streamed_capacity_is_checked_before_reading_or_extending() {
        let path = test_file("stream-size");
        let mut file = File::create(&path).unwrap();
        file.write_all(PREFIX).unwrap();
        file.set_len(STREAM_LIMIT as u64).unwrap();
        assert_eq!(Transfer::new(&path, None).unwrap().size, STREAM_LIMIT);
        file.set_len(STREAM_LIMIT as u64 + 1).unwrap();
        drop(file);
        assert!(matches!(Transfer::new(&path, None), Err(message) if message.contains("528 MiB")));
        fs::remove_file(&path).unwrap();
        let mut writer = Transfer::writer(&path).unwrap();
        writer.offset = STREAM_LIMIT - 1;
        assert!(writer.advance(writer.offset, Some("x\n".into())).is_err());
        drop(writer);
        assert!(!path.exists());
    }

    #[test]
    fn rejects_wrong_extensions_missing_files_and_oversized_input() {
        let file = test_file("missing");
        assert!(read_backup(&file).is_err());
        assert!(write_backup(&file.with_extension("txt"), "test").is_err());
        assert!(write_backup(&file, "").is_err());
        // A sparse temporary file tests the limit without allocating 128 MiB.
        let large = test_file("large");
        let f = File::create(&large).unwrap();
        f.set_len(MAX_BACKUP_BYTES + 1).unwrap();
        assert!(read_backup(&large).is_err());
        fs::remove_file(large).unwrap();
    }
}
