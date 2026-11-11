use super::search::{caption_image, client, model_revision, IMAGE_MODEL};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSource {
    hash: String,
    name: String,
    entries: Vec<ImageEntry>,
    excluded: usize,
}
#[derive(Serialize)]
pub struct ImageEntry {
    index: usize,
    path: String,
}

fn hash_source(path: &str) -> Result<String, String> {
    let mut file = File::open(path).map_err(|_| "Could not open the image ZIP.")?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| "Could not verify the image ZIP.")?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

#[tauri::command]
pub async fn ai_image_source(path: String) -> Result<ImageSource, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hash = hash_source(&path)?;
        let file = File::open(&path).map_err(|_| "Could not open the image ZIP.")?;
        let mut zip = zip::ZipArchive::new(file).map_err(|_| "Invalid image ZIP.")?;
        if zip.len() > 250_000 {
            return Err("Too many ZIP entries.".into());
        }
        let mut entries = Vec::new();
        let mut excluded = 0;
        for index in 0..zip.len() {
            let entry = zip.by_index(index).map_err(|_| "Unreadable ZIP entry.")?;
            if super::search::image_name_allowed(
                entry.name(),
                entry.enclosed_name().is_some(),
                entry.size(),
            ) {
                entries.push(ImageEntry {
                    index,
                    path: entry.name().into(),
                });
            } else if entry.name().to_ascii_lowercase().ends_with(".png")
                || entry.name().to_ascii_lowercase().ends_with(".jpg")
                || entry.name().to_ascii_lowercase().ends_with(".jpeg")
            {
                excluded += 1;
            }
        }
        let name = std::path::Path::new(&path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Image archive")
            .into();
        Ok(ImageSource {
            hash,
            name,
            entries,
            excluded,
        })
    })
    .await
    .map_err(|_| "Image scan interrupted.")?
}

#[tauri::command]
pub async fn ai_verify_image_source(path: String, hash: String) -> Result<(), String> {
    let actual = tauri::async_runtime::spawn_blocking(move || hash_source(&path))
        .await
        .map_err(|_| "Source verification interrupted.")??;
    if actual != hash {
        return Err("The image ZIP changed. Select it again and rebuild the index.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn ai_image_model_revision() -> Result<String, String> {
    model_revision(IMAGE_MODEL).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCaption {
    caption: Option<String>,
    model_revision: String,
}

#[tauri::command]
pub async fn ai_caption_member(
    path: String,
    index: usize,
    expected_path: String,
) -> Result<ImageCaption, String> {
    let revision = model_revision(IMAGE_MODEL).await?;
    let image = tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        let file = File::open(path).map_err(|_| "Could not reopen the image ZIP.")?;
        let mut zip = zip::ZipArchive::new(file).map_err(|_| "Invalid image ZIP.")?;
        let mut entry = zip.by_index(index).map_err(|_| "The image ZIP changed.")?;
        if entry.name() != expected_path {
            return Err("The image ZIP changed. Rebuild the index.".into());
        }
        if !super::search::image_name_allowed(
            entry.name(),
            entry.enclosed_name().is_some(),
            entry.size(),
        ) {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        if entry
            .by_ref()
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .is_err()
        {
            return Ok(None);
        }
        // Unsupported/damaged members are reported in the skipped count.
        Ok(super::search::encode_image(&bytes).ok().flatten())
    })
    .await
    .map_err(|_| "Image read interrupted.")??;
    let caption = match image {
        Some(image) => Some(caption_image(&client()?, image).await?),
        None => None,
    };
    if model_revision(IMAGE_MODEL).await? != revision {
        return Err("The image model changed. Rebuild the index.".into());
    }
    Ok(ImageCaption {
        caption,
        model_revision: revision,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn inventories_beyond_eight_and_binds_to_exact_source_bytes() {
        let path = std::env::temp_dir().join(format!(
            "offline-image-source-{}-{}.zip",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
            for i in 0..9 {
                zip.start_file(
                    format!("photos/shape-{i}.png"),
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
                zip.write_all(include_bytes!("../tests/fixtures/red-square.png"))
                    .unwrap();
            }
            zip.start_file("../private.png", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(include_bytes!("../tests/fixtures/red-square.png"))
                .unwrap();
            zip.finish().unwrap();
        }
        let source =
            tauri::async_runtime::block_on(ai_image_source(path.to_str().unwrap().into())).unwrap();
        assert_eq!(source.entries.len(), 9);
        assert_eq!(source.entries[8].path, "photos/shape-8.png");
        assert_eq!(source.excluded, 1);
        assert!(tauri::async_runtime::block_on(ai_verify_image_source(
            path.to_str().unwrap().into(),
            source.hash.clone()
        ))
        .is_ok());
        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"changed")
            .unwrap();
        let changed = tauri::async_runtime::block_on(ai_verify_image_source(
            path.to_str().unwrap().into(),
            source.hash,
        ));
        std::fs::remove_file(path).unwrap();
        assert!(changed.is_err());
    }
}
