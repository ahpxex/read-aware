//! The shell without a window: the real commands, their real managed state and
//! a real library in a temporary directory, on Tauri's mock runtime. A call
//! goes through Tauri's own IPC, so a test sees what the webview would: the
//! argument names, the raw bodies and headers, and the failure as it is
//! serialized. Nothing here opens a window, a dialog or the user's own
//! directories.
//!
//! A command can be listed here when it is generic over the runtime
//! (`app: tauri::AppHandle<R>`).
use crate::{
    book_archive, book_text, export_file, external_open, fonts, import, library_export, palm_book,
    plugin_folders, plugin_updates, plugins, reading_fonts, resources, save_targets, secrets,
    storage, web_image_cache,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::utils::config::AppDirectoriesOverride;
use tauri::{App, AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

/// What a failed command sends the webview.
#[derive(Debug, PartialEq, serde::Deserialize)]
pub(crate) struct Failure {
    pub code: String,
    pub message: String,
}

pub(crate) struct Shell {
    window: WebviewWindow<MockRuntime>,
    app: App<MockRuntime>,
    // Last: the library's files close before its directory goes.
    dir: tempfile::TempDir,
}

impl Shell {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // Canonical, as the system hands the app its own directories (macOS
        // reaches the temp directory through a link).
        let data = dir.path().canonicalize().unwrap().join("data");
        std::fs::create_dir(&data).unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(data.clone()));
        let app = mock_builder()
            .plugin(tauri_plugin_fs::init())
            .manage(external_open::ExternalOpenQueue::new(Vec::new()))
            .manage(save_targets::SaveTargets::default())
            .manage(storage::BlobReadSessions::default())
            .manage(storage::BlobWriteSessions::default())
            .manage(storage::BlobDownloads::default())
            .manage(book_archive::BookArchives::default())
            .manage(book_text::Searches::default())
            .manage(palm_book::PalmBooks::default())
            .manage(crate::exit_coordination::ExitCoordination::default())
            .manage(resources::ResourceFiles::default())
            .manage(resources::directories::DirectoryGrants::default())
            .manage(plugin_folders::FolderWrites::default())
            .manage(storage::backup_tasks::BackupTasks::default())
            .manage(storage::backup_staging::BackupStaging::for_app(&data))
            .invoke_handler(tauri::generate_handler![
                crate::annotation_import::annotations_read_kobo,
                crate::background::background_hide_main,
                crate::book_file_size,
                crate::exit_coordination::app_exit_confirm,
                crate::read_book_head,
                crate::reminders::reminders_alarm_stop,
                crate::reminders::reminders_ringing,
                crate::reminders::reminders_take_opened,
                book_archive::book_archive_open,
                book_archive::book_archive_texts,
                book_text::book_text_begin,
                book_text::book_text_put_pieces,
                book_text::book_text_put_chapters,
                book_text::book_text_finalize,
                book_text::book_text_search,
                book_text::book_text_search_shelf,
                book_text::book_text_cancel_search,
                book_text::book_text_remove,
                book_text::book_text_state,
                crate::covers::library_choose_cover,
                crate::covers::library_choose_cover_resource,
                crate::covers::library_cover_backlog,
                crate::covers::library_provide_cover,
                crate::covers::library_put_cover,
                crate::covers::library_reset_cover,
                crate::covers::library_restore_local_cover,
                export_file::write_export_file,
                fonts::font_import_stage,
                fonts::user_fonts_list,
                fonts::user_fonts_release_files,
                crate::book_storage::book_storage_give_up,
                crate::book_storage::book_storage_pause,
                crate::book_storage::book_storage_read,
                crate::book_storage::book_storage_use_library,
                import::library_import,
                library_export::library_export_books,
                palm_book::book_records_open,
                plugin_folders::plugin_folder_entries,
                plugin_folders::plugin_folder_move_file,
                plugin_folders::plugin_folder_open_file,
                plugin_folders::plugin_folder_read_text,
                plugin_folders::plugin_folder_remove_file,
                plugin_folders::plugin_folder_take_back,
                plugin_folders::plugin_folder_write_resource,
                plugin_folders::plugin_folder_write_text,
                plugin_folders::plugin_folders_list,
                plugin_updates::plugins_update_begin,
                plugin_updates::plugins_update_rollback,
                plugins::plugins_commit_candidate,
                plugins::plugins_discard_candidate,
                plugins::plugins_list,
                plugins::plugins_rollback,
                plugins::plugins_stage_dir,
                plugins::plugins_stage_files,
                plugins::plugins_stage_zip,
                plugins::plugins_uninstall,
                resources::resource_append,
                reading_fonts::reading_font_keep,
                reading_fonts::reading_fonts_stored,
                resources::resource_commit,
                resources::resource_create,
                resources::resource_open_book,
                resources::resource_open_cover,
                resources::resource_open_file,
                resources::resource_open_plugin_asset,
                resources::resource_read,
                resources::resource_release,
                resources::resource_save,
                resources::resource_store_plugin_asset,
                resources::directories::resource_list_directory,
                resources::directories::resource_open_directory,
                resources::directories::resource_open_directory_file,
                resources::directories::resource_release_directory,
                secrets::secret_delete,
                secrets::secret_get,
                secrets::secret_keys,
                secrets::secret_set,
                storage::annotation_put,
                storage::annotations_list,
                storage::blob_download_append,
                storage::blob_download_append_raw,
                storage::blob_download_commit,
                storage::blob_download_discard,
                storage::blob_download_basis,
                storage::blob_download_open,
                storage::blob_download_seal_part,
                storage::blob_read_chunk,
                storage::blob_read_close,
                storage::blob_read_open,
                storage::blob_write_abort,
                storage::blob_write_chunk,
                storage::blob_write_chunk_raw,
                storage::blob_write_commit,
                storage::blob_write_open,
                storage::delete_blob,
                storage::get_blob,
                storage::get_blob_info,
                storage::get_blob_range,
                storage::library_get_book,
                storage::library_counts,
                storage::library_list_collections,
                storage::library_put_book,
                storage::library_put_collection,
                storage::put_blob,
                storage::backup_export::backup_export_cancel,
                storage::backup_export::backup_export_capture,
                storage::backup_export::backup_export_sources,
                storage::backup_export::backup_export_write,
                storage::backup_import::backup_import_apply,
                storage::backup_import::backup_import_cancel,
                storage::backup_import::backup_import_open,
                storage::backup_import::backup_import_plan,
                storage::backup_import::backup_import_review,
                storage::backup_import::backup_import_stage_program,
                storage::backup_import::backup_import_stage_storage,
                web_image_cache::web_image_cache_get,
                web_image_cache::web_image_cache_put,
            ])
            .build(context)
            .unwrap();
        // The library, opened as `run()` opens it.
        let lock = storage::StoreLock::acquire(&data, storage::Wait::Fail).unwrap();
        let conn = storage::init_db(&data, &lock, storage::Wait::Fail).unwrap();
        app.manage(storage::Db::new(conn));
        app.manage(storage::ImportSession::claim(&data).unwrap());
        app.manage(lock);
        app.manage(storage::DataDir(data));
        app.manage(crate::book_storage::BookMover::default());
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Self { window, app, dir }
    }

    pub fn app(&self) -> &AppHandle<MockRuntime> {
        self.app.handle()
    }

    /// The app's data directory: the library, its blobs, the plugins.
    pub fn data_dir(&self) -> PathBuf {
        self.app.state::<storage::DataDir>().0.clone()
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.app.path().app_cache_dir().unwrap()
    }

    /// A file of the user's, outside everything the app manages.
    pub fn user_file(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.user_dir().join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        path
    }

    pub fn user_dir(&self) -> PathBuf {
        let dir = self.dir.path().canonicalize().unwrap().join("user");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Work on the library's own connection.
    pub fn db<T>(&self, work: impl FnOnce(&mut rusqlite::Connection) -> T) -> T {
        let db = self.app.state::<storage::Db>();
        let mut conn = db.0.lock().unwrap();
        work(&mut conn)
    }

    fn invoke(
        &self,
        command: &str,
        headers: &[(&str, &str)],
        body: InvokeBody,
    ) -> Result<InvokeResponseBody, Failure> {
        let mut map = tauri::http::HeaderMap::new();
        for (name, value) in headers {
            map.insert(
                tauri::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                value.parse().unwrap(),
            );
        }
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            &self.window,
            tauri::webview::InvokeRequest {
                cmd: command.to_owned(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().unwrap(),
                body,
                headers: map,
                invoke_key: tauri::test::INVOKE_KEY.to_owned(),
            },
        )
        .map_err(|failure| {
            // A refused argument is a plain string from Tauri itself.
            serde_json::from_value(failure.clone())
                .unwrap_or_else(|_| panic!("{command} failed without a code: {failure}"))
        })
    }

    /// `invoke(command, args)`, answered with JSON.
    pub fn call(&self, command: &str, args: Value) -> Result<Value, Failure> {
        self.json_body(command, &[], args)
    }

    /// `invoke(command, args)`, answered with raw bytes.
    pub fn bytes(&self, command: &str, args: Value) -> Result<Vec<u8>, Failure> {
        match self.invoke(command, &[], InvokeBody::Json(args))? {
            InvokeResponseBody::Raw(bytes) => Ok(bytes),
            InvokeResponseBody::Json(text) => panic!("{command} answered JSON: {text}"),
        }
    }

    /// The code `command` refuses these arguments with.
    pub fn refused(&self, command: &str, args: Value) -> String {
        match self.invoke(command, &[], InvokeBody::Json(args)) {
            Err(failure) => failure.code,
            Ok(_) => panic!("{command} accepted what it must refuse"),
        }
    }

    /// A command whose body is bytes, as each platform delivers them: the
    /// desktop as they are, Android as a JSON array of numbers.
    pub fn send(
        &self,
        carrier: Carrier,
        command: &str,
        headers: &[(&str, &str)],
        bytes: &[u8],
    ) -> Result<Value, Failure> {
        let body = match carrier {
            Carrier::Desktop => InvokeBody::Raw(bytes.to_vec()),
            Carrier::Android => return self.json_body(command, headers, json!(bytes)),
        };
        self.invoke(command, headers, body).map(json)
    }

    /// A command whose body is this JSON, with headers.
    pub fn json_body(
        &self,
        command: &str,
        headers: &[(&str, &str)],
        body: Value,
    ) -> Result<Value, Failure> {
        self.invoke(command, headers, InvokeBody::Json(body))
            .map(json)
    }

    /// A `rablob://localhost/<path>` request.
    pub fn get(&self, path: &str) -> tauri::http::Response<Vec<u8>> {
        let request = tauri::http::Request::builder()
            .uri(format!("rablob://localhost/{path}"))
            .body(Vec::new())
            .unwrap();
        crate::covers::serve_blob(self.app(), request)
    }

    /// Import a file the user picked; the book's id.
    pub fn import(&self, file_name: &str, bytes: &[u8]) -> String {
        let path = self.user_file(file_name, bytes);
        let id = uuid::Uuid::new_v4().to_string();
        let outcome = self
            .call(
                "library_import",
                json!({ "request": {
                    "bookId": id,
                    "fileName": path.file_name().unwrap().to_str(),
                    "source": { "kind": "path", "path": path },
                } }),
            )
            .unwrap();
        assert_eq!(outcome["status"], "imported", "{outcome}");
        id
    }
}

fn json(answer: InvokeResponseBody) -> Value {
    match answer {
        InvokeResponseBody::Json(text) => serde_json::from_str(&text).unwrap(),
        InvokeResponseBody::Raw(bytes) => panic!("answered {} raw bytes, not JSON", bytes.len()),
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum Carrier {
    Desktop,
    Android,
}

pub(crate) const CARRIERS: [Carrier; 2] = [Carrier::Desktop, Carrier::Android];

/// How many files a directory holds; none when it was never created.
pub(crate) fn file_count(dir: &Path) -> usize {
    std::fs::read_dir(dir).map_or(0, |entries| entries.count())
}

/// A plain image in `format`, large enough for a cover.
pub(crate) fn image(format: image::ImageFormat) -> Vec<u8> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(240, 360, image::Rgb([180, 40, 40]))
        .write_to(&mut bytes, format)
        .unwrap();
    bytes.into_inner()
}

/// A ZIP of these entries, the first one stored (an EPUB's `mimetype`).
pub(crate) fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (index, (name, bytes)) in entries.iter().enumerate() {
        let method = if index == 0 {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        writer
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(method),
            )
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

/// An EPUB with a cover, a page and an image the page shows.
pub(crate) fn epub(title: &str) -> Vec<u8> {
    let cover = image(image::ImageFormat::Png);
    archive(&[
        ("mimetype", b"application/epub+zip"),
        (
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>"#,
        ),
        (
            "OPS/content.opf",
            format!(
                r#"<package><metadata><dc:title xmlns:dc="dc">{title}</dc:title><dc:creator xmlns:dc="dc">Ada</dc:creator><meta name="cover" content="c"/></metadata><manifest><item id="c" href="images/cover art.png" media-type="image/png"/><item id="p" href="page.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p"/></spine></package>"#
            )
            .as_bytes(),
        ),
        ("OPS/page.xhtml", b"<html><body>Hello</body></html>"),
        ("OPS/images/cover art.png", &cover),
    ])
}
