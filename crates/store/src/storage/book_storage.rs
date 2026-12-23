//! Where book files are kept on this device.
//!
//! Books are the bulk of a library: tens of gigabytes are ordinary, and the
//! system drive is often the smallest one. Book files (`bookfile:` blobs, and
//! only those) may therefore live in a folder the reader chose. Everything
//! else stays in the library directory: the database must not sit on a drive
//! that can be unplugged, and covers, notes and extracted text keep the shelf
//! usable while the books' drive is away.
//!
//! `blob_objects` does not know about any of this: a `storage_uri` says that
//! this device holds the bytes and what the file is called. Where the file
//! really is comes from `book_placements`; a key with no row is in `blobs/`.
//!
//! A chosen folder gets a marker file naming its root id. An unplugged drive
//! leaves either nothing or, on some systems, an empty mount point: without
//! the marker the folder is *unreachable*, which is an error the reader can
//! act on, never "this device has no such file" (that answer would start a
//! download, or an import, over a book that is only out of reach). The marker
//! also recognises the folder when its drive comes back under another letter.
//!
//! Changing the location moves nothing by itself. New files go to the new
//! place at once, and a mover (the app's background thread) brings the others
//! over one at a time, each move a copy, a commit, and later the removal of
//! the original. Interrupted anywhere, every book is still where its row says.
use super::*;
use crate::error::{CommandError, CODE_FS_NO_SPACE};
use rusqlite::{OptionalExtension, TransactionBehavior};
use schemars::JsonSchema;
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::time::{SystemTime, UNIX_EPOCH};

/// The folder book files are kept in cannot be reached (its drive is not
/// connected, or the folder is gone).
pub const CODE_BOOK_STORAGE_UNAVAILABLE: &str = "library/book-storage-unavailable";
/// The chosen folder cannot hold book files.
pub const CODE_BOOK_STORAGE_INVALID: &str = "library/book-storage-invalid";
/// The chosen location has no room for the books that would move there.
pub const CODE_BOOK_STORAGE_FULL: &str = "library/book-storage-full";

const FOLDER_NAME: &str = "ReadAware Books";
const MARKER_FILE: &str = ".readaware-books.json";
/// `book_leftovers.root_id` of the library's own `blobs/`.
const BUILT_IN: &str = "";
/// How long a moved file's original stays. A caller that looked the path up
/// before the move opens it without holding the database.
pub const LEFTOVER_GRACE_MS: i64 = 30_000;
const RETRY_MS: i64 = 60_000;

/// Whether `key` is a file the chosen folder holds.
pub fn is_book_file(key: &str) -> bool {
    blob_kind(key).0 == "book_source"
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookRoot {
    pub id: String,
    pub path: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
struct Marker {
    root: String,
    note: String,
}

impl BookRoot {
    /// The folder is there and is the one these files were put in.
    pub fn reachable(&self) -> bool {
        marker_id(&self.path).is_some_and(|id| id == self.id)
    }

    fn unavailable(&self) -> CommandError {
        CommandError::new(
            CODE_BOOK_STORAGE_UNAVAILABLE,
            format!("Book folder {} cannot be reached", self.path.display()),
        )
    }
}

fn marker_id(folder: &Path) -> Option<String> {
    let raw = fs::read(folder.join(MARKER_FILE)).ok()?;
    serde_json::from_slice::<Marker>(&raw)
        .ok()
        .map(|marker| marker.root)
}

fn write_marker(root: &BookRoot) -> Result<(), CommandError> {
    let marker = Marker {
        root: root.id.clone(),
        note: "ReadAware recognises its book folder by this file. Please keep it.".into(),
    };
    let mut file = tempfile::NamedTempFile::new_in(&root.path)?;
    file.write_all(&serde_json::to_vec_pretty(&marker)?)?;
    file.as_file().sync_all()?;
    file.persist(root.path.join(MARKER_FILE))
        .map_err(|error| CommandError::from(error.error))?;
    Ok(())
}

/// The place one blob's file is in, or is about to be written to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlobPlace {
    /// `<data_dir>/blobs/`.
    Library,
    Folder(BookRoot),
}

impl BlobPlace {
    fn directory(&self, data_dir: &Path) -> PathBuf {
        match self {
            Self::Library => data_dir.join("blobs"),
            Self::Folder(root) => root.path.clone(),
        }
    }
    pub fn file(&self, data_dir: &Path, key: &str) -> PathBuf {
        self.directory(data_dir).join(blob_file_name(key))
    }
    pub(super) fn staged(&self, data_dir: &Path, key: &str) -> PathBuf {
        self.directory(data_dir)
            .join(format!("{}.tmp", blob_file_name(key)))
    }
    fn root_id(&self) -> &str {
        match self {
            Self::Library => BUILT_IN,
            Self::Folder(root) => &root.id,
        }
    }
    pub fn reachable(&self) -> bool {
        match self {
            Self::Library => true,
            Self::Folder(root) => root.reachable(),
        }
    }
    /// Fails with `library/book-storage-unavailable` when it is not there.
    pub fn require(&self) -> Result<(), CommandError> {
        match self {
            Self::Folder(root) if !root.reachable() => Err(root.unavailable()),
            _ => Ok(()),
        }
    }
}

fn root_place(conn: &Connection, id: &str) -> Result<BlobPlace, CommandError> {
    if id == BUILT_IN {
        return Ok(BlobPlace::Library);
    }
    let path: String = conn
        .query_row("SELECT path FROM book_roots WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or_else(|| CommandError::internal(format!("Unknown book folder {id}")))?;
    Ok(BlobPlace::Folder(BookRoot {
        id: id.to_owned(),
        path: PathBuf::from(path),
    }))
}

/// Every folder book files were ever kept in, the library's own first.
fn places(conn: &Connection) -> Result<Vec<BlobPlace>, CommandError> {
    let mut statement = conn.prepare("SELECT id, path FROM book_roots ORDER BY created_at, id")?;
    let folders = statement.query_map([], |row| {
        Ok(BlobPlace::Folder(BookRoot {
            id: row.get(0)?,
            path: PathBuf::from(row.get::<_, String>(1)?),
        }))
    })?;
    std::iter::once(Ok(BlobPlace::Library))
        .chain(folders.map(|row| row.map_err(CommandError::from)))
        .collect()
}

/// Where new book files go.
pub fn current_place(conn: &Connection) -> Result<BlobPlace, CommandError> {
    let root: Option<String> = conn
        .query_row("SELECT root_id FROM book_storage WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()?
        .flatten();
    root_place(conn, root.as_deref().unwrap_or(BUILT_IN))
}

/// The folder new book files go to, while it is there.
pub fn current_book_folder(conn: &Connection, data_dir: &Path) -> Result<PathBuf, CommandError> {
    let place = current_place(conn)?;
    place.require()?;
    let folder = place.directory(data_dir);
    if place == BlobPlace::Library {
        fs::create_dir_all(&folder)?;
    }
    Ok(folder)
}

/// Where the file of a registered `key` is.
pub fn blob_place(conn: &Connection, key: &str) -> Result<BlobPlace, CommandError> {
    if !is_book_file(key) {
        return Ok(BlobPlace::Library);
    }
    let root: Option<String> = conn
        .query_row(
            "SELECT root_id FROM book_placements WHERE blob_key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()?;
    root_place(conn, root.as_deref().unwrap_or(BUILT_IN))
}

/// Where to write new bytes for `key`, ready to be written to. The caller
/// registers the blob with the same place once the file is there.
pub fn new_blob_place(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<BlobPlace, CommandError> {
    if !is_book_file(key) {
        fs::create_dir_all(BlobPlace::Library.directory(data_dir))?;
        return Ok(BlobPlace::Library);
    }
    let place = current_place(conn)?;
    place.require()?;
    if place == BlobPlace::Library {
        fs::create_dir_all(place.directory(data_dir))?;
    }
    // A copy an earlier move left under this name is about to be replaced; it
    // must not be swept in place of the file that replaces it.
    forget_leftover(conn, &place, key)?;
    Ok(place)
}

/// Record where a blob that was just written is. The copy it replaces in
/// another place, if any, is left for the sweep.
pub(super) fn settle_place(
    conn: &Connection,
    key: &str,
    place: &BlobPlace,
) -> Result<(), CommandError> {
    if !is_book_file(key) {
        return Ok(());
    }
    let held_before: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM blob_objects
          WHERE key = ?1 AND deleted_at IS NULL AND storage_uri IS NOT NULL)",
        [key],
        |row| row.get(0),
    )?;
    if held_before {
        let previous = blob_place(conn, key)?;
        if previous.root_id() != place.root_id() {
            leave_behind(conn, &previous, key, now_ms())?;
        }
    }
    write_placement(conn, key, place)
}

fn write_placement(conn: &Connection, key: &str, place: &BlobPlace) -> Result<(), CommandError> {
    match place {
        BlobPlace::Library => {
            conn.execute("DELETE FROM book_placements WHERE blob_key = ?1", [key])?;
        }
        BlobPlace::Folder(root) => {
            let known = conn.execute(
                "INSERT OR REPLACE INTO book_placements (blob_key, root_id)
                 SELECT ?1, id FROM book_roots WHERE id = ?2",
                params![key, root.id],
            )?;
            // The folder was given up while the file was being written.
            if known == 0 {
                return Err(root.unavailable());
            }
        }
    }
    Ok(())
}

/// The registry row of `key` is gone together with its file.
pub(crate) fn forget_place(conn: &Connection, key: &str) -> Result<(), CommandError> {
    write_placement(conn, key, &BlobPlace::Library)
}

fn leave_behind(
    conn: &Connection,
    place: &BlobPlace,
    key: &str,
    due_ms: i64,
) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO book_leftovers (root_id, blob_key, due_ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(root_id, blob_key) DO UPDATE SET due_ms = excluded.due_ms",
        params![place.root_id(), key, due_ms],
    )?;
    Ok(())
}

fn forget_leftover(conn: &Connection, place: &BlobPlace, key: &str) -> Result<(), CommandError> {
    conn.execute(
        "DELETE FROM book_leftovers WHERE root_id = ?1 AND blob_key = ?2",
        params![place.root_id(), key],
    )?;
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

fn remove_if_present(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Remove the file of a book that is being deleted. One that cannot be
/// removed now, because its folder is out of reach or a backup is reading
/// it, is left for the sweep.
pub(super) fn release_file(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<(), CommandError> {
    let place = blob_place(conn, key)?;
    if held(data_dir) || !place.reachable() {
        leave_behind(conn, &place, key, now_ms())?;
    } else {
        remove_if_present(&place.file(data_dir, key))?;
    }
    forget_place(conn, key)
}

/// Remove every trace of `key` an interrupted import may have written, in
/// whichever place was current at the time.
pub(super) fn discard_unregistered(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<(), CommandError> {
    for place in candidate_places(conn, key)? {
        if place.reachable() {
            remove_if_present(&place.file(data_dir, key))?;
            remove_if_present(&place.staged(data_dir, key))?;
        } else {
            leave_behind(conn, &place, key, now_ms())?;
        }
    }
    Ok(())
}

fn candidate_places(conn: &Connection, key: &str) -> Result<Vec<BlobPlace>, CommandError> {
    if is_book_file(key) {
        places(conn)
    } else {
        Ok(vec![BlobPlace::Library])
    }
}

/// Whether a file of `key`, finished or not, exists anywhere within reach.
pub(super) fn has_file(
    conn: &Connection,
    data_dir: &Path,
    key: &str,
) -> Result<bool, CommandError> {
    for place in candidate_places(conn, key)? {
        for path in [place.file(data_dir, key), place.staged(data_dir, key)] {
            match fs::symlink_metadata(path) {
                Ok(_) => return Ok(true),
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                // A drive that is away can fail in other ways than "not found".
                Err(_) if !place.reachable() => {}
                Err(error) => return Err(error.into()),
            }
        }
    }
    Ok(false)
}

/// Put `source` where `target` is, across drives too.
pub(crate) fn relocate_file(source: &Path, target: &Path) -> Result<(), CommandError> {
    if fs::rename(source, target).is_ok() {
        return Ok(());
    }
    // Not the same drive (or a rename the file system refuses): copy, and
    // only then let go of the source.
    let mut staged = target.as_os_str().to_owned();
    staged.push(".tmp");
    let staged = PathBuf::from(staged);
    let copied = fs::copy(source, &staged)
        .and_then(|_| OpenOptions::new().write(true).open(&staged)?.sync_all())
        .and_then(|()| fs::rename(&staged, target));
    if let Err(error) = copied {
        let _ = fs::remove_file(&staged);
        return Err(error.into());
    }
    remove_if_present(source)?;
    Ok(())
}

// --- Holding files still ------------------------------------------------------

static HOLDS: Mutex<BTreeMap<PathBuf, usize>> = Mutex::new(BTreeMap::new());

/// While one is held for a library, this process neither removes nor moves
/// its book files: a backup reads them where they are, and a restore compares
/// them with what it reviewed.
#[derive(Debug)]
pub struct BookFilesHold(PathBuf);

pub fn hold_book_files(data_dir: &Path) -> BookFilesHold {
    let mut holds = HOLDS.lock().unwrap_or_else(|error| error.into_inner());
    *holds.entry(data_dir.to_owned()).or_default() += 1;
    BookFilesHold(data_dir.to_owned())
}

impl Drop for BookFilesHold {
    fn drop(&mut self) {
        let mut holds = HOLDS.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(count) = holds.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                holds.remove(&self.0);
            }
        }
    }
}

pub fn held(data_dir: &Path) -> bool {
    HOLDS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains_key(data_dir)
}

// --- Choosing the location ----------------------------------------------------

/// A folder's canonical path for comparisons; the path itself is kept as the
/// reader chose it.
fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_owned())
}

fn invalid(message: &str) -> CommandError {
    CommandError::new(CODE_BOOK_STORAGE_INVALID, message)
}

/// The known root `folder` holds. A copy of a folder whose original is still
/// in place is not the root.
fn recognise(known: &[BookRoot], folder: &Path) -> Option<BookRoot> {
    let id = marker_id(folder)?;
    let root = known.iter().find(|root| root.id == id)?;
    let moved = canonical(&root.path) != canonical(folder);
    if moved && root.reachable() {
        return None;
    }
    Some(BookRoot {
        id,
        path: folder.to_owned(),
    })
}

fn is_empty_folder(path: &Path) -> bool {
    fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_none())
}

/// The folder inside `folder` that book files go to: the one this library
/// used before, or a new one under a free name.
fn folder_for(known: &[BookRoot], folder: &Path) -> Result<(BookRoot, bool), CommandError> {
    if let Some(root) = recognise(known, folder) {
        return Ok((root, false));
    }
    for number in 1..=100 {
        let name = if number == 1 {
            FOLDER_NAME.to_owned()
        } else {
            format!("{FOLDER_NAME} {number}")
        };
        let path = folder.join(name);
        if let Some(root) = recognise(known, &path) {
            return Ok((root, false));
        }
        let fresh = match fs::create_dir(&path) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => is_empty_folder(&path),
            Err(error) => return Err(error.into()),
        };
        if fresh {
            return Ok((
                BookRoot {
                    id: uuid::Uuid::new_v4().to_string(),
                    path,
                },
                true,
            ));
        }
    }
    Err(invalid("The folder already holds too many book folders"))
}

/// Whether both folders are on one volume, where a move takes no space.
fn same_volume(a: &Path, b: &Path) -> bool {
    let (a, b) = (canonical(a), canonical(b));
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        matches!((fs::metadata(a), fs::metadata(b)), (Ok(a), Ok(b)) if a.dev() == b.dev())
    }
    #[cfg(not(unix))]
    {
        a.components().next() == b.components().next()
    }
}

/// Refuse a location that cannot take the files that would move to it.
fn require_space(
    conn: &Connection,
    data_dir: &Path,
    place: &BlobPlace,
) -> Result<(), CommandError> {
    let target = place.directory(data_dir);
    let mut needed: u64 = 0;
    for held in held_by_place(conn)? {
        let from = held.place.directory(data_dir);
        if held.place.root_id() != place.root_id()
            && held.place.reachable()
            && !same_volume(&from, &target)
        {
            needed += held.bytes;
        }
    }
    let free = fs4::available_space(&target)?;
    if needed > free {
        return Err(CommandError::new(
            CODE_BOOK_STORAGE_FULL,
            format!("Moving the books needs {needed} bytes and {free} are free"),
        ));
    }
    Ok(())
}

fn set_current(conn: &Connection, place: &BlobPlace) -> Result<(), CommandError> {
    let root = match place {
        BlobPlace::Library => None,
        BlobPlace::Folder(root) => Some(&root.id),
    };
    conn.execute(
        "INSERT INTO book_storage (id, root_id, paused) VALUES (1, ?1, 0)
         ON CONFLICT(id) DO UPDATE SET root_id = excluded.root_id, paused = 0",
        params![root],
    )?;
    Ok(())
}

/// Keep book files in `folder` from now on: in a "ReadAware Books" folder
/// inside it, or in `folder` itself when it already is this library's.
/// Choosing where a known folder is now is also how a drive that came back
/// under another path is found again.
pub fn choose_book_folder(
    conn: &mut Connection,
    data_dir: &Path,
    folder: &Path,
) -> Result<(), CommandError> {
    if !folder.is_absolute() || !folder.is_dir() || folder.to_str().is_none() {
        return Err(invalid("The chosen location is not a usable folder"));
    }
    if canonical(folder).starts_with(canonical(data_dir)) {
        return Err(invalid(
            "The chosen folder is inside ReadAware's own data folder",
        ));
    }
    let known: Vec<BookRoot> = places(conn)?
        .into_iter()
        .filter_map(|place| match place {
            BlobPlace::Folder(root) => Some(root),
            BlobPlace::Library => None,
        })
        .collect();
    let (root, fresh) = folder_for(&known, folder)?;
    let place = BlobPlace::Folder(root.clone());
    let prepared = require_space(conn, data_dir, &place).and_then(|()| {
        if fresh {
            write_marker(&root)?;
        }
        Ok(())
    });
    if let Err(error) = prepared {
        if fresh {
            // Only ever an empty folder: `remove_dir` refuses any other.
            let _ = fs::remove_dir(&root.path);
        }
        return Err(error);
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute(
        "INSERT INTO book_roots (id, path, created_at)
         VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET path = excluded.path",
        params![root.id, root.path.to_str()],
    )?;
    set_current(&tx, &place)?;
    tx.commit()?;
    Ok(())
}

/// Keep book files in the library's own directory again.
pub fn use_library_folder(conn: &Connection, data_dir: &Path) -> Result<(), CommandError> {
    fs::create_dir_all(BlobPlace::Library.directory(data_dir))?;
    require_space(conn, data_dir, &BlobPlace::Library)?;
    set_current(conn, &BlobPlace::Library)
}

pub fn set_moving_paused(conn: &Connection, paused: bool) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO book_storage (id, root_id, paused) VALUES (1, NULL, ?1)
         ON CONFLICT(id) DO UPDATE SET paused = excluded.paused",
        params![paused],
    )?;
    Ok(())
}

pub fn moving_paused(conn: &Connection) -> Result<bool, CommandError> {
    Ok(conn
        .query_row("SELECT paused FROM book_storage WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()?
        .unwrap_or(false))
}

/// Give up on the files in folders that cannot be reached: their books stay
/// in the library as books whose file is not on this device, which sync or
/// another import can fill again. Nothing in the folders is touched. Returns
/// how many books that was.
pub fn give_up_unreachable(conn: &mut Connection) -> Result<usize, CommandError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut given_up = 0;
    for place in places(&tx)? {
        if place.reachable() {
            continue;
        }
        given_up += tx.execute(
            "UPDATE blob_objects SET storage_uri = NULL
              WHERE deleted_at IS NULL AND storage_uri IS NOT NULL
                AND key IN (SELECT blob_key FROM book_placements WHERE root_id = ?1)",
            [place.root_id()],
        )?;
        tx.execute(
            "DELETE FROM book_placements WHERE root_id = ?1",
            [place.root_id()],
        )?;
    }
    tx.commit()?;
    Ok(given_up)
}

// --- What is where ------------------------------------------------------------

struct HeldFiles {
    place: BlobPlace,
    books: u64,
    bytes: u64,
}

fn held_by_place(conn: &Connection) -> Result<Vec<HeldFiles>, CommandError> {
    let mut statement = conn.prepare(
        "SELECT COALESCE(p.root_id, ''), COUNT(*), COALESCE(SUM(bo.byte_size), 0)
           FROM blob_objects bo
           LEFT JOIN book_placements p ON p.blob_key = bo.key
          WHERE bo.kind = 'book_source' AND bo.deleted_at IS NULL
            AND bo.storage_uri IS NOT NULL
          GROUP BY 1 ORDER BY 1",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(|(root, books, bytes)| {
            Ok(HeldFiles {
                place: root_place(conn, &root)?,
                books: books.max(0) as u64,
                bytes: bytes.max(0) as u64,
            })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookStorageStatus {
    /// The chosen folder, or null while books are kept in the library's own.
    pub folder: Option<String>,
    /// Whether the current location is there right now.
    pub reachable: bool,
    /// Book files this device holds, wherever they are.
    pub books: u64,
    pub bytes: u64,
    /// Of those, the ones still to be moved to the current location.
    pub waiting_books: u64,
    pub waiting_bytes: u64,
    /// Of those, the ones in a folder that cannot be reached, and one such
    /// folder.
    pub unreachable_books: u64,
    pub unreachable_folder: Option<String>,
    pub paused: bool,
}

pub fn book_storage_status(conn: &Connection) -> Result<BookStorageStatus, CommandError> {
    let current = current_place(conn)?;
    let mut status = BookStorageStatus {
        folder: match &current {
            BlobPlace::Library => None,
            BlobPlace::Folder(root) => Some(root.path.display().to_string()),
        },
        reachable: current.reachable(),
        books: 0,
        bytes: 0,
        waiting_books: 0,
        waiting_bytes: 0,
        unreachable_books: 0,
        unreachable_folder: None,
        paused: moving_paused(conn)?,
    };
    for held in held_by_place(conn)? {
        status.books += held.books;
        status.bytes += held.bytes;
        if let BlobPlace::Folder(root) = &held.place {
            if !root.reachable() {
                status.unreachable_books += held.books;
                status
                    .unreachable_folder
                    .get_or_insert_with(|| root.path.display().to_string());
                continue;
            }
        }
        if held.place.root_id() != current.root_id() {
            status.waiting_books += held.books;
            status.waiting_bytes += held.bytes;
        }
    }
    Ok(status)
}

/// Every registered book file outside `blobs/`, by its registered name
/// (`blobs/<file>`), with where it really is.
pub fn placed_files(conn: &Connection) -> Result<BTreeMap<String, PathBuf>, CommandError> {
    let mut files = BTreeMap::new();
    for place in places(conn)? {
        let BlobPlace::Folder(root) = &place else {
            continue;
        };
        let mut statement = conn.prepare(
            "SELECT p.blob_key FROM book_placements p
               JOIN blob_objects bo ON bo.key = p.blob_key
              WHERE p.root_id = ?1 AND bo.deleted_at IS NULL AND bo.storage_uri IS NOT NULL",
        )?;
        let keys = statement
            .query_map([&root.id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        if !keys.is_empty() {
            place.require()?;
        }
        for key in keys {
            let name = blob_file_name(&key);
            files.insert(format!("blobs/{name}"), root.path.join(name));
        }
    }
    Ok(files)
}

// --- Moving -------------------------------------------------------------------

/// One book file that is not where new ones go.
#[derive(Debug, Clone)]
pub struct BookMove {
    pub key: String,
    pub bytes: u64,
    sha256: Option<String>,
    from: BlobPlace,
    to: BlobPlace,
}

/// Why a file was not moved.
#[derive(Debug)]
pub enum MoveFailure {
    /// This one file cannot be read; the others can still be moved.
    Source(CommandError),
    /// The new location cannot take files; none can be moved.
    Target(CommandError),
    /// The caller asked to stop.
    Stopped,
}

/// The next file to move, in key order after `after`, skipping what cannot
/// be reached. `None`: the pass is over.
pub fn next_book_move(conn: &Connection, after: &str) -> Result<Option<BookMove>, CommandError> {
    let to = current_place(conn)?;
    let mut statement = conn.prepare_cached(
        "SELECT bo.key, COALESCE(p.root_id, ''), COALESCE(bo.byte_size, 0), bo.sha256
           FROM blob_objects bo
           LEFT JOIN book_placements p ON p.blob_key = bo.key
          WHERE bo.kind = 'book_source' AND bo.deleted_at IS NULL
            AND bo.storage_uri IS NOT NULL
            AND COALESCE(p.root_id, '') <> ?1 AND bo.key > ?2
          ORDER BY bo.key",
    )?;
    let mut rows = statement.query(params![to.root_id(), after])?;
    let mut reach: BTreeMap<String, Option<BlobPlace>> = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let root: String = row.get(1)?;
        if !reach.contains_key(&root) {
            let place = root_place(conn, &root)?;
            let place = place.reachable().then_some(place);
            reach.insert(root.clone(), place);
        }
        let Some(from) = reach[&root].clone() else {
            continue;
        };
        return Ok(Some(BookMove {
            key: row.get(0)?,
            bytes: row.get::<_, i64>(2)?.max(0) as u64,
            sha256: row.get(3)?,
            from,
            to,
        }));
    }
    Ok(None)
}

/// Copy a book file next to where it is going, without the database. `going`
/// hears how many bytes were copied and answers whether to go on.
pub fn copy_book_file(
    data_dir: &Path,
    book: &BookMove,
    going: impl FnMut(u64) -> bool,
) -> Result<(), MoveFailure> {
    book.to.require().map_err(MoveFailure::Target)?;
    let target = |error| book.target_failure(error);
    fs::create_dir_all(book.to.directory(data_dir)).map_err(target)?;
    let from = book.from.file(data_dir, &book.key);
    let staged = book.to.staged(data_dir, &book.key);
    remove_if_present(&staged).map_err(target)?;
    if !fs::symlink_metadata(&from)
        .map_err(source_failure)?
        .file_type()
        .is_file()
    {
        return Err(MoveFailure::Source(CommandError::internal(
            "Book file is not a regular file",
        )));
    }
    // On one volume a second name for the same bytes is the whole move.
    if fs::hard_link(&from, &staged).is_ok() {
        return Ok(());
    }
    let copied = copy_bytes(book, &from, &staged, going);
    if copied.is_err() {
        let _ = fs::remove_file(&staged);
    }
    copied
}

fn source_failure(error: std::io::Error) -> MoveFailure {
    MoveFailure::Source(error.into())
}

impl BookMove {
    fn target_failure(&self, error: std::io::Error) -> MoveFailure {
        let error = CommandError::from(error);
        MoveFailure::Target(if error.code == CODE_FS_NO_SPACE {
            CommandError::new(CODE_BOOK_STORAGE_FULL, error.message)
        } else if !self.to.reachable() {
            CommandError::new(CODE_BOOK_STORAGE_UNAVAILABLE, error.message)
        } else {
            error
        })
    }
}

/// The move between volumes: every byte, read, written and on the disk before
/// anything counts on it.
fn copy_bytes(
    book: &BookMove,
    from: &Path,
    staged: &Path,
    mut going: impl FnMut(u64) -> bool,
) -> Result<(), MoveFailure> {
    let target = |error| book.target_failure(error);
    let mut input = File::open(from).map_err(source_failure)?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(staged)
        .map_err(target)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    let mut copied = 0u64;
    loop {
        if !going(copied) {
            return Err(MoveFailure::Stopped);
        }
        let read = input.read(&mut buffer).map_err(source_failure)?;
        if read == 0 {
            break;
        }
        output.write_all(&buffer[..read]).map_err(target)?;
        hash.update(&buffer[..read]);
        copied += read as u64;
    }
    output.sync_all().map_err(target)?;
    let digest = format!("{:x}", hash.finalize());
    // A file that is not what the registry says is moved as it is, but
    // only once a second reading shows the difference is in the file.
    if book.sha256.as_deref().is_some_and(|sha| sha != digest) {
        let (again, _) = crate::import::hash_file(from).map_err(MoveFailure::Source)?;
        if again != digest {
            return Err(MoveFailure::Source(CommandError::internal(
                "Book file reads differently every time",
            )));
        }
    }
    Ok(())
}

/// Make the copy the book's file, if the book and the location are still what
/// they were when it was made. The original is left for the sweep, `grace_ms`
/// from now.
pub fn commit_book_move(
    conn: &mut Connection,
    data_dir: &Path,
    book: &BookMove,
    grace_ms: i64,
) -> Result<bool, CommandError> {
    let staged = book.to.staged(data_dir, &book.key);
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let unchanged: Option<Option<String>> = tx
        .query_row(
            "SELECT sha256 FROM blob_objects
              WHERE key = ?1 AND deleted_at IS NULL AND storage_uri IS NOT NULL",
            [&book.key],
            |row| row.get(0),
        )
        .optional()?;
    if held(data_dir)
        || unchanged.as_ref() != Some(&book.sha256)
        || blob_place(&tx, &book.key)? != book.from
        || current_place(&tx)? != book.to
    {
        let _ = fs::remove_file(&staged);
        return Ok(false);
    }
    let target = book.to.file(data_dir, &book.key);
    fs::rename(&staged, &target)?;
    #[cfg(unix)]
    if let Some(directory) = target.parent() {
        // Best effort: some network and FAT volumes cannot sync a directory.
        let _ = File::open(directory).and_then(|directory| directory.sync_all());
    }
    forget_leftover(&tx, &book.to, &book.key)?;
    leave_behind(&tx, &book.from, &book.key, now_ms() + grace_ms)?;
    write_placement(&tx, &book.key, &book.to)?;
    tx.commit()?;
    Ok(true)
}

/// Remove the copies that moves, deletions and replacements left behind, and
/// folders nothing is kept in any more. `all` does not wait for the grace of
/// a recent move. Returns how long until there is more to do, or `None` when
/// what remains, if anything, waits for its drive.
pub fn sweep_leftovers(
    conn: &mut Connection,
    data_dir: &Path,
    all: bool,
) -> Result<Option<i64>, CommandError> {
    let leftovers: Vec<(String, String, i64)> = {
        let mut statement = conn.prepare(
            "SELECT root_id, blob_key, due_ms FROM book_leftovers ORDER BY root_id, blob_key",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    if !leftovers.is_empty() && held(data_dir) {
        return Ok(Some(RETRY_MS));
    }
    let now = now_ms();
    let mut next: Option<i64> = None;
    let mut reach: BTreeMap<String, Option<BlobPlace>> = BTreeMap::new();
    for (root, key, due) in leftovers {
        if !reach.contains_key(&root) {
            let place = root_place(conn, &root)?;
            let place = place.reachable().then_some(place);
            reach.insert(root.clone(), place);
        }
        let Some(place) = &reach[&root] else {
            continue;
        };
        // A due time further away than any grace is a clock that was set back.
        let wait = due - now;
        if !all && wait > 0 && wait <= LEFTOVER_GRACE_MS {
            next = Some(next.map_or(wait, |other| other.min(wait)));
            continue;
        }
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let live: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM blob_objects bo
               LEFT JOIN book_placements p ON p.blob_key = bo.key
              WHERE bo.key = ?1 AND bo.deleted_at IS NULL AND bo.storage_uri IS NOT NULL
                AND COALESCE(p.root_id, '') = ?2)",
            params![key, root],
            |row| row.get(0),
        )?;
        if !live {
            let removed = remove_if_present(&place.file(data_dir, &key))
                .and_then(|()| remove_if_present(&place.staged(data_dir, &key)));
            if let Err(error) = removed {
                log::warn!("a book file's old copy could not be removed yet: {error}");
                next = Some(next.map_or(RETRY_MS, |other| other.min(RETRY_MS)));
                continue;
            }
        }
        forget_leftover(&tx, place, &key)?;
        tx.commit()?;
    }
    retire_empty_folders(conn)?;
    Ok(next)
}

/// Take back a folder that is no longer used and holds nothing.
fn retire_empty_folders(conn: &mut Connection) -> Result<(), CommandError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = current_place(&tx)?;
    for place in places(&tx)? {
        let BlobPlace::Folder(root) = &place else {
            continue;
        };
        let used: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM book_placements WHERE root_id = ?1)
                 OR EXISTS(SELECT 1 FROM book_leftovers WHERE root_id = ?1)
                 OR EXISTS(SELECT 1 FROM book_import_cleanup)",
            [&root.id],
            |row| row.get(0),
        )?;
        if used || place == current || !root.reachable() {
            continue;
        }
        remove_if_present(&root.path.join(MARKER_FILE))?;
        // Refused when the reader keeps something of their own there.
        if let Err(error) = fs::remove_dir(&root.path) {
            log::info!("an unused book folder stays: {error}");
        }
        tx.execute("DELETE FROM book_roots WHERE id = ?1", [&root.id])?;
    }
    tx.commit()?;
    Ok(())
}

/// Within a wipe: every placed file becomes a leftover, so a folder that is
/// out of reach now is emptied when it comes back.
pub(super) fn abandon_all(conn: &Connection) -> Result<(), CommandError> {
    conn.execute(
        "INSERT OR REPLACE INTO book_leftovers (root_id, blob_key, due_ms)
         SELECT root_id, blob_key, 0 FROM book_placements",
        [],
    )?;
    Ok(())
}

/// Tables a wipe leaves to the sweep.
pub(super) const KEPT_BY_WIPE: [&str; 2] = ["book_roots", "book_leftovers"];

#[cfg(test)]
#[path = "book_storage_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "book_storage_volume_tests.rs"]
mod volume_tests;
