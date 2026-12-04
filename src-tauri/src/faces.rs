//! Opt-in public-model downloads and SHA-bound, read-locked original ZIPs.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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
fn hash(file: &mut File) -> Result<String, String> {
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Could not seek local source.")?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Could not verify local source.")?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Could not rewind local source.")?;
    Ok(format!("{:x}", digest.finalize()))
}
pub(crate) fn open_locked(path: &str) -> Result<File, String> {
    if !Path::new(path)
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("zip"))
    {
        return Err("Choose a ZIP archive.".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ: refuse modification/deletion while bound.
    }
    options.open(path).map_err(|_| {
        "The ZIP could not be opened read-only. Close programs modifying it and retry.".into()
    })
}
pub(crate) fn bound_source(path: &str, expected: &str) -> Result<File, String> {
    let mut file = open_locked(path)?;
    if hash(&mut file)? != expected {
        return Err("This ZIP does not match the workspace's verified original.".to_owned());
    }
    open_verified_zip(&mut file)?;
    Ok(file)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSource {
    report: crate::archive::ArchiveReport,
    social: crate::social::SocialArchive,
    source_sha256: String,
}
#[tauri::command]
pub async fn read_profile_archive(path: String) -> Result<ImportedSource, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut file = open_locked(&path)?;
        let source_sha256 = hash(&mut file)?;
        let name = Path::new(&path).file_name().and_then(|name| name.to_str())
            .unwrap_or("Archive.zip").to_owned();
        let report = crate::archive::scan_zip(open_verified_zip(&mut file)?, name)?;
        let social = crate::social::scan(open_verified_zip(&mut file)?)?;
        Ok(ImportedSource {
            report,
            social,
            source_sha256,
        })
    })
    .await
    .map_err(|_| "Archive verification interrupted.")?
}

#[derive(Default)]
pub struct FaceSources(Mutex<HashMap<String, Arc<Mutex<File>>>>);

impl FaceSources {
    pub(crate) fn source(&self, token: &str) -> Result<Arc<Mutex<File>>, String> {
        self.0.lock().map_err(|_| "Source session unavailable.")?
            .get(token).cloned()
            .ok_or_else(|| "The verified ZIP connection is closed. Connect the original ZIP again.".into())
    }

    pub(crate) async fn read_zip<T: Send + 'static>(
        &self, token: &str,
        read: impl FnOnce(zip::ZipArchive<&mut File>) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let source = self.source(token)?;
        tauri::async_runtime::spawn_blocking(move || {
            let mut file = source.lock().map_err(|_| "Source session unavailable.")?;
            read(open_verified_zip(&mut file)?)
        }).await.map_err(|_| "Reading the verified ZIP was interrupted.")?
    }
}

pub(crate) fn open_verified_zip(file: &mut File) -> Result<zip::ZipArchive<&mut File>, String> {
    zip::ZipArchive::new(file).map_err(|_| "The original ZIP is damaged or unsupported.".into())
}
#[tauri::command]
pub async fn open_face_source(
    path: String,
    expected: String,
    sources: State<'_, FaceSources>,
) -> Result<String, String> {
    if expected.len() != 64 || !expected.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err("Re-import this workspace to verify its original ZIP.".into());
    }
    let file = tauri::async_runtime::spawn_blocking(move || bound_source(&path, &expected))
        .await
        .map_err(|_| "Source verification interrupted.")??;
    let mut active = sources
        .0
        .lock()
        .map_err(|_| "Source session unavailable.")?;
    if active.len() >= 4 {
        return Err("Close another ZIP connection before connecting this archive.".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    active.insert(token.clone(), Arc::new(Mutex::new(file)));
    Ok(token)
}
#[tauri::command]
pub fn close_face_source(token: String, sources: State<'_, FaceSources>) {
    if let Ok(mut active) = sources.0.lock() {
        active.remove(&token);
    }
}
#[tauri::command]
pub async fn read_face_photo(
    token: String,
    member: String,
    index: usize,
    sources: State<'_, FaceSources>,
) -> Result<crate::media::ArchiveImage, String> {
    sources.read_zip(&token, move |zip| crate::media::read_ai_image(zip, &member, Some(index))).await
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

#[cfg(test)]
mod tests {
    use super::*;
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
