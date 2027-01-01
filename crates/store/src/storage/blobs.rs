//! The blob store: book files and derivatives.
//!
//! BYTES live on the filesystem under `<app_data>/blobs/`, book files possibly
//! in a folder the reader chose (`book_storage.rs`); SQLite holds only the
//! `blob_objects` registry (key, kind, sha256, size, storage_uri). Also
//! carries the staged chunked transfers mobile needs, where the IPC bridge
//! cannot move multi-megabyte payloads in one response.
//!
//! Split out of `storage/mod.rs`; `use super::*` keeps the shared types in
//! scope, so this is a move rather than a rewrite.
use super::*;
use crate::error::CommandError;
use schemars::JsonSchema;

// --- Filesystem blob store ----------------------------------------------------
//
// Bytes live as ordinary files under `<data_dir>/blobs/`; SQLite keeps only the
// `blob_objects` registry row (kind, mime, size, sha256, storage_uri) plus the
// `blob_sync_state` outbox. Payloads still cross the IPC bridge RAW
// (`tauri::ipc::Request` / `Response`), never as JSON — a serde `Vec<u8>` would
// serialize a book file into a JSON array of numbers, which froze the webview
// main thread on large books.

/// Header carrying the blob key on raw-body `put_blob` requests (the body is
/// the payload itself, so the key can't ride in JSON args).
pub const BLOB_KEY_HEADER: &str = "x-blob-key";
/// Optional header carrying the payload MIME type on `put_blob` requests.
pub const BLOB_MIME_HEADER: &str = "x-blob-mime";

/// Map a blob key's prefix to its registry `kind` and whether it should sync
/// to the relay (font caches are re-downloadable; everything else is user data).
/// Also used by `apply`'s blob-manifest materialization, so a replayed manifest
/// row and a locally-written registry row can never disagree on kind.
pub fn blob_kind(key: &str) -> (&'static str, bool) {
    match key.split(':').next() {
        Some("bookfile") => ("book_source", true),
        Some("cover") => ("cover_image", true),
        Some("pluginasset") => ("plugin_asset", false),
        Some("font") => ("font_face", false),
        // User-imported font files — real user data, synced like book sources.
        Some("userfont") => ("user_font", true),
        // Extracted text cache — derivable from the book file, never synced.
        Some("booktext") => ("book_text", false),
        // Projection checkpoints (storage/checkpoints.rs): device-local by
        // default; the ONE cut for publishing is uploaded explicitly by the
        // engine, never through the outbox.
        Some("snapshot") => ("checkpoint", false),
        _ => ("unknown", true),
    }
}

/// Filesystem-safe file name for a blob key: percent-encode every byte outside
/// `[A-Za-z0-9._-]`. Injective (no two keys share a file) and reversible, so a
/// stray file in `blobs/` can always be traced back to its key.
pub fn blob_file_name(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    for byte in key.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-' => out.push(byte as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlobPutResult {
    pub sha256: String,
    pub byte_size: i64,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlobInfo {
    pub byte_size: u64,
    pub mime_type: Option<String>,
    pub sha256: Option<String>,
}

pub fn put_blob_inner(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
    mime_type: Option<&str>,
    data: &[u8],
) -> Result<BlobPutResult, CommandError> {
    let place = new_blob_place(conn, data_dir, key)?;
    // Write-then-rename so a crash mid-write never leaves a torn blob behind
    // a committed registry row.
    let tmp_path = place.staged(data_dir, key);
    let final_path = place.file(data_dir, key);
    std::fs::write(&tmp_path, data)?;
    std::fs::rename(&tmp_path, &final_path)?;

    let sha256 = format!("{:x}", Sha256::digest(data));
    let byte_size = data.len() as i64;
    register_blob_inner(conn, key, mime_type, byte_size, sha256, &place)
}

/// Record that this device holds the bytes of `key`, in the file `place`
/// names for it.
pub fn register_blob_inner(
    conn: &Connection,
    key: &str,
    mime_type: Option<&str>,
    byte_size: i64,
    sha256: String,
    place: &BlobPlace,
) -> Result<BlobPutResult, CommandError> {
    let (kind, sync_required) = blob_kind(key);
    let storage_uri = format!("blobs/{}", blob_file_name(key));
    super::book_storage::settle_place(conn, key, place)?;
    // What the registry already says about this key — the bytes may not be
    // new to the RELAY even when they are new to this device: a manifest row
    // (replayed from another device's import, sha known, no bytes) that a
    // local import just supplied, or a re-put of identical content. Those
    // must not re-upload the file; the verify phase's HEAD settles them.
    let prior: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT sha256, push_state FROM blob_objects bo
               LEFT JOIN blob_sync_state bs ON bs.blob_key = bo.key
              WHERE bo.key = ?1 AND bo.deleted_at IS NULL",
            params![key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(CommandError::from(other)),
        })?;
    let same_content = prior
        .as_ref()
        .and_then(|(prior_sha, _)| prior_sha.as_deref())
        .is_some_and(|prior_sha| prior_sha == sha256.as_str());
    let next_state = match &prior {
        // Identical bytes: whatever the relay knew stays true. A confirmed
        // row stays confirmed, and bytes that still owe a push go on owing
        // it: the relay may hold what this key named before them (a cover
        // chosen, then chosen again before it was sent), and its answer
        // gives sizes, which two covers can share. Only a row nobody has
        // settled asks the relay before pushing.
        Some((_, state)) if same_content => match state.as_deref() {
            Some("synced") => "synced",
            Some("pending" | "failed" | "rejected") => "pending",
            _ => "unverified",
        },
        // Changed content, or a key the registry never saw: owes a push.
        _ => "pending",
    };
    conn.execute(
        "INSERT INTO blob_objects
            (key, kind, mime_type, byte_size, sha256, storage_uri, sync_required, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(key) DO UPDATE SET
            kind = excluded.kind,
            mime_type = COALESCE(excluded.mime_type, blob_objects.mime_type),
            byte_size = excluded.byte_size,
            sha256 = excluded.sha256,
            storage_uri = excluded.storage_uri,
            sync_required = excluded.sync_required,
            deleted_at = NULL",
        params![
            key,
            kind,
            mime_type,
            byte_size,
            sha256,
            storage_uri,
            sync_required as i64
        ],
    )?;
    if sync_required {
        // (Re)writes decide the outbox by CONTENT: changed bytes push again,
        // identical bytes never do.
        conn.execute(
            "INSERT INTO blob_sync_state (blob_key, push_state, updated_at)
             VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(blob_key) DO UPDATE SET
                push_state = excluded.push_state,
                pushed_at = CASE WHEN excluded.push_state = 'synced' THEN pushed_at ELSE NULL END,
                last_error = NULL,
                updated_at = excluded.updated_at",
            params![key, next_state],
        )?;
    }
    Ok(BlobPutResult { sha256, byte_size })
}

/// Copy a file to `place` (from `new_blob_place`) under `key` and return its
/// size. `std::fs::copy` deliberately stays
/// intact: it uses fclonefileat/fcopyfile on macOS, copy_file_range on Linux,
/// and CopyFileEx on Windows instead of forcing every platform through a
/// userspace read/write loop. Hashing is the caller's business (the import
/// path hashes the SOURCE once, before deciding whether to copy at all).
pub fn copy_blob_file(
    data_dir: &Path,
    place: &BlobPlace,
    key: &str,
    source_path: &Path,
) -> Result<i64, CommandError> {
    let tmp_path = place.staged(data_dir, key);
    let final_path = place.file(data_dir, key);
    let staged = std::fs::copy(source_path, &tmp_path)
        .and_then(|byte_size| std::fs::rename(&tmp_path, &final_path).map(|()| byte_size));
    match staged {
        Ok(byte_size) => Ok(byte_size as i64),
        Err(error) => {
            let _ = std::fs::remove_file(&tmp_path);
            place.require()?;
            Err(CommandError::context(
                &format!("Failed to copy selected book {}", source_path.display()),
                error,
            ))
        }
    }
}

/// A blob's bytes where this device keeps them, as the registry has it:
/// `sha256` is empty on rows from before digests were kept.
pub fn blob_file(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<Option<(PathBuf, BlobInfo)>, CommandError> {
    let record: Option<(String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT storage_uri, mime_type, sha256 FROM blob_objects
             WHERE key = ?1 AND deleted_at IS NULL AND storage_uri IS NOT NULL",
            params![key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(CommandError::from(other)),
        })?;
    let Some((storage_uri, mime_type, sha256)) = record else {
        return Ok(None);
    };

    let relative = Path::new(&storage_uri);
    if relative.is_absolute()
        || relative.components().any(|component| {
            matches!(
                component,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
    {
        return Err(CommandError::internal(format!(
            "Invalid managed blob path for {key}"
        )));
    }

    let place = blob_place(conn, key)?;
    let path = match &place {
        BlobPlace::Library => data_dir.join(relative),
        BlobPlace::Folder(_) => place.file(data_dir, key),
    };
    let metadata = match std::fs::metadata(&path) {
        Ok(metadata) => metadata,
        Err(e) => {
            // A drive that is away is not a missing file.
            place.require()?;
            if e.kind() == std::io::ErrorKind::NotFound {
                return Ok(None);
            }
            return Err(e.into());
        }
    };
    Ok(Some((
        path,
        BlobInfo {
            byte_size: metadata.len(),
            mime_type,
            sha256: sha256.filter(|value| !value.is_empty()),
        },
    )))
}

/// [`blob_file`] with its digest, which an older row is given here.
pub fn get_blob_record_inner(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<Option<(PathBuf, BlobInfo)>, CommandError> {
    let Some((path, mut info)) = blob_file(conn, data_dir, key)? else {
        return Ok(None);
    };
    if info.sha256.is_none() {
        // The same streaming hasher import uses: its immutable content revision.
        let (hash, _) = crate::import::hash_file(&path)?;
        conn.execute(
            "UPDATE blob_objects SET sha256 = ?1 WHERE key = ?2",
            params![hash, key],
        )?;
        info.sha256 = Some(hash);
    }
    Ok(Some((path, info)))
}

/// Empty vec means "no such blob" (the raw-response contract; no real payload
/// is zero-length). A registry row whose file went missing is treated the same.
pub fn get_blob_inner(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<Vec<u8>, CommandError> {
    let Some((path, _)) = get_blob_record_inner(conn, data_dir, key)? else {
        return Ok(Vec::new());
    };
    Ok(std::fs::read(path)?)
}

/// `length` bytes from `offset`; empty past the end or without the blob. With
/// `sha256`, bytes of that content only: a blob that holds another by now gives
/// none. The caller's lock on `conn` covers the check and the read, which two
/// calls around the read could not: the blob may be replaced and put back in
/// between.
pub fn get_blob_range_inner(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
    offset: u64,
    length: u64,
    sha256: Option<&str>,
) -> Result<Vec<u8>, CommandError> {
    let Some((path, info)) = get_blob_record_inner(conn, data_dir, key)? else {
        return Ok(Vec::new());
    };
    if sha256.is_some() && sha256 != info.sha256.as_deref() {
        return Ok(Vec::new());
    }
    if offset >= info.byte_size || length == 0 {
        return Ok(Vec::new());
    }

    let read_len = length.min(info.byte_size - offset);
    let capacity = usize::try_from(read_len)
        .map_err(|_| format!("Requested blob range is too large: {read_len} bytes"))?;
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::with_capacity(capacity);
    file.take(read_len).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Remove the bytes and tombstone the registry row (`deleted_at` set,
/// `storage_uri` cleared, outbox row dropped). The tombstone keeps sync and
/// backup-restore from resurrecting a deliberately deleted file.
pub fn delete_blob_inner(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<(), CommandError> {
    let storage_uri: Option<String> = conn
        .query_row(
            "SELECT storage_uri FROM blob_objects WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(CommandError::from(other)),
        })?;
    if let Some(uri) = storage_uri {
        if is_book_file(key) {
            super::book_storage::release_file(conn, data_dir, key)?;
        } else {
            match std::fs::remove_file(data_dir.join(&uri)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
    }
    conn.execute(
        "UPDATE blob_objects SET
            deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            storage_uri = NULL
         WHERE key = ?1",
        params![key],
    )?;
    conn.execute(
        "DELETE FROM blob_sync_state WHERE blob_key = ?1",
        params![key],
    )?;
    // A half-finished download of the deleted file has nothing left to finish.
    remove_staged_download(data_dir, key)?;
    Ok(())
}

/// Remove the `booktext:` blobs of the derived text's old home (before v69):
/// their files, then their rows. Derived and never synced, they leave no
/// tombstone. Idempotent and cheap when there are none; a pass a crash cut
/// short is finished at the next opening.
pub fn purge_legacy_book_text(conn: &Connection, data_dir: &Path) -> Result<(), CommandError> {
    let uris: Vec<Option<String>> = {
        let mut stmt =
            conn.prepare("SELECT storage_uri FROM blob_objects WHERE key LIKE 'booktext:%'")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    for uri in uris.into_iter().flatten() {
        match std::fs::remove_file(data_dir.join(&uri)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(CommandError::context("removing legacy book text", e)),
        }
    }
    conn.execute(
        "DELETE FROM blob_sync_state WHERE blob_key LIKE 'booktext:%'",
        [],
    )?;
    conn.execute("DELETE FROM blob_objects WHERE key LIKE 'booktext:%'", [])?;
    Ok(())
}

/// One-time data migration: move any bytes still inline in the pre-v3 `blobs`
/// table out to `<data_dir>/blobs/` files + `blob_objects` rows, then drop the
/// table. Runs on every boot but is a no-op once the table is gone. Idempotent
/// under crashes: file writes are keyed deterministically and registry rows are
/// upserts, so a re-run after a partial pass simply overwrites its own work
/// before dropping the table.
pub fn externalize_inline_blobs(conn: &Connection, data_dir: &Path) -> Result<(), CommandError> {
    let has_inline_table: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blobs')",
        [],
        |row| row.get(0),
    )?;
    if !has_inline_table {
        return Ok(());
    }
    {
        let mut stmt = conn.prepare("SELECT key, data FROM blobs")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        for row in rows {
            let (key, data) = row?;
            // Derived text no longer lives in the blob store (v69).
            if key.starts_with("booktext:") {
                continue;
            }
            put_blob_inner(conn, data_dir, &key, None, &data)?;
        }
    }
    conn.execute_batch("DROP TABLE blobs;")?;
    // The inline pages are gone but the file doesn't shrink by itself; with the
    // library's book bytes leaving the database this is the one reclaim that is
    // actually worth a VACUUM.
    conn.execute_batch("VACUUM;")?;
    // VACUUM may renumber the implicit rowids the annotation FTS index is
    // keyed by (schema v29).
    rebuild_annotations_fts(conn)?;
    Ok(())
}

/// Open (creating if needed) the library database in `dir` (the desktop app
/// passes its OS app-data dir; the CLI the library it was pointed at), apply
/// the connection PRAGMA baseline (WAL et al — see `apply_connection_pragmas`),
/// and ensure the device identity row.
///
/// Startup maintenance (finishing an interrupted full restore, migrations, the
/// legacy cover and inline-blob passes) rewrites the schema and blob files, so
/// it runs only with the library to this process alone: `lock` is taken
/// exclusively for it, waiting for other ReadAware processes or failing with
/// `store/in-use` per `wait`. With nothing due, the database opens beside
/// other processes. A database a newer build migrated is refused with
/// `store/schema-newer`.
pub fn init_db(
    dir: &Path,
    lock: &super::StoreLock,
    wait: super::Wait,
) -> Result<Connection, CommandError> {
    std::fs::create_dir_all(dir)?;
    let mut conn = Connection::open(dir.join("read-aware.db"))?;
    apply_connection_pragmas(&conn)?;
    register_sql_functions(&conn)?;
    let version = schema_version(&conn)?;
    ensure_schema_supported(version)?;
    if version < SCHEMA_VERSION || super::backup_restore_files::recovery_pending(dir)? {
        let alone = match lock.exclusive(super::Wait::Fail)? {
            Some(alone) => alone,
            None if wait == super::Wait::Block => {
                log::warn!(
                    "library maintenance is waiting for other ReadAware processes to close it"
                );
                lock.exclusive(super::Wait::Block)?
                    .ok_or_else(|| CommandError::internal("blocking exclusive lock returned none"))?
            }
            None => {
                return Err(super::store_lock::in_use(
                    "The library needs maintenance (an update or an interrupted restore) and is open in another ReadAware process",
                ))
            }
        };
        // Resolve an interrupted full restore before migration helpers can read
        // or rewrite its blob files, and before the frontend hydrates settings.
        super::backup_restore_files::recover(&mut conn, dir).map_err(|error| {
            log::error!("full backup file recovery failed: {error}");
            error
        })?;
        // Covers moved out of the books table (v24/v25). The data-URL rows must
        // be lifted into the blob store while both column sets exist, so the
        // migrations pause at v24 for that pass and finish afterwards.
        run_migrations_up_to(&mut conn, COVER_PROJECTION_VERSION)?;
        materialize_legacy_covers(&conn, dir)?;
        run_migrations(&mut conn)?;
        externalize_inline_blobs(&conn, dir)?;
        drop(alone);
    }
    // Derived text moved to book-text/ (v69). Its old `booktext:` blobs are
    // dropped at every opening, not only on upgrade: restoring an archive
    // written before v69 brings them back, and nothing reads them any more.
    purge_legacy_book_text(&conn, dir)?;
    prune_stale_blob_downloads(dir, STALE_BLOB_DOWNLOAD_AGE);
    ensure_local_device(&conn)?;
    Ok(conn)
}

/// Lift pre-v24 inline covers (`books.cover_url` data URLs) into `cover:`
/// blobs and point `cover_status`/`cover_blob_key` at them. No-op once the
/// column is gone (v25) or no row is marked 'legacy'. A row whose cover blob
/// already exists locally (imports since coverExtracted had a producer wrote
/// both) just gets its status flipped; undecodable data URLs fall back to
/// 'unchecked' so the engine job re-extracts from the book file.
///
/// The `book.coverExtracted` events these rows lack are synthesized by the
/// boot-time genesis pass (platform/event-genesis.ts), which reads the
/// projection this pass leaves behind.
pub fn materialize_legacy_covers(conn: &Connection, data_dir: &Path) -> Result<(), CommandError> {
    let has_cover_url: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('books') WHERE name = 'cover_url')",
        [],
        |row| row.get(0),
    )?;
    if !has_cover_url {
        return Ok(());
    }
    let legacy: Vec<(String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, cover_url FROM books WHERE cover_status = 'legacy' AND cover_url IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if legacy.is_empty() {
        return Ok(());
    }
    let mut lifted = 0usize;
    for (book_id, data_url) in legacy {
        let key = crate::covers::cover_blob_key(&book_id);
        let already_stored = get_blob_record_inner(conn, data_dir, &key)?.is_some();
        let stored = already_stored
            || crate::covers::cover_from_data_url(&data_url)
                .as_ref()
                .and_then(crate::covers::normalize_cover)
                .map(|cover| crate::covers::store_cover(conn, data_dir, &book_id, &cover))
                .transpose()?
                .is_some();
        if stored {
            conn.execute(
                "UPDATE books SET cover_status = 'ready', cover_blob_key = ?2, cover_url = NULL
                  WHERE id = ?1",
                params![book_id, key],
            )?;
            lifted += 1;
        } else {
            conn.execute(
                "UPDATE books SET cover_status = 'unchecked', cover_url = NULL WHERE id = ?1",
                params![book_id],
            )?;
        }
    }
    log::info!("lifted {lifted} inline cover(s) into the blob store");
    Ok(())
}

// --- Blob commands (book files + derivatives) ---

// --- Staged blob transfers (mobile) ---
//
// The raw-body/raw-response fast paths above don't exist on Android: the
// WebView never exposes POST bodies (uploads fall back to a JSON number
// array — parsing tens of millions of array elements stalls for minutes on a
// whole book), and IPC responses are injected via `evaluateJavascript`, which
// chokes on multi-megabyte payloads. Mirroring the `book_read_*` commands in
// lib.rs, mobile moves blobs through small staged chunks instead: downloads
// pull raw-response slices; uploads push base64 strings (one JSON string
// parses orders of magnitude faster than the number-array fallback).

/// Blobs staged for chunked download, keyed by blob key.
#[derive(Default)]
pub struct BlobReadSessions(pub Mutex<std::collections::HashMap<String, Vec<u8>>>);

/// Upload buffers accumulating base64 chunks until commit, keyed by blob key.
#[derive(Default)]
pub struct BlobWriteSessions(pub Mutex<std::collections::HashMap<String, Vec<u8>>>);
