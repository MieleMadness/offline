use media::library::stream;
mod search;
pub mod desktop_photos;
mod ai_pack;
mod archive;
mod backup;
mod media;
mod social;
mod faces;
mod import_job;
#[cfg(feature = "native-ai-host")]
pub mod native_host;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    builder().run(tauri::generate_context!()).expect("failed to launch Offline desktop application");
}

pub fn builder() -> tauri::Builder<tauri::Wry> {
    use tauri::Manager;
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("offlinevideo", |context, request, responder| {
            let app = context.app_handle().clone();
            let main = context.webview_label() == "main";
            tauri::async_runtime::spawn_blocking(move || {
                let sources = app.state::<faces::MediaSources>();
                responder.respond(stream::serve(&sources, main, request));
            });
        })
        .manage(backup::BackupTransfers::default())
        .manage(media::PhotoGalleryState::default())
        .manage(import_job::Imports::default())
        .manage(faces::MediaSources::default())
        .manage(social::history::sources::HistorySources::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                webview.state::<backup::BackupTransfers>().reset();
                webview.state::<import_job::Imports>().stop(None);
                webview.state::<faces::MediaSources>().reset();
                desktop_photos::clear(webview.app_handle(), None);
                webview.state::<media::PhotoGalleryState>().reset();
            }
        })
        .invoke_handler(tauri::generate_handler![desktop_photos::native_photo_search, archive::inspect_archive, social::read_social_archive, social::history::read_history_page, social::history::sources::reserve_history_source, social::history::sources::open_history_source, social::history::sources::read_history_source, social::history::sources::cancel_history_source, search::ai_text_search, search::ai_image_search, search::ai_embed_texts, search::ai_text_model_revision, search::ai_search_status, ai_pack::inspect_offline_ai_pack, search::ai_install_search_model, backup::backup_free_bytes, backup::start_backup_transfer, backup::transfer_backup_chunk, backup::end_backup_transfer, media::library::discover_media_library, media::library::read_archive_video, stream::open_video_stream, stream::close_video_stream, media::read_archive_image, media::read_archive_ai_image, media::list_archive_photos, media::begin_photo_gallery, media::page_photo_gallery, media::end_photo_gallery, import_job::reserve_import, import_job::cancel_import, faces::read_profile_archive, faces::open_media_source, faces::close_media_source, faces::face_models_ready, faces::download_face_models, faces::load_face_model])
}
