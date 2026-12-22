//! Desktop side of covers: the `rablob://` protocol handler and the cover IPC
//! commands. Extraction and normalization live in `read_aware_store::covers`.
use crate::error::CommandError;
use crate::metadata::{image_mime, CoverImage};
use crate::storage::get_blob_record_inner;
pub use read_aware_store::covers::*;
use schemars::JsonSchema;

#[crate::ipc::contract]
#[tauri::command]
pub async fn library_cover_backlog<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<CoverBacklogEntry>, CommandError> {
    crate::storage::blocking("library_cover_backlog", move || {
        let db = tauri::Manager::state::<crate::storage::Db>(&app);
        let conn = db.0.lock()?;
        cover_backlog_inner(&conn)
    })
    .await
}

/// Restore a cover that is on record but missing on this device from the
/// book's local file. The database lock is not held while the file is parsed.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_restore_local_cover<R: tauri::Runtime>(
    book_id: String,
    app: tauri::AppHandle<R>,
) -> Result<LocalCoverRestore, CommandError> {
    crate::storage::blocking("library_restore_local_cover", move || {
        let db = tauri::Manager::state::<crate::storage::Db>(&app);
        let data_dir = tauri::Manager::state::<crate::storage::DataDir>(&app);
        let source = {
            let conn = db.0.lock()?;
            local_cover_source(&conn, &data_dir.0, &book_id)?
        };
        let Some((path, format)) = source else {
            return Ok(LocalCoverRestore::Unavailable);
        };
        match derive_cover_from_file(&path, &format) {
            DerivedCover::Cover(cover) => {
                let conn = db.0.lock()?;
                // Settled meanwhile (the relay delivered it, or the book left):
                // nothing to overwrite.
                if local_cover_source(&conn, &data_dir.0, &book_id)?.is_none() {
                    return Ok(LocalCoverRestore::Unavailable);
                }
                store_cover(&conn, &data_dir.0, &book_id, &cover)?;
                Ok(LocalCoverRestore::Restored)
            }
            DerivedCover::Engine => Ok(LocalCoverRestore::Engine),
            DerivedCover::None => {
                log::warn!("book {book_id} has a cover on record but its local file yields none");
                Ok(LocalCoverRestore::Unavailable)
            }
        }
    })
    .await
}

/// What a cover command committed, for the webview to broadcast (as an
/// import's events are).
#[derive(Debug, serde::Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoverChange {
    pub events: Vec<crate::storage::EventRow>,
}

/// The reader picked an image for a book's cover. `path` is what the native
/// picker returned (an Android content URI included); the bytes never cross
/// IPC.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_choose_cover<R: tauri::Runtime>(
    book_id: String,
    path: String,
    origin: Option<String>,
    app: tauri::AppHandle<R>,
) -> Result<CoverChange, CommandError> {
    crate::storage::blocking("library_choose_cover", move || {
        let source = crate::native_path::materialize(&app, &path)?;
        choose_cover_from(&app, &book_id, std::fs::File::open(&source.path)?, origin)
    })
    .await
}

/// A plugin chose a book's cover (Library 1.38): the image is one of its
/// sealed resources, checked and committed exactly like a picked file. The
/// webview resolves the plugin's reference to this native id after checking
/// that the resource belongs to the calling plugin.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_choose_cover_resource<R: tauri::Runtime>(
    book_id: String,
    resource_id: String,
    origin: Option<String>,
    app: tauri::AppHandle<R>,
) -> Result<CoverChange, CommandError> {
    crate::storage::blocking("library_choose_cover_resource", move || {
        let file = crate::resources::reader(&app, &resource_id)?;
        choose_cover_from(&app, &book_id, file, origin)
    })
    .await
}

/// The reader's own cover from an image file: refused when it is too large or
/// no image, else the image and its `book.coverChosen` event are written in
/// one transaction.
fn choose_cover_from<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    book_id: &str,
    file: std::fs::File,
    origin: Option<String>,
) -> Result<CoverChange, CommandError> {
    use std::io::Read;
    let size = file.metadata()?.len();
    if size > MAX_PICKED_COVER_BYTES {
        return Err(CommandError::new(
            crate::error::CODE_LIBRARY_INVALID_COVER,
            format!("The picked image is {size} bytes; the limit is {MAX_PICKED_COVER_BYTES}"),
        ));
    }
    let mut bytes = Vec::with_capacity(size as usize);
    // One byte past the limit: a file that grew after the size check is still refused.
    file.take(MAX_PICKED_COVER_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PICKED_COVER_BYTES {
        return Err(CommandError::new(
            crate::error::CODE_LIBRARY_INVALID_COVER,
            format!("The picked image is over the limit of {MAX_PICKED_COVER_BYTES} bytes"),
        ));
    }
    let mime = image_mime(&bytes).ok_or_else(|| {
        CommandError::new(
            crate::error::CODE_LIBRARY_INVALID_COVER,
            "The picked file is not an image",
        )
    })?;
    let image = CoverImage {
        bytes,
        mime: mime.to_owned(),
    };
    let db = tauri::Manager::state::<crate::storage::Db>(app);
    let data_dir = tauri::Manager::state::<crate::storage::DataDir>(app);
    let mut conn = db.0.lock()?;
    let events = choose_cover_inner(&mut conn, &data_dir.0, book_id, Some(&image), origin)?;
    Ok(CoverChange { events })
}

/// The reader went back to the automatic cover (the file's, or a provider's).
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_reset_cover<R: tauri::Runtime>(
    book_id: String,
    origin: Option<String>,
    app: tauri::AppHandle<R>,
) -> Result<CoverChange, CommandError> {
    crate::storage::blocking("library_reset_cover", move || {
        let db = tauri::Manager::state::<crate::storage::Db>(&app);
        let data_dir = tauri::Manager::state::<crate::storage::DataDir>(&app);
        let mut conn = db.0.lock()?;
        let events = choose_cover_inner(&mut conn, &data_dir.0, &book_id, None, origin)?;
        Ok(CoverChange { events })
    })
    .await
}

/// What a metadata provider found for a book's cover. Raw IPC body = the
/// image bytes (empty: it found none); the book and provider ride in headers.
/// The provider is the plugin the host registered, never what it claims.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_provide_cover<R: tauri::Runtime>(
    request: tauri::ipc::Request<'_>,
    app: tauri::AppHandle<R>,
) -> Result<CoverChange, CommandError> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
            .ok_or_else(|| {
                CommandError::from(format!("library_provide_cover: missing {name} header"))
            })
    };
    let book_id = header("x-book-id")?;
    let provider_id = header("x-provider-id")?;
    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(value) => serde_json::from_value(value.clone())
            .map_err(|e| format!("library_provide_cover: unsupported JSON body: {e}"))?,
    };
    if bytes.len() as u64 > MAX_PROVIDED_COVER_BYTES {
        return Err(CommandError::new(
            crate::error::CODE_LIBRARY_INVALID_COVER,
            format!(
                "The provider's image is {} bytes; the limit is {MAX_PROVIDED_COVER_BYTES}",
                bytes.len()
            ),
        ));
    }
    crate::storage::blocking("library_provide_cover", move || {
        let image = if bytes.is_empty() {
            None
        } else {
            let mime = image_mime(&bytes).ok_or_else(|| {
                CommandError::new(
                    crate::error::CODE_LIBRARY_INVALID_COVER,
                    "The provider's answer is not an image",
                )
            })?;
            Some(CoverImage {
                bytes,
                mime: mime.to_owned(),
            })
        };
        let db = tauri::Manager::state::<crate::storage::Db>(&app);
        let data_dir = tauri::Manager::state::<crate::storage::DataDir>(&app);
        let mut conn = db.0.lock()?;
        let origin = Some(format!("plugin:{provider_id}"));
        let events = record_cover_inner(
            &mut conn,
            &data_dir.0,
            &book_id,
            &CoverSource::Provider(provider_id),
            image.as_ref(),
            origin,
        )?;
        Ok(CoverChange { events })
    })
    .await
}

/// A provider's image larger than this is refused (the webview refuses it
/// first, before it crosses IPC).
pub const MAX_PROVIDED_COVER_BYTES: u64 = 10 * 1024 * 1024;

/// A picked image larger than this is refused before it is read: covers are
/// scaled to 600×900, and no cover needs a bigger source.
const MAX_PICKED_COVER_BYTES: u64 = 40 * 1024 * 1024;

/// Store a cover the webview produced (the engine cover job: PDFs off macOS,
/// RAR comics, anything the native extractors could not read). Raw IPC body
/// = the image bytes; the book id rides in a header. Returns the stored
/// blob's identity, or `null` when the bytes were not a usable image — the
/// caller then records `none` instead of `ready`.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_put_cover<R: tauri::Runtime>(
    request: tauri::ipc::Request<'_>,
    app: tauri::AppHandle<R>,
) -> Result<Option<StoredCover>, CommandError> {
    let book_id = request
        .headers()
        .get("x-book-id")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "library_put_cover: missing x-book-id header".to_string())?
        .to_string();
    let mime = request
        .headers()
        .get("x-blob-mime")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(value) => serde_json::from_value(value.clone())
            .map_err(|e| format!("library_put_cover: unsupported JSON body: {e}"))?,
    };
    crate::storage::blocking("library_put_cover", move || {
        let Some(normalized) = normalize_cover(&CoverImage { bytes, mime }) else {
            return Ok(None);
        };
        let db = tauri::Manager::state::<crate::storage::Db>(&app);
        let data_dir = tauri::Manager::state::<crate::storage::DataDir>(&app);
        let conn = db.0.lock()?;
        let stored = store_cover(&conn, &data_dir.0, &book_id, &normalized)?;
        Ok(Some(StoredCover {
            cover_blob_key: cover_blob_key(&book_id),
            sha256: stored.sha256,
        }))
    })
    .await
}

/// Serve `rablob://localhost/cover/<bookId>` — the shelf's `<img src>`. The
/// URL the webview builds carries `?v=<sha256>`, so the response can be
/// cached forever: a re-extracted cover changes the key, never the bytes
/// behind an old one.
pub fn serve_blob<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::Manager;

    fn respond(status: u16, mime: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
        tauri::http::Response::builder()
            .status(status)
            .header("access-control-allow-origin", "*")
            .header("content-type", mime)
            .header("cache-control", "public, max-age=31536000, immutable")
            .body(body)
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
    }
    fn not_found() -> tauri::http::Response<Vec<u8>> {
        tauri::http::Response::builder()
            .status(404)
            .header("access-control-allow-origin", "*")
            .body(Vec::new())
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
    }

    let path = request.uri().path().trim_start_matches('/');
    // Two resources share the scheme: `cover/<bookId>` for shelf artwork and
    // `font/<sha256>` for imported font files (the reader's @font-face src).
    if let Some(font_id) = path.strip_prefix("font/") {
        return match crate::fonts::serve_font_blob(app, font_id) {
            Some((bytes, mime)) => respond(200, &mime, bytes),
            None => not_found(),
        };
    }
    // `book/<bookId>/<sha256>/<entry>`: one entry of a book's archive, which a
    // page of the reader loads as its image, stylesheet, font or media.
    // A book is untrusted content: its resources are typed as given, never
    // sniffed, and inert if anything opens one as a document.
    fn book_resource(resource: crate::book_files::Served) -> tauri::http::Response<Vec<u8>> {
        let (bytes, mime) = match resource {
            Ok(resource) => resource,
            // Why it was not served: gone (404) or damaged (422).
            Err(status) => {
                return tauri::http::Response::builder()
                    .status(status)
                    .header("access-control-allow-origin", "*")
                    .body(Vec::new())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
            }
        };
        tauri::http::Response::builder()
            .status(200)
            .header("access-control-allow-origin", "*")
            .header("content-type", mime)
            .header("x-content-type-options", "nosniff")
            .header(
                "content-security-policy",
                read_aware_store::book_archive::RESOURCE_CONTENT_POLICY,
            )
            .header("cache-control", "public, max-age=31536000, immutable")
            .body(bytes)
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
    }
    if let Some(resource) = path.strip_prefix("book/") {
        return book_resource(crate::book_archive::serve_book_resource(app, resource));
    }
    // `palm/<bookId>/<sha256>/…`: records, decompressed text and resources of
    // a Palm database book (MOBI, AZW3).
    if let Some(resource) = path.strip_prefix("palm/") {
        let query = request.uri().query().unwrap_or_default();
        return book_resource(crate::palm_book::serve_palm_resource(app, resource, query));
    }
    // Book ids are UUIDs, so anything outside that alphabet is not a lookup key.
    let Some(book_id) = path.strip_prefix("cover/") else {
        return not_found();
    };
    if book_id.is_empty()
        || !book_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return not_found();
    }
    let db = app.state::<crate::storage::Db>();
    let data_dir = app.state::<crate::storage::DataDir>();
    let Ok(conn) = db.0.lock() else {
        return not_found();
    };
    let key: String = match conn.query_row(
        &format!(
            "SELECT {} FROM books b WHERE b.id=?1",
            shown_cover_key_sql()
        ),
        [book_id],
        |row| row.get::<_, Option<String>>(0),
    ) {
        Ok(Some(key)) => key,
        Ok(None) => return not_found(),
        Err(rusqlite::Error::QueryReturnedNoRows) => return not_found(),
        Err(error) => {
            log::warn!("cover projection lookup failed: {error}");
            return not_found();
        }
    };
    let record = match get_blob_record_inner(&conn, &data_dir.0, &key) {
        Ok(Some(record)) => record,
        Ok(None) => return not_found(),
        Err(error) => {
            log::warn!("cover lookup failed for {key}: {error}");
            return not_found();
        }
    };
    drop(conn);
    let (file_path, info) = record;
    match std::fs::read(&file_path) {
        Ok(bytes) => {
            let mime = info
                .mime_type
                .or_else(|| image_mime(&bytes).map(str::to_owned))
                .unwrap_or_else(|| "application/octet-stream".to_owned());
            respond(200, &mime, bytes)
        }
        Err(error) => {
            log::warn!("cover read failed for {key}: {error}");
            not_found()
        }
    }
}
