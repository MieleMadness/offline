//! Opt-in in-process boundary. No Tauri commands or saved vectors.
pub use crate::faces::MediaSources;
use crate::faces::{bound_source, open_verified_zip};
use crate::media::read_ai_image;
use base64::{engine::general_purpose::STANDARD, Engine as _};

/// For a blocking worker. The capability remains subject to close and workspace reset.
impl MediaSources {
    pub fn connect_native(&self, path: &str, expected_sha256: &str) -> Result<String, String> {
        let generation = self.generation();
        self.register(bound_source(path, expected_sha256)?, generation)
    }

    pub fn close_native(&self, token: &str) {
        self.close(token);
    }

    pub fn check_native(&self, token: &str) -> Result<(), String> {
        self.source(token)?.check()
    }

    /// Keep the existing ZIP handle, member/index, encoding and size checks.
    /// Only the admitted compressed image leaves the archive reader.
    pub fn native_photo(&self, token: &str, member: &str, index: usize) -> Result<Vec<u8>, String> {
        let source = self.source(token)?;
        let member = member.to_owned();
        let image = tauri::async_runtime::block_on(
            source.read(move |file| read_ai_image(open_verified_zip(file)?, &member, Some(index))),
        )?;
        let bytes = STANDARD
            .decode(image.data)
            .map_err(|_| "Could not decode the selected image bytes.")?;
        source.check()?;
        Ok(bytes)
    }
}

pub fn validate_native_query(text: &str) -> Result<(), String> {
    crate::search::validate_query(text)
}
