//! Opt-in in-process boundary. No Tauri commands or saved vectors.
pub use crate::faces::MediaSources;
use crate::faces::bound_source;
use crate::desktop_photos::reader;
use crate::media::read_ai_image_bytes;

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
            source.read(move |file| read_ai_image_bytes(reader::open(file)?, &member, Some(index))),
        )?;
        source.check()?;
        Ok(image.bytes)
    }
}

pub fn validate_native_query(text: &str) -> Result<(), String> {
    crate::search::validate_query(text)
}

/// Install one provider against the exact registry used by the desktop.
/// The adapter depends on this crate, so the launcher supplies the factory.
pub fn run_with_photos(
    make: impl FnOnce(std::sync::Arc<MediaSources>) -> Box<dyn crate::desktop_photos::PhotoProvider> + Send + 'static,
) {
    use tauri::Manager;
    crate::builder()
        .setup(move |app| {
            let registry = app.state::<MediaSources>().inner().clone();
            app.manage(make(std::sync::Arc::new(registry)));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to launch Offline with native photo search");
}
