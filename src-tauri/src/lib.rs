mod archive;
mod social;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(archive::ImportState::default())
        .invoke_handler(tauri::generate_handler![archive::import_archive, archive::cancel_import])
        .run(tauri::generate_context!())
        .expect("failed to launch Offline desktop application");
}
