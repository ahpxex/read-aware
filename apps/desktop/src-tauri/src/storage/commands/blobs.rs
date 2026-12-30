//! IPC commands over `read_aware_store::storage::blobs`.
use crate::error::CommandError;
use crate::storage::*;
use tauri::Manager;

#[crate::ipc::contract]
#[tauri::command]
pub async fn put_blob<R: tauri::Runtime>(
    request: tauri::ipc::Request<'_>,
    app: AppHandle<R>,
) -> Result<BlobPutResult, CommandError> {
    let key = request
        .headers()
        .get(BLOB_KEY_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| format!("put_blob: missing {BLOB_KEY_HEADER} header"))?
        .to_string();
    let mime_type = request
        .headers()
        .get(BLOB_MIME_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_string());
    let data = crate::ipc::body_bytes(&request).map_err(|error| format!("put_blob: {error}"))?;
    crate::storage::blocking("put_blob", move || {
        let db = app.state::<Db>();
        let data_dir = app.state::<DataDir>();
        let conn = db.0.lock()?;
        put_blob_inner(&conn, &data_dir.0, &key, mime_type.as_deref(), &data)
    })
    .await
}

/// Returns the blob's bytes as a raw (non-JSON) IPC response. A missing key
/// yields an EMPTY body — the JS wrapper maps zero length back to `null`.
/// (A raw `Response` cannot express `Option`, and no real payload here is
/// zero-length: book files and derivatives are never empty.)
#[crate::ipc::contract]
#[tauri::command]
pub async fn get_blob<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<tauri::ipc::Response, CommandError> {
    crate::storage::blocking("get_blob", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        let conn = db.0.lock()?;
        get_blob_inner(&conn, &data_dir.0, &key).map(tauri::ipc::Response::new)
    })
    .await
}

/// Metadata-only lookup used to create a random-access book source in the
/// webview without first transferring the whole file.
#[crate::ipc::contract]
#[tauri::command]
pub async fn get_blob_info<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<Option<BlobInfo>, CommandError> {
    crate::storage::blocking("get_blob_info", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        let conn = db.0.lock()?;
        Ok(get_blob_record_inner(&conn, &data_dir.0, &key)?.map(|(_, info)| info))
    })
    .await
}

/// Read only one byte range from a managed blob. PDF.js drives this through
/// its range transport, so opening a large PDF no longer copies the entire
/// source file into WKWebView before the first page can render. A sync upload
/// names the content it is sending (`sha256`) and gets no bytes of another.
#[crate::ipc::contract]
#[tauri::command]
pub async fn get_blob_range<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    offset: u64,
    length: u64,
    sha256: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<Db>();
        let data_dir = app.state::<DataDir>();
        let conn = db.0.lock()?;
        get_blob_range_inner(&conn, &data_dir.0, &key, offset, length, sha256.as_deref())
    })
    .await
    .map_err(|e| format!("get_blob_range task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn delete_blob<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("delete_blob", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        let conn = db.0.lock()?;
        delete_blob_inner(&conn, &data_dir.0, &key)
    })
    .await
}

/// Stage a blob for chunked download and return its byte length.
/// 0 = no such key (same convention as `get_blob`'s empty body).
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_read_open<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<usize, CommandError> {
    crate::storage::blocking("blob_read_open", move || {
        let sessions = tauri::Manager::state::<BlobReadSessions>(&app);
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        let bytes = {
            let conn = db.0.lock()?;
            get_blob_inner(&conn, &data_dir.0, &key)?
        };
        let len = bytes.len();
        if len > 0 {
            sessions.0.lock()?.insert(key, bytes);
        }
        Ok(len)
    })
    .await
}

/// Return one chunk of a staged blob as a raw binary response.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_read_chunk<R: tauri::Runtime>(
    key: String,
    offset: usize,
    length: usize,
    app: tauri::AppHandle<R>,
) -> Result<tauri::ipc::Response, CommandError> {
    crate::storage::blocking("blob_read_chunk", move || {
        let sessions = tauri::Manager::state::<BlobReadSessions>(&app);
        let map = sessions.0.lock()?;
        let bytes = map
            .get(&key)
            .ok_or_else(|| format!("blob_read_chunk: no open session for {key}"))?;
        let start = offset.min(bytes.len());
        let end = offset.saturating_add(length).min(bytes.len());
        Ok(tauri::ipc::Response::new(bytes[start..end].to_vec()))
    })
    .await
}

/// Drop a staged download once the webview has pulled every chunk.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_read_close<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_read_close", move || {
        let sessions = tauri::Manager::state::<BlobReadSessions>(&app);
        sessions.0.lock()?.remove(&key);
        Ok(())
    })
    .await
}

/// Open (or reset) an upload buffer for `key`.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_write_open<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_write_open", move || {
        let sessions = tauri::Manager::state::<BlobWriteSessions>(&app);
        sessions.0.lock()?.insert(key, Vec::new());
        Ok(())
    })
    .await
}

/// Append one base64-encoded chunk to an open upload buffer.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_write_chunk<R: tauri::Runtime>(
    key: String,
    chunk_base64: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_write_chunk", move || {
        let sessions = tauri::Manager::state::<BlobWriteSessions>(&app);
        use base64::Engine;
        let chunk = base64::engine::general_purpose::STANDARD
            .decode(chunk_base64.as_bytes())
            .map_err(|e| format!("blob_write_chunk: invalid base64: {e}"))?;
        let mut map = sessions.0.lock()?;
        let buffer = map
            .get_mut(&key)
            .ok_or_else(|| format!("blob_write_chunk: no open session for {key}"))?;
        buffer.extend_from_slice(&chunk);
        Ok(())
    })
    .await
}

/// Append one raw-body chunk to an open upload buffer. The desktop twin of
/// `blob_write_chunk`: one 80MB `put_blob` body saturates the WKWebView main
/// thread for seconds, so large desktop uploads stream through this in slices
/// (the key rides the same header as `put_blob`).
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_write_chunk_raw<R: tauri::Runtime>(
    request: tauri::ipc::Request<'_>,
    app: AppHandle<R>,
) -> Result<(), CommandError> {
    let key = request
        .headers()
        .get(BLOB_KEY_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| format!("blob_write_chunk_raw: missing {BLOB_KEY_HEADER} header"))?
        .to_string();
    let chunk = crate::ipc::body_bytes(&request)
        .map_err(|error| format!("blob_write_chunk_raw: {error}"))?;
    crate::storage::blocking("blob_write_chunk_raw", move || {
        let sessions = app.state::<BlobWriteSessions>();
        let mut map = sessions.0.lock()?;
        let buffer = map
            .get_mut(&key)
            .ok_or_else(|| format!("blob_write_chunk_raw: no open session for {key}"))?;
        buffer.extend_from_slice(&chunk);
        Ok(())
    })
    .await
}

/// Persist an upload buffer through the regular blob store path.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_write_commit<R: tauri::Runtime>(
    key: String,
    mime_type: Option<String>,
    app: tauri::AppHandle<R>,
) -> Result<BlobPutResult, CommandError> {
    crate::storage::blocking("blob_write_commit", move || {
        let sessions = tauri::Manager::state::<BlobWriteSessions>(&app);
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        let data = sessions
            .0
            .lock()?
            .remove(&key)
            .ok_or_else(|| format!("blob_write_commit: no open session for {key}"))?;
        let conn = db.0.lock()?;
        put_blob_inner(&conn, &data_dir.0, &key, mime_type.as_deref(), &data)
    })
    .await
}

/// Discard an upload buffer after a failed transfer.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_write_abort<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_write_abort", move || {
        let sessions = tauri::Manager::state::<BlobWriteSessions>(&app);
        sessions.0.lock()?.remove(&key);
        Ok(())
    })
    .await
}

// --- Resumable sync downloads (storage::blob_downloads) ---
//
// The sync engine's chunked download lands each opened part in a staging
// file on disk, so a large book never sits whole in memory and a failed
// download resumes at the first part it lacks. Appends follow the transfer
// split above: raw-body slices on desktop, base64 slices on mobile.

/// Header carrying the download session token on raw-body appends.
const BLOB_DOWNLOAD_TOKEN_HEADER: &str = "x-blob-download-token";

/// What this device has heard of the relay's copies, read before the relay is
/// asked for a blob; the commit takes it back.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_basis<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<BlobDownloadBasis, CommandError> {
    crate::storage::blocking("blob_download_basis", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        blob_download_basis_inner(&conn)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_open<R: tauri::Runtime>(
    key: String,
    part_count: u32,
    version: Option<String>,
    app: tauri::AppHandle<R>,
) -> Result<BlobDownloadStart, CommandError> {
    crate::storage::blocking("blob_download_open", move || {
        let downloads = app.state::<BlobDownloads>();
        let data_dir = app.state::<DataDir>();
        downloads.open(&data_dir.0, &key, part_count, version.as_deref())
    })
    .await
}

/// Append one base64-encoded slice of the part in progress (mobile).
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_append<R: tauri::Runtime>(
    key: String,
    token: String,
    chunk_base64: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_download_append", move || {
        use base64::Engine;
        let chunk = base64::engine::general_purpose::STANDARD
            .decode(chunk_base64.as_bytes())
            .map_err(|e| format!("blob_download_append: invalid base64: {e}"))?;
        let downloads = app.state::<BlobDownloads>();
        let data_dir = app.state::<DataDir>();
        downloads.append(&data_dir.0, &key, &token, &chunk)
    })
    .await
}

/// Append one raw-body slice of the part in progress (desktop).
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_append_raw<R: tauri::Runtime>(
    request: tauri::ipc::Request<'_>,
    app: AppHandle<R>,
) -> Result<(), CommandError> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| format!("blob_download_append_raw: missing {name} header"))
    };
    let key = header(BLOB_KEY_HEADER)?;
    let token = header(BLOB_DOWNLOAD_TOKEN_HEADER)?;
    let chunk = crate::ipc::body_bytes(&request)
        .map_err(|error| format!("blob_download_append_raw: {error}"))?;
    crate::storage::blocking("blob_download_append_raw", move || {
        let downloads = app.state::<BlobDownloads>();
        let data_dir = app.state::<DataDir>();
        downloads.append(&data_dir.0, &key, &token, &chunk)
    })
    .await
}

/// Record a part as complete once all of its slices have arrived.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_seal_part<R: tauri::Runtime>(
    key: String,
    token: String,
    index: u32,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_download_seal_part", move || {
        let downloads = app.state::<BlobDownloads>();
        let data_dir = app.state::<DataDir>();
        downloads.seal_part(&data_dir.0, &key, &token, index)
    })
    .await
}

/// Move a complete download into the blob store through the registry; null
/// when the blob was replaced or removed here since `basis`.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_commit<R: tauri::Runtime>(
    key: String,
    token: String,
    mime_type: Option<String>,
    basis: BlobDownloadBasis,
    app: tauri::AppHandle<R>,
) -> Result<Option<BlobPutResult>, CommandError> {
    crate::storage::blocking("blob_download_commit", move || {
        let downloads = app.state::<BlobDownloads>();
        let db = app.state::<Db>();
        let data_dir = app.state::<DataDir>();
        let mut conn = db.0.lock()?;
        downloads.commit(
            &mut conn,
            &data_dir.0,
            &key,
            &token,
            mime_type.as_deref(),
            &basis,
        )
    })
    .await
}

/// Drop a staged download that will not be resumed.
#[crate::ipc::contract]
#[tauri::command]
pub async fn blob_download_discard<R: tauri::Runtime>(
    key: String,
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    crate::storage::blocking("blob_download_discard", move || {
        let downloads = app.state::<BlobDownloads>();
        let data_dir = app.state::<DataDir>();
        downloads.discard(&data_dir.0, &key)
    })
    .await
}

#[cfg(test)]
#[path = "blobs_tests.rs"]
mod tests;
