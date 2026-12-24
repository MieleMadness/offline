//! Opt-in in-process boundary. No Tauri commands or saved vectors.
pub use crate::faces::MediaSources;
use crate::faces::bound_source;
use crate::desktop_photos::reader;
use crate::media::read_ai_image_bytes_checked;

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

    /// Only for polling during model verification. Admission and each later
    /// model phase still require a full registry lookup. A weak reference
    /// follows the exact source without holding a closed ZIP open.
    pub fn native_load_guard(
        &self,
        token: &str,
    ) -> Result<impl Fn() -> Result<(), String> + '_, String> {
        let generation = self.generation();
        let source = self.source(token)?;
        source.check()?;
        let admitted = std::sync::Arc::downgrade(&source);
        Ok(move || {
            if self.native_registry_poisoned() || self.generation() != generation {
                return Err("Source session unavailable.".into());
            }
            admitted
                .upgrade()
                .ok_or_else(|| "The verified ZIP connection is closed.".to_owned())?
                .check()
        })
    }

    /// Keep the existing ZIP handle, member/index, encoding and size checks.
    /// Only the admitted compressed image leaves the archive reader.
    pub fn native_photo(&self, token: &str, member: &str, index: usize) -> Result<Vec<u8>, String> {
        self.native_photo_checked(token, member, index, || false)
    }

    /// Check ticket cancellation as well as source revocation during ZIP I/O.
    /// The predicate runs under the source file lock and must only poll flags.
    pub fn native_photo_checked(
        &self,
        token: &str,
        member: &str,
        index: usize,
        stopped: impl Fn() -> bool + Send + 'static,
    ) -> Result<Vec<u8>, String> {
        let source = self.source(token)?;
        let owner = source.clone();
        let member = member.to_owned();
        tauri::async_runtime::block_on(source.read(move |file| {
            let cancelled = || stopped() || owner.check().is_err();
            let result = reader::scan(file, cancelled).and_then(|zip| {
                read_ai_image_bytes_checked(zip, &member, Some(index), Some(&cancelled))
            });
            // The ZIP library can translate cancellation into a generic format error.
            if stopped() {
                return Err("Native photo search cancelled".into());
            }
            result.map(|image| image.bytes)
        }))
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
