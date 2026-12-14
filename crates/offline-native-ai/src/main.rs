#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let bundle = std::env::var_os("OFFLINE_NATIVE_PHOTO_BUNDLE")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
        .expect("Set OFFLINE_NATIVE_PHOTO_BUNDLE to the local model folder");
    offline_lib::native_host::run_with_photos(move |registry| {
        Box::new(offline_native_ai::DesktopPhotos::new(registry, bundle))
    });
}
