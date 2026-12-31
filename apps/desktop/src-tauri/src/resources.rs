//! Ephemeral, unsynced resource snapshots. Only the trusted host calls these
//! commands; Workers receive owner-scoped public references, never paths/IDs.
use crate::error::CommandError;
use crate::save_targets::SaveTarget;
use crate::save_targets::{Delivery, SaveIo, SaveTargets};
use schemars::JsonSchema;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;
#[cfg(test)]
use tauri_plugin_dialog::FilePath;
#[path = "resources_context.rs"]
mod context;
#[path = "resource_directories.rs"]
pub mod directories;
#[path = "resource_external.rs"]
pub mod external;

const MAX_FILE: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 2 * MAX_FILE;
const MAX_CHUNK: usize = 1024 * 1024;
const MAX_HANDLES: usize = 64;
const LIFETIME: Duration = Duration::from_secs(3600);

struct Entry {
    file: File,
    size: u64,
    ready: bool,
    created: Instant,
    context_revision: Option<String>,
}
#[derive(Default)]
pub struct ResourceFiles(Mutex<HashMap<String, Entry>>);
#[derive(Serialize, JsonSchema)]
pub struct ResourceInfo {
    id: String,
    size: u64,
}
impl ResourceInfo {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
}

fn invalid(message: &str) -> CommandError {
    CommandError::new("ui/invalid-target", message)
}
fn missing() -> CommandError {
    CommandError::new("fs/not-found", "Resource expired or released")
}

/// Snapshots an open file as a sealed resource.
pub(crate) fn seal<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: File,
) -> Result<ResourceInfo, CommandError> {
    let scratch = scratch_dir(app)?;
    let resources = app.state::<ResourceFiles>();
    let mut entries = resources.0.lock()?;
    insert(&mut entries, &scratch, Some(source))
}

/// A sealed file lease for native consumers; expiry/release cannot invalidate the cloned descriptor.
pub(crate) fn reader<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
) -> Result<File, CommandError> {
    let resources = app.state::<ResourceFiles>();
    let mut entries = resources.0.lock()?;
    lease(&mut entries, id)
}

fn lease(entries: &mut HashMap<String, Entry>, id: &str) -> Result<File, CommandError> {
    prune(entries);
    let entry = entries.get_mut(id).ok_or_else(missing)?;
    if entry.context_revision.is_some() {
        return Err(invalid(
            "Context resources cannot be consumed as generic native files",
        ));
    }
    if !entry.ready {
        return Err(invalid("Seal the resource before importing"));
    }
    entry.file.seek(SeekFrom::Start(0))?;
    Ok(entry.file.try_clone()?)
}
fn quota() -> CommandError {
    CommandError::new("ui/unavailable", "Temporary resource quota exceeded")
}

fn prune(entries: &mut HashMap<String, Entry>) {
    entries.retain(|_, entry| entry.created.elapsed() < LIFETIME);
}
fn used(entries: &HashMap<String, Entry>) -> u64 {
    entries.values().map(|entry| entry.size).sum()
}
/// Where snapshot files live: the app's private cache, never the platform
/// default temp directory (see `native_path::private_cache_dir`).
pub(crate) fn scratch_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<PathBuf, CommandError> {
    crate::native_path::private_cache_dir(app, "resources")
}
/// Snapshots are anonymous files in `scratch` that never outlive their
/// handle: unlinked at creation on Unix, delete-on-close on Windows.
fn insert(
    entries: &mut HashMap<String, Entry>,
    scratch: &Path,
    source: Option<File>,
) -> Result<ResourceInfo, CommandError> {
    prune(entries);
    if entries.len() >= MAX_HANDLES {
        return Err(quota());
    }
    let budget = MAX_FILE.min(MAX_TOTAL.saturating_sub(used(entries)));
    std::fs::create_dir_all(scratch)
        .map_err(|error| CommandError::context("Failed to create the resource cache", error))?;
    let mut file = tempfile::tempfile_in(scratch)
        .map_err(|error| CommandError::context("Failed to create a resource snapshot", error))?;
    let ready = source.is_some();
    let size = if let Some(source) = source {
        let metadata = source.metadata()?;
        if !metadata.is_file() {
            return Err(invalid("Resource must be a regular file"));
        }
        if metadata.len() > budget {
            return Err(quota());
        }
        let copied = std::io::copy(&mut source.take(budget + 1), &mut file)?;
        if copied > budget {
            return Err(quota());
        }
        copied
    } else {
        0
    };
    let id = uuid::Uuid::new_v4().to_string();
    entries.insert(
        id.clone(),
        Entry {
            file,
            size,
            ready,
            created: Instant::now(),
            context_revision: None,
        },
    );
    Ok(ResourceInfo { id, size })
}
fn append(
    entries: &mut HashMap<String, Entry>,
    id: &str,
    offset: u64,
    bytes: &[u8],
) -> Result<u64, CommandError> {
    prune(entries);
    if bytes.len() > MAX_CHUNK {
        return Err(invalid("Resource chunk exceeds 1 MiB"));
    }
    let total = used(entries);
    let entry = entries.get_mut(id).ok_or_else(missing)?;
    if entry.ready || offset != entry.size {
        return Err(invalid("Resource is sealed or append offset changed"));
    }
    let next = entry.size + bytes.len() as u64;
    if next > MAX_FILE || total + bytes.len() as u64 > MAX_TOTAL {
        return Err(quota());
    }
    entry.file.seek(SeekFrom::Start(entry.size))?;
    if let Err(error) = entry.file.write_all(bytes) {
        // Retire a partially written file rather than promising a retryable offset.
        entries.remove(id);
        return Err(error.into());
    }
    entry.size = next;
    Ok(next)
}
fn read(
    entries: &mut HashMap<String, Entry>,
    id: &str,
    offset: u64,
    length: usize,
) -> Result<Vec<u8>, CommandError> {
    prune(entries);
    if length > MAX_CHUNK {
        return Err(invalid("Resource read exceeds 1 MiB"));
    }
    let entry = entries.get_mut(id).ok_or_else(missing)?;
    if !entry.ready || offset > entry.size {
        return Err(invalid("Resource is not sealed or range is invalid"));
    }
    let mut bytes = vec![0; (entry.size - offset).min(length as u64) as usize];
    entry.file.seek(SeekFrom::Start(offset))?;
    entry.file.read_exact(&mut bytes)?;
    Ok(bytes)
}
fn save(
    entries: &mut HashMap<String, Entry>,
    id: &str,
    io: &impl SaveIo,
    target: SaveTarget,
) -> Result<Delivery, CommandError> {
    prune(entries);
    let entry = entries.get_mut(id).ok_or_else(missing)?;
    if !entry.ready {
        return Err(invalid("Seal the resource before exporting"));
    }
    let source = &mut entry.file;
    io.publish(
        target,
        Box::new(|out| {
            source.seek(SeekFrom::Start(0))?;
            std::io::copy(source, out)?;
            Ok(())
        }),
    )
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_open_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
) -> Result<ResourceInfo, CommandError> {
    crate::storage::blocking("resource_open_file", move || {
        let source = crate::native_path::materialize(&app, &path)?;
        if !std::fs::metadata(&source.path)?.is_file() {
            return Err(invalid("Resource must be a regular file"));
        }
        let scratch = scratch_dir(&app)?;
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        insert(&mut entries, &scratch, Some(File::open(&source.path)?))
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_open_book<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    book_id: String,
) -> Result<Option<ResourceInfo>, CommandError> {
    crate::storage::blocking("resource_open_book", move || {
        let file = {
            let db = app.state::<crate::storage::Db>();
            let conn = db.0.lock()?;
            let data = app.state::<crate::storage::DataDir>();
            match read_aware_store::book_export::book_original(&conn, &data.0, &book_id)? {
                Some(original) => File::open(original.path)?,
                None => return Ok(None),
            }
        };
        let scratch = scratch_dir(&app)?;
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        insert(&mut entries, &scratch, Some(file)).map(Some)
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_create<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<ResourceInfo, CommandError> {
    crate::storage::blocking("resource_create", move || {
        let scratch = scratch_dir(&app)?;
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        insert(&mut entries, &scratch, None)
    })
    .await
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoverResourceInfo {
    #[serde(flatten)]
    resource: ResourceInfo,
    mime_type: String,
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_open_cover<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    book_id: String,
) -> Result<Option<CoverResourceInfo>, CommandError> {
    crate::storage::blocking("resource_open_cover", move || {
        let (file, mime_type) = {
            use rusqlite::OptionalExtension;
            let db = app.state::<crate::storage::Db>();
            let conn = db.0.lock()?;
            // The cover the book shows: the reader's, the file's or a provider's.
            let cover: Option<Option<String>> = conn
                .query_row(
                    &format!(
                        "SELECT {} FROM books b WHERE b.id=?1",
                        crate::covers::shown_cover_key_sql()
                    ),
                    [&book_id],
                    |row| row.get(0),
                )
                .optional()?;
            let key = cover.ok_or_else(|| {
                CommandError::new("reader/book-not-found", "Book no longer exists")
            })?;
            let Some(key) = key else {
                return Ok(None);
            };
            let data = app.state::<crate::storage::DataDir>();
            let Some((path, info)) = crate::storage::get_blob_record_inner(&conn, &data.0, &key)?
            else {
                return Ok(None);
            };
            (
                File::open(path)?,
                info.mime_type
                    .unwrap_or_else(|| "application/octet-stream".into()),
            )
        };
        let scratch = scratch_dir(&app)?;
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        Ok(Some(CoverResourceInfo {
            resource: insert(&mut entries, &scratch, Some(file))?,
            mime_type,
        }))
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_append<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<u64, CommandError> {
    let id = request
        .headers()
        .get("x-resource-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(missing)?
        .to_owned();
    let offset = request
        .headers()
        .get("x-resource-offset")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| invalid("Missing resource offset"))?;
    let bytes = crate::ipc::body_bytes(&request)
        .map_err(|error| invalid(&format!("Resource append requires a binary body: {error}")))?;
    crate::storage::blocking("resource_append", move || {
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        append(&mut entries, &id, offset, &bytes)
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_commit<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<(), CommandError> {
    crate::storage::blocking("resource_commit", move || {
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        prune(&mut entries);
        let entry = entries.get_mut(&id).ok_or_else(missing)?;
        entry.file.sync_all()?;
        entry.ready = true;
        Ok(())
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_commit_context<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    expected_read_revision: String,
) -> Result<(), CommandError> {
    crate::storage::blocking("resource_commit_context", move || {
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        let db = app.state::<crate::storage::Db>();
        let mut conn = db.0.lock()?;
        context::seal(&mut conn, &mut entries, &id, &expected_read_revision)
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_read<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    offset: u64,
    length: usize,
) -> Result<tauri::ipc::Response, CommandError> {
    crate::storage::blocking("resource_read", move || {
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        context::admit(&app, &mut entries, &id, |entries| {
            read(entries, &id, offset, length)
        })
        .map(tauri::ipc::Response::new)
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_save<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    token: String,
) -> Result<bool, CommandError> {
    crate::storage::blocking("resource_save", move || {
        // `token` is `export_choose_target`'s single-use grant; any write
        // attempt spends it.
        let target = app.state::<SaveTargets>().redeem(&token, Instant::now())?;
        let resources = app.state::<ResourceFiles>();
        let delivery = {
            let mut entries = resources.0.lock()?;
            context::admit(&app, &mut entries, &id, |entries| {
                save(entries, &id, &app, target)
            })?
        };
        // iOS only: the export picker must not open while the resource lock is
        // held. `false` = the user cancelled at the picker.
        match delivery {
            Delivery::Done => Ok(true),
            Delivery::Export(staged) => staged.present(&app),
        }
    })
    .await
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_release<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<(), CommandError> {
    crate::storage::blocking("resource_release", move || {
        app.state::<ResourceFiles>().0.lock()?.remove(&id);
        Ok(())
    })
    .await
}

#[cfg(test)]
#[path = "resources_ipc_tests.rs"]
mod ipc_tests;
#[cfg(test)]
mod tests {
    use super::*;
    use crate::save_targets::LocalFiles;
    #[test]
    fn importing_requires_a_sealed_lease_and_keeps_it_alive_after_release() {
        let scratch = tempfile::tempdir().unwrap();
        let mut entries = HashMap::new();
        let info = insert(&mut entries, scratch.path(), None).unwrap();
        append(&mut entries, &info.id, 0, b"import me").unwrap();
        assert!(lease(&mut entries, &info.id).is_err());
        entries.get_mut(&info.id).unwrap().ready = true;
        let mut file = lease(&mut entries, &info.id).unwrap();
        entries.remove(&info.id);
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"import me");
        assert!(lease(&mut entries, &info.id).is_err());
    }
    #[test]
    fn staged_bytes_are_bounded_sealed_and_atomically_exported() {
        let scratch = tempfile::tempdir().unwrap();
        let mut entries = HashMap::new();
        let info = insert(&mut entries, scratch.path(), None).unwrap();
        assert_eq!(append(&mut entries, &info.id, 0, b"hello").unwrap(), 5);
        assert!(append(&mut entries, &info.id, 0, b"again").is_err());
        assert!(read(&mut entries, &info.id, 0, 5).is_err());
        entries.get_mut(&info.id).unwrap().ready = true;
        assert_eq!(read(&mut entries, &info.id, 2, 20).unwrap(), b"llo");
        assert!(read(&mut entries, &info.id, 0, MAX_CHUNK + 1).is_err());
        assert!(append(&mut entries, &info.id, 5, b"!").is_err());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("output.txt");
        std::fs::write(&path, "previous").unwrap();
        assert!(matches!(
            save(
                &mut entries,
                &info.id,
                &LocalFiles::paths(),
                SaveTarget::Picked(FilePath::Path(path.clone())),
            )
            .unwrap(),
            Delivery::Done
        ));
        assert_eq!(std::fs::read(&path).unwrap(), b"hello");
        assert!(save(
            &mut entries,
            &info.id,
            &LocalFiles::paths(),
            SaveTarget::Picked(FilePath::Path(dir.path().join("missing/output")))
        )
        .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"hello");
    }
    #[test]
    fn selected_files_are_independent_snapshots_and_expire() {
        let scratch = tempfile::tempdir().unwrap();
        let mut entries = HashMap::new();
        let mut source = tempfile::NamedTempFile::new().unwrap();
        source.write_all(b"original").unwrap();
        let info = insert(
            &mut entries,
            scratch.path(),
            Some(File::open(source.path()).unwrap()),
        )
        .unwrap();
        std::fs::write(source.path(), "changed").unwrap();
        assert_eq!(read(&mut entries, &info.id, 0, 100).unwrap(), b"original");
        entries.get_mut(&info.id).unwrap().created = Instant::now() - LIFETIME;
        assert!(read(&mut entries, &info.id, 0, 1).is_err());
        assert!(entries.is_empty());
    }
    /// Android before 13 defaults temp files to unwritable /data/local/tmp,
    /// so snapshots must land in the directory the caller resolved.
    #[test]
    fn snapshots_are_created_in_the_given_scratch_directory_only() {
        let root = tempfile::tempdir().unwrap();
        let scratch = root.path().join("cache").join("resources");
        let mut entries = HashMap::new();
        let info = insert(&mut entries, &scratch, None).unwrap();
        assert!(scratch.is_dir());
        // Unlinked at creation on Unix (Windows lists it until it is closed).
        #[cfg(unix)]
        assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0);
        assert_eq!(append(&mut entries, &info.id, 0, b"kept").unwrap(), 4);

        // An unusable scratch directory fails the snapshot instead of
        // falling back to the platform temp directory.
        let blocked = root.path().join("not-a-directory");
        std::fs::write(&blocked, "file").unwrap();
        let Err(error) = insert(&mut entries, &blocked.join("resources"), None) else {
            panic!("a blocked scratch directory must fail the snapshot");
        };
        assert!(error
            .message
            .starts_with("Failed to create the resource cache"));
        assert_eq!(entries.len(), 1);
    }
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_store_plugin_asset<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    plugin_id: String,
    key: String,
    expected_revision: Option<String>,
    id: String,
    name: String,
    mime_type: String,
) -> Result<crate::storage::plugin_assets::PluginAssetReceipt, CommandError> {
    crate::storage::blocking("resource_store_plugin_asset", move || {
        // Clone the sealed input before locking SQLite, keeping the resource/DB
        // lock order separate from opens. Context exports cannot be persisted.
        let source = reader(&app, &id)?;
        let db = app.state::<crate::storage::Db>();
        let mut conn = db.0.lock()?;
        let dir = app.state::<crate::storage::DataDir>();
        let input = crate::storage::plugin_assets::AssetInput {
            filename: &name,
            mime: &mime_type,
            source,
        };
        crate::storage::plugin_assets::store_inner(
            &mut conn,
            &dir.0,
            &plugin_id,
            &key,
            expected_revision.as_deref(),
            input,
        )
    })
    .await
}
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssetResourceInfo {
    #[serde(flatten)]
    resource: ResourceInfo,
    name: String,
    mime_type: String,
}
#[crate::ipc::contract]
#[tauri::command]
pub async fn resource_open_plugin_asset<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    plugin_id: String,
    key: String,
    expected_revision: String,
) -> Result<AssetResourceInfo, CommandError> {
    crate::storage::blocking("resource_open_plugin_asset", move || {
        let (file, asset) = {
            let db = app.state::<crate::storage::Db>();
            let conn = db.0.lock()?;
            let dir = app.state::<crate::storage::DataDir>();
            crate::storage::plugin_assets::open_inner(
                &conn,
                &dir.0,
                &plugin_id,
                &key,
                &expected_revision,
            )?
        };
        let scratch = scratch_dir(&app)?;
        let resources = app.state::<ResourceFiles>();
        let mut entries = resources.0.lock()?;
        Ok(AssetResourceInfo {
            resource: insert(&mut entries, &scratch, Some(file))?,
            name: asset.name,
            mime_type: asset.mime_type,
        })
    })
    .await
}
