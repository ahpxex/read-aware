//! Folders the reader hands to one plugin, for as long as they like: it reads
//! and writes the files in them, across restarts, and nowhere else. The host
//! keeps the promises, not the plugin:
//!
//! - the reader chooses each folder in the system's own dialog. The webview
//!   never names a path, so it cannot give a plugin a folder nobody chose;
//! - a plugin reaches a folder only by the id this side recorded for it
//!   (`read_aware_store::storage::plugin_folders`), and only paths inside it.
//!   Hidden files and folders are not there for it: they hold other
//!   programs' settings, which some of them run as code;
//! - a write names the revision it replaces, or that nothing was there. A file
//!   another program changed since is refused (`plugin/folder-file-changed`);
//! - a folder that is not where it was is an error of its own
//!   (`plugin/folder-unavailable`), and is never created again.
//!
//! `resource_directories.rs` is the other way a plugin reads a folder: once,
//! for an hour, without keeping it.

mod directory;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod ios;

#[cfg(any(desktop, test))]
use crate::error::CODE_PLUGIN_FOLDER_NOT_ALLOWED;
use crate::error::{
    CommandError, CODE_PLUGIN_FOLDER_FILE_CHANGED, CODE_PLUGIN_FOLDER_TAKEN_BACK,
    CODE_PLUGIN_FOLDER_UNAVAILABLE,
};
use crate::resources::directories::{listing_page, relative_path, Entry, Page, Query};
use crate::resources::{self, ResourceInfo};
#[cfg(desktop)]
use crate::storage::DataDir;
use crate::storage::{self, blocking, Db};
use schemars::JsonSchema;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

/// More folders than this at once is a plugin that forgets what it asked for.
const MAX_FOLDERS: usize = 8;
/// The most a text read or written in one call holds; larger files go through a resource.
const MAX_TEXT: u64 = 8 * 1024 * 1024;

/// Writes look at a file and then replace it: one at a time, so that two of
/// them never both see the file they replace.
#[derive(Default)]
pub struct FolderWrites(Mutex<()>);

/// One of a plugin's folders.
#[derive(Serialize, JsonSchema, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginFolder {
    id: String,
    name: String,
    /// Where it is, for the reader's own settings page; a plugin is not told.
    path: Option<String>,
    /// `available`, `missing` (moved, deleted, or its disk is away) or
    /// `denied` (the system does not let the app in).
    state: &'static str,
}

/// What a write left behind: what the next one has to name.
#[derive(Serialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileRevision {
    revision: String,
    size: u64,
}

#[derive(Serialize, JsonSchema, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderText {
    text: String,
    revision: String,
    size: u64,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FolderResource {
    #[serde(flatten)]
    resource: ResourceInfo,
    revision: String,
}

/// What each platform does in an open folder. Paths are already checked
/// (`folder_path`); every method works on regular files below the folder only.
trait FolderFiles {
    /// The entries of one directory, and how many were left out as unnameable.
    fn entries(&self, relative: &str) -> Result<(Vec<Entry>, usize), CommandError>;
    /// The file, or none where there is nothing.
    fn open(&self, relative: &str) -> Result<Option<File>, CommandError>;
    /// Puts `source` at `relative`, whole or not at all where the platform can,
    /// making the folders on the way. `replaces` tells whether a file is there;
    /// with none, one that has appeared meanwhile is never replaced.
    fn write(
        &self,
        relative: &str,
        source: &mut dyn Read,
        replaces: bool,
    ) -> Result<(), CommandError>;
    fn remove(&self, relative: &str) -> Result<(), CommandError>;
    /// Moves a file; nothing is at `to`.
    fn rename(&self, from: &str, to: &str) -> Result<(), CommandError>;
}

/// A folder as its platform names it: a path on the desktop, a bookmark on
/// iOS, a document tree on Android.
struct Chosen {
    name: String,
    location: String,
    shown_path: Option<String>,
}

fn unavailable(message: impl std::fmt::Display) -> CommandError {
    CommandError::new(CODE_PLUGIN_FOLDER_UNAVAILABLE, message.to_string())
}
fn changed(relative: &str) -> CommandError {
    CommandError::new(
        CODE_PLUGIN_FOLDER_FILE_CHANGED,
        format!("{relative} is not the file the plugin last saw"),
    )
}
fn invalid(message: &str) -> CommandError {
    CommandError::new("ui/invalid-target", message)
}

/// A path below the folder a plugin may name: relative, bounded and with
/// nothing hidden on it.
fn folder_path(value: &str, root: bool) -> Result<&str, CommandError> {
    relative_path(value, root)?;
    if value.split('/').any(|part| part.starts_with('.')) {
        return Err(invalid("Hidden files are not a plugin's to touch"));
    }
    Ok(value)
}

/// Names what passes through it.
struct Hashed<'a> {
    source: &'a mut dyn Read,
    hash: Sha256,
    size: u64,
}
impl<'a> Hashed<'a> {
    fn new(source: &'a mut dyn Read) -> Self {
        Self {
            source,
            hash: Sha256::new(),
            size: 0,
        }
    }
    fn revision(self) -> FileRevision {
        FileRevision {
            revision: format!("sha256:{:x}", self.hash.finalize()),
            size: self.size,
        }
    }
}
impl Read for Hashed<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.source.read(buffer)?;
        self.hash.update(&buffer[..read]);
        self.size += read as u64;
        Ok(read)
    }
}

fn revision_of(mut source: impl Read) -> Result<FileRevision, CommandError> {
    let mut hashed = Hashed::new(&mut source);
    std::io::copy(&mut hashed, &mut std::io::sink())?;
    Ok(hashed.revision())
}

/// Reads a sealed resource from its start without moving the position other
/// readers of the same file share.
struct Positioned {
    file: File,
    offset: u64,
}
impl Read for Positioned {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        #[cfg(unix)]
        let read = std::os::unix::fs::FileExt::read_at(&self.file, buffer, self.offset)?;
        #[cfg(windows)]
        let read = std::os::windows::fs::FileExt::seek_read(&self.file, buffer, self.offset)?;
        self.offset += read as u64;
        Ok(read)
    }
}

/// Puts `source` in place of the file the plugin last saw there.
fn write_file(
    files: &dyn FolderFiles,
    relative: &str,
    source: &mut dyn Read,
    expected: Option<&str>,
) -> Result<FileRevision, CommandError> {
    let relative = folder_path(relative, false)?;
    expect(files, relative, expected)?;
    let mut hashed = Hashed::new(source);
    files.write(relative, &mut hashed, expected.is_some())?;
    Ok(hashed.revision())
}

/// Fails unless the file is the one the plugin last saw (`None`: none was there).
fn expect(
    files: &dyn FolderFiles,
    relative: &str,
    expected: Option<&str>,
) -> Result<(), CommandError> {
    let found = files.open(relative)?.map(revision_of).transpose()?;
    if found.as_ref().map(|found| found.revision.as_str()) == expected {
        Ok(())
    } else {
        Err(changed(relative))
    }
}

fn read_text(files: &dyn FolderFiles, relative: &str) -> Result<Option<FolderText>, CommandError> {
    let Some(file) = files.open(folder_path(relative, false)?)? else {
        return Ok(None);
    };
    if file.metadata()?.len() > MAX_TEXT {
        return Err(invalid(
            "Text files are read up to 8 MiB; open a larger one as a resource",
        ));
    }
    let mut bytes = Vec::new();
    file.take(MAX_TEXT + 1).read_to_end(&mut bytes)?;
    let size = bytes.len() as u64;
    if size > MAX_TEXT {
        return Err(invalid(
            "Text files are read up to 8 MiB; open a larger one as a resource",
        ));
    }
    let revision = format!("sha256:{:x}", Sha256::digest(&bytes));
    let text = String::from_utf8(bytes)
        .map_err(|_| invalid("The file is not text; open it as a resource"))?;
    Ok(Some(FolderText {
        text,
        revision,
        size,
    }))
}

fn remove_file(
    files: &dyn FolderFiles,
    relative: &str,
    expected: &str,
) -> Result<(), CommandError> {
    let relative = folder_path(relative, false)?;
    expect(files, relative, Some(expected))?;
    files.remove(relative)
}

fn move_file(
    files: &dyn FolderFiles,
    from: &str,
    to: &str,
    expected: &str,
) -> Result<(), CommandError> {
    let (from, to) = (folder_path(from, false)?, folder_path(to, false)?);
    expect(files, from, Some(expected))?;
    expect(files, to, None)?;
    files.rename(from, to)
}

/// The folder behind an id, opened. An id that is not this plugin's is one the
/// reader took back.
fn open<R: Runtime>(
    app: &AppHandle<R>,
    plugin_id: &str,
    id: &str,
) -> Result<Box<dyn FolderFiles>, CommandError> {
    let folder = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        storage::plugin_folder(&conn, plugin_id, id)?
    }
    .ok_or_else(|| {
        CommandError::new(
            CODE_PLUGIN_FOLDER_TAKEN_BACK,
            "The plugin does not have this folder",
        )
    })?;
    open_location(&folder.location, &resources::scratch_dir(app)?)
}

/// `scratch` is the app's own cache, for a platform that needs a file whole
/// before it writes it.
#[cfg_attr(not(target_os = "android"), allow(unused_variables))]
fn open_location(location: &str, scratch: &Path) -> Result<Box<dyn FolderFiles>, CommandError> {
    #[cfg(target_os = "android")]
    return Ok(Box::new(android::Tree::open(location, scratch)?));
    #[cfg(target_os = "ios")]
    return Ok(Box::new(directory::Directory::open(&ios::path(location)?)?));
    #[cfg(desktop)]
    return Ok(Box::new(directory::Directory::open(Path::new(location))?));
}

fn state_of(location: &str, scratch: &Path) -> Result<&'static str, CommandError> {
    match open_location(location, scratch) {
        Ok(_) => Ok("available"),
        Err(error) if error.code == CODE_PLUGIN_FOLDER_UNAVAILABLE => Ok("missing"),
        Err(error) if error.code == crate::error::CODE_FS_PERMISSION => Ok("denied"),
        Err(error) => Err(error),
    }
}

fn shown(folder: storage::PluginFolder, scratch: &Path) -> Result<PluginFolder, CommandError> {
    Ok(PluginFolder {
        state: state_of(&folder.location, scratch)?,
        id: folder.id,
        name: folder.name,
        path: folder.shown_path,
    })
}

/// Records the folder the reader chose for a plugin. `replaces` is a folder of
/// the plugin the reader now shows elsewhere (it was moved): it keeps its id.
/// A folder the plugin already has stays the one it is.
fn remember(
    conn: &rusqlite::Connection,
    plugin_id: &str,
    chosen: Chosen,
    replaces: Option<&str>,
) -> Result<storage::PluginFolder, CommandError> {
    let held = storage::plugin_folders(conn, plugin_id)?;
    if let Some(same) = held.iter().find(|folder| {
        folder.location == chosen.location && replaces.is_none_or(|id| id == folder.id)
    }) {
        return Ok(same.clone());
    }
    let moved = match replaces {
        None => None,
        Some(id) => Some(held.iter().find(|folder| folder.id == id).ok_or_else(|| {
            CommandError::new(
                CODE_PLUGIN_FOLDER_TAKEN_BACK,
                "The plugin does not have the folder to replace",
            )
        })?),
    };
    if moved.is_none() && held.len() >= MAX_FOLDERS {
        return Err(CommandError::new(
            "plugin/quota-exceeded",
            "A plugin has at most eight folders",
        ));
    }
    let folder = storage::PluginFolder {
        id: moved.map_or_else(
            || uuid::Uuid::new_v4().to_string(),
            |folder| folder.id.clone(),
        ),
        plugin_id: plugin_id.to_owned(),
        name: chosen.name,
        location: chosen.location,
        shown_path: chosen.shown_path,
        created_at: moved.map_or_else(
            || jiff::Timestamp::now().to_string(),
            |folder| folder.created_at.clone(),
        ),
    };
    storage::put_plugin_folder(conn, &folder)?;
    Ok(folder)
}

/// The app's own data is no plugin's: neither a folder that holds it (the home
/// folder does) nor one inside it.
#[cfg(any(desktop, test))]
fn choose_path(path: &Path, data_dir: &Path) -> Result<Chosen, CommandError> {
    let found = |path: &Path| {
        path.canonicalize().map_err(|error| {
            CommandError::context(&format!("Failed to find folder {}", path.display()), error)
        })
    };
    let (path, data) = (found(path)?, found(data_dir)?);
    if path.starts_with(&data) || data.starts_with(&path) {
        return Err(CommandError::new(
            CODE_PLUGIN_FOLDER_NOT_ALLOWED,
            "The chosen folder holds ReadAware's own data",
        ));
    }
    let location = path
        .to_str()
        .ok_or_else(|| invalid("The folder's path is not text"))?;
    let location = plain_path(location);
    Ok(Chosen {
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&location)
            .to_owned(),
        shown_path: Some(location.clone()),
        location,
    })
}

/// Without the `\\?\` Windows puts before a path it resolved, which no reader writes.
#[cfg(any(desktop, test))]
fn plain_path(path: &str) -> String {
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(path).to_owned()
}

/// Keeps the folder the reader chose as the plugin's own.
fn hand_over<R: Runtime>(
    app: &AppHandle<R>,
    chosen: Chosen,
    plugin_id: &str,
    replaces: Option<&str>,
) -> Result<PluginFolder, CommandError> {
    let folder = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        remember(&conn, plugin_id, chosen, replaces)?
    };
    shown(folder, &resources::scratch_dir(app)?)
}

/// Lets the reader choose a folder for the plugin; none when they cancel.
#[cfg(desktop)]
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_choose(
    app: AppHandle,
    window: tauri::Window,
    plugin_id: String,
    title: String,
    replaces: Option<String>,
) -> Result<Option<PluginFolder>, CommandError> {
    let Some(path) = crate::folder_dialog::pick_folder(&app, &window, title).await? else {
        return Ok(None);
    };
    // Finding the folder may wait for a drive on the network.
    blocking("plugin_folder_choose", move || {
        let chosen = choose_path(&path, &app.state::<DataDir>().0)?;
        hand_over(&app, chosen, &plugin_id, replaces.as_deref()).map(Some)
    })
    .await
}

/// Lets the reader choose a folder for the plugin; none when they cancel.
#[cfg(mobile)]
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_choose(
    app: AppHandle,
    window: tauri::Window,
    plugin_id: String,
    title: String,
    replaces: Option<String>,
) -> Result<Option<PluginFolder>, CommandError> {
    // The system's own picker has no title of ours.
    let _ = (window, title);
    #[cfg(target_os = "android")]
    let chosen = android::pick().await?;
    #[cfg(target_os = "ios")]
    let chosen = ios::pick().await?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    blocking("plugin_folder_choose", move || {
        hand_over(&app, chosen, &plugin_id, replaces.as_deref()).map(Some)
    })
    .await
}

/// A plugin's folders, and whether each can be reached now.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folders_list<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
) -> Result<Vec<PluginFolder>, CommandError> {
    blocking("plugin_folders_list", move || {
        let folders = {
            let db = app.state::<Db>();
            let conn = db.0.lock()?;
            storage::plugin_folders(&conn, &plugin_id)?
        };
        let scratch = resources::scratch_dir(&app)?;
        folders
            .into_iter()
            .map(|folder| shown(folder, &scratch))
            .collect()
    })
    .await
}

/// Takes a folder back from its plugin. The files in it stay.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_take_back<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
) -> Result<(), CommandError> {
    blocking("plugin_folder_take_back", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        let Some(folder) = storage::plugin_folder(&conn, &plugin_id, &id)? else {
            return Ok(());
        };
        storage::forget_plugin_folder(&conn, &plugin_id, &id)?;
        #[cfg(mobile)]
        if !storage::plugin_folder_in_use(&conn, &folder.location)? {
            #[cfg(target_os = "android")]
            android::give_up(&folder.location);
            #[cfg(target_os = "ios")]
            ios::give_up(&folder.location);
        }
        #[cfg(desktop)]
        drop(folder);
        Ok(())
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_entries<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    query: Query,
) -> Result<Page, CommandError> {
    blocking("plugin_folder_entries", move || {
        let relative = query.relative_path().to_owned();
        let (entries, left_out) =
            open(&app, &plugin_id, &id)?.entries(folder_path(&relative, true)?)?;
        listing_page(&id, query, entries, left_out)
    })
    .await
}

/// A file's text with its revision; none where there is no such file.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_read_text<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    relative_path: String,
) -> Result<Option<FolderText>, CommandError> {
    blocking("plugin_folder_read_text", move || {
        read_text(&*open(&app, &plugin_id, &id)?, &relative_path)
    })
    .await
}

/// A file's bytes as a sealed resource, with its revision.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_open_file<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    relative_path: String,
) -> Result<Option<FolderResource>, CommandError> {
    blocking("plugin_folder_open_file", move || {
        let files = open(&app, &plugin_id, &id)?;
        let Some(source) = files.open(folder_path(&relative_path, false)?)? else {
            return Ok(None);
        };
        let resource = resources::seal(&app, source)?;
        // Of the copy, which is what the plugin reads.
        let sealed = resources::reader(&app, resource.id())?;
        Ok(Some(FolderResource {
            revision: revision_of(sealed)?.revision,
            resource,
        }))
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_write_text<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    relative_path: String,
    text: String,
    expected: Option<String>,
) -> Result<FileRevision, CommandError> {
    blocking("plugin_folder_write_text", move || {
        if text.len() as u64 > MAX_TEXT {
            return Err(invalid(
                "Text files are written up to 8 MiB; write a larger one from a resource",
            ));
        }
        let writes = app.state::<FolderWrites>();
        let _one = writes.0.lock()?;
        let files = open(&app, &plugin_id, &id)?;
        write_file(
            &*files,
            &relative_path,
            &mut text.as_bytes(),
            expected.as_deref(),
        )
    })
    .await
}

/// Writes a sealed resource of the plugin's into the folder.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_write_resource<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    relative_path: String,
    resource_id: String,
    expected: Option<String>,
) -> Result<FileRevision, CommandError> {
    blocking("plugin_folder_write_resource", move || {
        let writes = app.state::<FolderWrites>();
        let _one = writes.0.lock()?;
        let files = open(&app, &plugin_id, &id)?;
        let mut source = Positioned {
            file: resources::reader(&app, &resource_id)?,
            offset: 0,
        };
        write_file(&*files, &relative_path, &mut source, expected.as_deref())
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_remove_file<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    relative_path: String,
    expected: String,
) -> Result<(), CommandError> {
    blocking("plugin_folder_remove_file", move || {
        let writes = app.state::<FolderWrites>();
        let _one = writes.0.lock()?;
        remove_file(&*open(&app, &plugin_id, &id)?, &relative_path, &expected)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_folder_move_file<R: Runtime>(
    app: AppHandle<R>,
    plugin_id: String,
    id: String,
    from: String,
    to: String,
    expected: String,
) -> Result<(), CommandError> {
    blocking("plugin_folder_move_file", move || {
        let writes = app.state::<FolderWrites>();
        let _one = writes.0.lock()?;
        move_file(&*open(&app, &plugin_id, &id)?, &from, &to, &expected)
    })
    .await
}

#[cfg(test)]
mod tests;
