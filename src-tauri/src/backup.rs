//! Portable encrypted preview backup. Never writes decrypted social records or an original ZIP.
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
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
        file.write_all(bytes)?;
        file.sync_all()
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
    if path.exists() {
        return Err("A backup already exists at this location. Choose a new filename.".into());
    }
    // Write to a private temporary file, then finalize with an atomic no-clobber hard link.
    let mut created = None;
    for attempt in 0..5 {
        let temporary = unique_temporary_path(path, attempt)?;
        match OpenOptions::new().write(true).create_new(true).open(&temporary) {
            Ok(file) => { created = Some((temporary, file)); break; }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("Cannot create a backup in the selected folder.".into()),
        }
    }
    let (temporary, mut file) = created.ok_or("Could not reserve a temporary backup filename.")?;
    let result = (|| -> Result<(), String> {
        write_and_flush(&mut file, contents.as_bytes()).map_err(|error| match error.kind() {
            std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded =>
                "Storage is full. Free space or choose another drive, then save the backup again.".to_string(),
            _ => "Could not write and flush the backup. Check disk space and try again.".to_string(),
        })?;
        drop(file);
        fs::hard_link(&temporary, path)
            .map_err(|_| "Could not safely finalize backup. Check filesystem support or choose a new filename.".to_string())?;
        Ok(())
    })();
    let _ = fs::remove_file(&temporary);
    result
}

// Bound the JSON bridge independently of the on-disk limit. One transfer
// owns at most one encrypted file. Do not publish anything until the caller
// commits the exact advertised byte count. Reload/cancellation discard it.
const MAX_CHUNK: usize = 2 * 1024 * 1024;

struct Transfer {
    token: String,
    destination: Option<PathBuf>,
    bytes: String,
    size: usize,
    offset: usize,
}

impl Transfer {
    fn new(path: &Path, size: Option<usize>) -> Result<Self, String> {
        checked_path(path)?;
        let (bytes, destination, size) = if let Some(size) = size {
            if size == 0 || size as u64 > MAX_BACKUP_BYTES {
                return Err("Encrypted backup data is empty or exceeds 128 MiB.".into());
            }
            if path.exists() { return Err("A backup already exists at this location. Choose a new filename.".into()); }
            (String::with_capacity(size), Some(path.to_owned()), size)
        } else {
            let data = read_backup(path)?;
            let len = data.len();
            (data, None, len)
        };
        Ok(Self {token: uuid::Uuid::new_v4().to_string(), destination, bytes, size, offset: 0})
    }

    fn advance(&mut self, offset: usize, chunk: Option<String>) -> Result<(usize, String), String> {
        if offset != self.offset || offset >= self.size {
            return Err("The backup transfer position changed.".into());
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
pub fn start_backup_transfer(state: tauri::State<'_, BackupTransfers>, path: String, size: Option<usize>)
    -> Result<(String, usize), String>
{
    let mut slot = state.0.lock().map_err(|_| "Cannot access backup transfer.")?;
    if slot.is_some() { return Err("Finish the previous backup transfer first.".into()); }
    let transfer = Transfer::new(Path::new(&path), size)?;
    let result = (transfer.token.clone(), transfer.size);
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
pub fn end_backup_transfer(state: tauri::State<'_, BackupTransfers>, token: String, commit: bool) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|_| "Cannot access backup transfer.")?;
    if !slot.as_ref().is_some_and(|t| t.token == token) { return Err("This backup transfer expired.".into()); }
    let transfer = slot.take().ok_or("This backup transfer expired.")?;
    if commit { transfer.finish()?; }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_file(suffix: &str) -> PathBuf {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("offline-synthetic-{unique}-{suffix}.offlinevault"))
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
