//! A book's derived text: the device-local, rebuildable cache the reading
//! engine's extraction fills (apps/web `book-text-extraction.ts`) and every
//! text reader — the Agent's chapters, memory fences, digests, search — reads.
//!
//! One SQLite file per book under `<data_dir>/book-text/`, apart from the
//! library database: a book's text can run to gigabytes, its writes and scans
//! must not hold the library's connection, and removing or rebuilding it is
//! deleting a file. It is never synced or backed up; any device rebuilds it
//! from the book file.
//!
//! The extraction writes one section at a time (`put_pieces`, append-only, so
//! a stopped run resumes where it stopped), then the chapters cut from them,
//! one at a time (`put_chapters`), and publishes the whole by `finalize`.
//! Readers name the `generation` they read: a rebuild starts a new one, and a
//! read of a replaced generation fails as stale instead of mixing two.
//!
//! Each section is stored with its search index, the text the reader's
//! in-book search reads folded as that search folds it (`prefilter`), so a
//! search skips the sections that cannot hold its query; a scan of a whole
//! book (`search`, `prefilter`) reads on several read-only connections at once.
//!
//! The JavaScript side owns what the text means. This side stores it: texts
//! arrive in parts (bounded IPC messages), lengths and offsets are UTF-16 code
//! units counted by the writer, and structured fields the reader alone
//! interprets (block offsets, layouts, navigation) pass through as JSON. Only
//! `prepared`, which lets another process read what the app has prepared, takes
//! the paragraphs and sentences of a chapter's layout into account.
use crate::error::CommandError;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

#[path = "book_text_prefilter.rs"]
pub mod prefilter;
#[path = "book_text_prepared.rs"]
pub mod prepared;
#[path = "book_text_scan.rs"]
mod scan;
#[path = "book_text_search.rs"]
pub mod search;
#[path = "book_text_shelf.rs"]
pub mod shelf;

/// The stored layout. A file of another format is discarded and rebuilt.
pub const FORMAT: i64 = 12;
/// Pages of a new file. A chapter's text runs to tens of kilobytes, so small
/// pages split every read into thousands of system calls. A whole-book scan
/// of a billion-character book took 14-16 s on 4 KiB pages read in order
/// (19.6 s on four readers, which contended for the file), and 4.4 s on 32 KiB
/// pages with four readers, for an 11% larger file; 64 KiB pages were 15%
/// faster again for another 5% of file, a step not worth its size.
const PAGE_SIZE: u32 = 32 * 1024;
/// The most UTF-16 units one stored part may hold (the writer's parts are smaller).
pub const MAX_PART_UNITS: usize = 1 << 20;
/// The most a single read returns, so one response stays a bounded IPC message.
pub const MAX_READ_UNITS: usize = 4 << 20;
const DIR: &str = "book-text";

fn stale() -> CommandError {
    CommandError::new(
        "reader/stale-location",
        "The book's derived text was replaced",
    )
}
fn invalid(message: &str) -> CommandError {
    CommandError::new("library/invalid-input", message.to_string())
}

/// The directory of every book's derived text.
pub fn directory(data_dir: &Path) -> PathBuf {
    data_dir.join(DIR)
}

/// A book's file. Named by a hash of the book ID, so no ID can name a path.
pub fn file_path(data_dir: &Path, book_id: &str) -> PathBuf {
    let digest = Sha256::digest(book_id.as_bytes());
    let name: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    directory(data_dir).join(format!("{name}.sqlite"))
}

fn validate_book_id(book_id: &str) -> Result<(), CommandError> {
    if book_id.trim().is_empty() || book_id.len() > 1024 || book_id.contains('\0') {
        return Err(invalid("A book ID is required"));
    }
    Ok(())
}

/// Delete a book's derived text, closing the process's connection to it first.
/// Absent files are fine: removal is retried by the library's durable cleanup.
pub fn remove_files(data_dir: &Path, book_id: &str) -> Result<(), CommandError> {
    validate_book_id(book_id)?;
    let path = file_path(data_dir, book_id);
    close(&path)?;
    delete_files(&path)
}

/// How long a removal waits for a reader of the file on Windows.
const READER_WAIT: Duration = Duration::from_secs(3);

/// Remove a file once no one has it open. Windows refuses to remove a file
/// that is open, and a search or a scan reads a book's text on a connection of
/// its own (`open_reader`) for as long as its query runs.
fn remove_released(path: &Path) -> std::io::Result<()> {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    let deadline = Instant::now() + READER_WAIT;
    loop {
        match std::fs::remove_file(path) {
            Err(error)
                if cfg!(windows)
                    && error.raw_os_error() == Some(ERROR_SHARING_VIOLATION)
                    && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(20));
            }
            outcome => return outcome,
        }
    }
}

/// Delete a book's file and its journals. The process must hold no
/// connection to it (`close`).
fn delete_files(path: &Path) -> Result<(), CommandError> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut name = path.to_path_buf().into_os_string();
        name.push(suffix);
        match remove_released(&PathBuf::from(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(CommandError::context("removing derived book text", error)),
        }
    }
    Ok(())
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS run (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  book_id         TEXT NOT NULL,
  content_version TEXT NOT NULL,
  generation      TEXT NOT NULL,
  section_count   INTEGER NOT NULL,
  required        TEXT NOT NULL,
  required_count  INTEGER NOT NULL,
  extracted_at    TEXT NOT NULL,
  finalized       INTEGER NOT NULL DEFAULT 0,
  has_text        INTEGER NOT NULL DEFAULT 0,
  chapter_count   INTEGER NOT NULL DEFAULT 0,
  outline         TEXT
);
CREATE TABLE IF NOT EXISTS pieces (
  section_index INTEGER PRIMARY KEY,
  href          TEXT,
  chars         INTEGER NOT NULL,
  has_text      INTEGER NOT NULL,
  parts         INTEGER NOT NULL,
  cuts          TEXT NOT NULL,
  layout        TEXT NOT NULL,
  outline       TEXT
);
CREATE TABLE IF NOT EXISTS piece_text (
  section_index INTEGER NOT NULL,
  part          INTEGER NOT NULL,
  units         INTEGER NOT NULL,
  text          TEXT NOT NULL,
  PRIMARY KEY (section_index, part)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS piece_folds (
  section_index INTEGER PRIMARY KEY,
  locale        TEXT NOT NULL,
  units         INTEGER NOT NULL,
  parts         INTEGER NOT NULL,
  has_text      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS piece_fold_text (
  section_index INTEGER NOT NULL,
  part          INTEGER NOT NULL,
  units         INTEGER NOT NULL,
  text          TEXT NOT NULL,
  PRIMARY KEY (section_index, part)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS failures (
  section_index INTEGER PRIMARY KEY,
  code          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS unsupported (
  section_index INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS chapters (
  chapter_index INTEGER PRIMARY KEY,
  title         TEXT,
  chars         INTEGER NOT NULL,
  parts         INTEGER NOT NULL,
  hrefs         TEXT NOT NULL,
  sources       TEXT NOT NULL,
  blocks        INTEGER NOT NULL,
  unit          TEXT NOT NULL,
  layout        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chapter_text (
  chapter_index INTEGER NOT NULL,
  part          INTEGER NOT NULL,
  units         INTEGER NOT NULL,
  text          TEXT NOT NULL,
  PRIMARY KEY (chapter_index, part)
) WITHOUT ROWID;
";

/// Open (creating if needed) a book's file, on a connection of the caller's
/// own; the process's shared one (`connection`) is closed first. A file of an
/// older layout, or one SQLite cannot read, is discarded: it is a cache.
pub fn open(data_dir: &Path, book_id: &str) -> Result<Connection, CommandError> {
    validate_book_id(book_id)?;
    close(&file_path(data_dir, book_id))?;
    open_uncached(data_dir, book_id)
}

/// `open` for a file the process holds no connection to. `connection` calls
/// it holding the list of open files, so it must not take that list again.
fn open_uncached(data_dir: &Path, book_id: &str) -> Result<Connection, CommandError> {
    validate_book_id(book_id)?;
    std::fs::create_dir_all(directory(data_dir))?;
    let path = file_path(data_dir, book_id);
    match open_file(&path) {
        Ok(conn) => Ok(conn),
        Err(error) => {
            log::warn!("discarding unreadable derived book text: {error}");
            delete_files(&path)?;
            open_file(&path)
        }
    }
}

fn open_file(path: &Path) -> Result<Connection, CommandError> {
    let conn = Connection::open(path)?;
    // Takes effect only on a new file, and only before it is journaled.
    conn.execute_batch(&format!("PRAGMA page_size = {PAGE_SIZE};"))?;
    conn.query_row("PRAGMA journal_mode = WAL", [], |row| {
        row.get::<_, String>(0)
    })?;
    conn.execute_batch("PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != FORMAT {
        if version != 0 {
            return Err(CommandError::internal(format!(
                "derived text format {version} is not {FORMAT}"
            )));
        }
        conn.execute_batch(SCHEMA)?;
        conn.execute_batch(&format!("PRAGMA user_version = {FORMAT};"))?;
    }
    Ok(conn)
}

/// A read-only connection of its own, for a long scan beside the book's writer.
pub fn open_reader(data_dir: &Path, book_id: &str) -> Result<Option<Connection>, CommandError> {
    validate_book_id(book_id)?;
    let path = file_path(data_dir, book_id);
    if !path.exists() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(
        &path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    Ok(Some(conn))
}

/// Open connections, one per book file, shared by everything in the process
/// that touches it. Process-wide, so every removal (a command, the library's
/// cleanup, an import's rollback) closes a book's connection before its file
/// goes: a connection kept to a deleted file would read and write text no one
/// else can see, and on Windows the open file could not be deleted at all.
static OPEN: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<Connection>>>>> =
    LazyLock::new(Default::default);

/// Books whose connections stay open; reading a few books at once is the norm.
const KEPT_OPEN: usize = 8;

/// The process's connection to a book's file, opened (and created) when needed.
pub fn connection(data_dir: &Path, book_id: &str) -> Result<Arc<Mutex<Connection>>, CommandError> {
    let path = file_path(data_dir, book_id);
    let mut open_files = OPEN.lock()?;
    if let Some(conn) = open_files.get(&path) {
        return Ok(conn.clone());
    }
    if open_files.len() >= KEPT_OPEN {
        // A caller still holding one keeps it until it is done.
        open_files.clear();
    }
    let conn = Arc::new(Mutex::new(open_uncached(data_dir, book_id)?));
    open_files.insert(path, conn.clone());
    Ok(conn)
}

/// Close the process's connection to a file, waiting out a caller that holds it.
fn close(path: &Path) -> Result<(), CommandError> {
    let conn = OPEN.lock()?.remove(path);
    if let Some(conn) = conn {
        drop(conn.lock()?);
    }
    Ok(())
}

/// Close every connection to a data directory's book text, before the
/// directory is deleted whole.
pub fn close_all(data_dir: &Path) -> Result<(), CommandError> {
    let dir = directory(data_dir);
    let closing: Vec<_> = {
        let mut open_files = OPEN.lock()?;
        let paths: Vec<_> = open_files
            .keys()
            .filter(|path| path.starts_with(&dir))
            .cloned()
            .collect();
        paths
            .into_iter()
            .filter_map(|path| open_files.remove(&path))
            .collect()
    };
    for conn in closing {
        drop(conn.lock()?);
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub section_index: u32,
    pub code: String,
}

/// What the file holds, without its text.
#[derive(Serialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    pub content_version: String,
    pub generation: String,
    pub section_count: u32,
    pub required: u32,
    pub completed: u32,
    pub failures: Vec<Failure>,
    pub unsupported: Vec<u32>,
    pub has_text: bool,
    pub finalized: bool,
    pub extracted_at: String,
    pub chapter_count: u32,
}

fn now() -> String {
    jiff::Timestamp::now().to_string()
}

fn run_row(conn: &Connection) -> Result<Option<TextRun>, CommandError> {
    let row = conn
        .query_row(
            "SELECT content_version, generation, section_count, required_count, has_text,
                    finalized, extracted_at, chapter_count FROM run WHERE id = 1",
            [],
            |row| {
                Ok(TextRun {
                    content_version: row.get(0)?,
                    generation: row.get(1)?,
                    section_count: row.get(2)?,
                    required: row.get(3)?,
                    completed: 0,
                    failures: Vec::new(),
                    unsupported: Vec::new(),
                    has_text: row.get(4)?,
                    finalized: row.get(5)?,
                    extracted_at: row.get(6)?,
                    chapter_count: row.get(7)?,
                })
            },
        )
        .optional()?;
    let Some(mut run) = row else { return Ok(None) };
    run.completed = conn.query_row("SELECT COUNT(*) FROM pieces", [], |row| row.get(0))?;
    let mut stmt =
        conn.prepare("SELECT section_index, code FROM failures ORDER BY section_index")?;
    run.failures = stmt
        .query_map([], |row| {
            Ok(Failure {
                section_index: row.get(0)?,
                code: row.get(1)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut stmt = conn.prepare("SELECT section_index FROM unsupported ORDER BY section_index")?;
    run.unsupported = stmt
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(Some(run))
}

/// The file's run, or none when nothing was extracted.
pub fn state(conn: &Connection) -> Result<Option<TextRun>, CommandError> {
    run_row(conn)
}

/// A book's run by its id. Asking about a book without a file creates none:
/// a shelf's worth of questions must not leave a shelf's worth of empty files.
pub fn state_of(data_dir: &Path, book_id: &str) -> Result<Option<TextRun>, CommandError> {
    validate_book_id(book_id)?;
    if !file_path(data_dir, book_id).exists() {
        return Ok(None);
    }
    let conn = connection(data_dir, book_id)?;
    let conn = conn.lock()?;
    state(&conn)
}

/// The published generation of a book's text for this content version, read
/// without opening a writer: the token a book-context snapshot captures and
/// its later chapter reads must match.
pub fn published_generation(
    data_dir: &Path,
    book_id: &str,
    content_version: &str,
) -> Result<Option<String>, CommandError> {
    let Some(conn) = open_reader(data_dir, book_id)? else {
        return Ok(None);
    };
    let found = conn
        .query_row(
            "SELECT generation FROM run WHERE id = 1 AND finalized = 1 AND content_version = ?1
               AND (SELECT user_version FROM pragma_user_version) = ?2",
            params![content_version, FORMAT],
            |row| row.get::<_, String>(0),
        )
        .optional();
    match found {
        Ok(found) => Ok(found),
        // A file of another layout, or one being created, publishes nothing.
        Err(rusqlite::Error::SqliteFailure(..)) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn new_generation(book_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(uuid::Uuid::new_v4().as_bytes());
    hasher.update(book_id.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// What a run starts from: the file's run, and the sections it already holds.
#[derive(Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Begun {
    pub run: TextRun,
    pub done: Vec<u32>,
}

/// Start or resume extracting a book's text. A run of the same content
/// version, sections and required sections resumes: its sections are kept,
/// its failures retried. Anything else — or `reset` — starts a new generation
/// from nothing.
pub fn begin(
    conn: &mut Connection,
    book_id: &str,
    content_version: &str,
    section_count: u32,
    required: &[u32],
    reset: bool,
) -> Result<Begun, CommandError> {
    if content_version.is_empty() {
        return Err(invalid("A content version is required"));
    }
    let mut sorted = required.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    if sorted.len() != required.len() || sorted.last().is_some_and(|last| *last >= section_count) {
        return Err(invalid("Required sections must be unique section indexes"));
    }
    let required_json = serde_json::to_string(required)?;
    let tx = conn.transaction()?;
    let existing = tx
        .query_row(
            "SELECT book_id, content_version, section_count, required FROM run WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, u32>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    let resumes = !reset
        && existing.as_ref().is_some_and(|(id, version, count, req)| {
            id == book_id
                && version == content_version
                && *count == section_count
                && *req == required_json
        });
    if resumes {
        let finalized: bool =
            tx.query_row("SELECT finalized FROM run WHERE id = 1", [], |row| {
                row.get(0)
            })?;
        if !finalized {
            tx.execute_batch("DELETE FROM failures; DELETE FROM unsupported;")?;
            // Parts of a section whose last part never came are not a section.
            tx.execute(
                "DELETE FROM piece_text WHERE section_index NOT IN (SELECT section_index FROM pieces)",
                [],
            )?;
            tx.execute(
                "DELETE FROM piece_fold_text WHERE section_index NOT IN (SELECT section_index FROM piece_folds)",
                [],
            )?;
        }
    } else {
        tx.execute_batch(
            "DELETE FROM run; DELETE FROM pieces; DELETE FROM piece_text; DELETE FROM piece_folds;
             DELETE FROM piece_fold_text; DELETE FROM failures; DELETE FROM unsupported;
             DELETE FROM chapters; DELETE FROM chapter_text;",
        )?;
        tx.execute(
            "INSERT INTO run (id, book_id, content_version, generation, section_count, required,
                              required_count, extracted_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                book_id,
                content_version,
                new_generation(book_id),
                section_count,
                required_json,
                required.len() as u32,
                now()
            ],
        )?;
    }
    let done = {
        let mut stmt = tx.prepare("SELECT section_index FROM pieces ORDER BY section_index")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<Result<Vec<u32>, _>>()?
    };
    let run = run_row(&tx)?.ok_or_else(|| CommandError::internal("derived text run vanished"))?;
    tx.commit()?;
    if !resumes {
        // The pages of a discarded generation can be gigabytes.
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
        conn.execute_batch("VACUUM;")?;
    }
    Ok(Begun { run, done })
}

/// The writer's run: the generation must be the file's, and still open.
fn writable(tx: &Transaction, generation: &str) -> Result<(u32, String), CommandError> {
    let row = tx
        .query_row(
            "SELECT generation, finalized, section_count, required FROM run WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, u32>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some((current, false, count, required)) if current == generation => Ok((count, required)),
        _ => Err(stale()),
    }
}

/// The run a reader of sections names, finalized or not: the generation must
/// be the file's.
fn current(conn: &Connection, generation: &str) -> Result<(), CommandError> {
    let current: Option<String> = conn
        .query_row("SELECT generation FROM run WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()?;
    if current.as_deref() == Some(generation) {
        Ok(())
    } else {
        Err(stale())
    }
}

/// The finalized run a reader names.
fn readable(conn: &Connection, generation: &str) -> Result<(), CommandError> {
    let current = conn
        .query_row(
            "SELECT generation FROM run WHERE id = 1 AND finalized = 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if current.as_deref() == Some(generation) {
        Ok(())
    } else {
        Err(stale())
    }
}

fn utf16_units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// A section's text is complete with its last part, which carries what the
/// section is: its length, and the offsets the reader interprets.
#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PieceDone {
    pub parts: u32,
    pub chars: u64,
    #[serde(default)]
    pub href: Option<String>,
    pub has_text: bool,
    pub cuts: Box<RawValue>,
    pub layout: Box<RawValue>,
    #[serde(default)]
    pub outline: Option<Box<RawValue>>,
}

#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PieceItem {
    pub section_index: u32,
    pub part: u32,
    pub text: String,
    #[serde(default)]
    pub done: Option<PieceDone>,
}

/// A section's text folded as the reader's search folds it (see
/// `foldSearchIndex` in foliate-js/src/search.ts), for finding the sections a
/// search cannot match without reading them (`prefilter`): one part of it,
/// and with the last part the locale it was folded in.
#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FoldItem {
    pub section_index: u32,
    pub part: u32,
    pub text: String,
    #[serde(default)]
    pub done: Option<FoldDone>,
}

#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FoldDone {
    pub parts: u32,
    pub units: u64,
    pub locale: String,
    /// Whether the text the reader searches is more than whitespace.
    pub has_text: bool,
}

/// Store one part of a text, reopening the text if it was complete: the
/// records in `completions` that said what the whole text is (its parts,
/// its length) no longer hold once one of its parts changes, so the text is
/// complete again only when its last part is written again. A completed text
/// is therefore always exactly its parts `0..parts`, whatever a writer sends
/// after it — the readers walk the parts by that count and take offsets
/// from that length.
fn store_part(
    tx: &Transaction,
    table: &str,
    key: &str,
    completions: &[&str],
    index: u32,
    part: u32,
    text: &str,
) -> Result<u64, CommandError> {
    let units = utf16_units(text);
    if units > MAX_PART_UNITS {
        return Err(invalid("A text part is too long"));
    }
    tx.execute(
        &format!(
            "INSERT OR REPLACE INTO {table} ({key}, part, units, text) VALUES (?1, ?2, ?3, ?4)"
        ),
        params![index, part, units as i64, text],
    )?;
    for completion in completions {
        tx.execute(
            &format!("DELETE FROM {completion} WHERE {key} = ?1"),
            [index],
        )?;
    }
    Ok(units as u64)
}

/// The parts stored for one text, and their total length; every part from 0
/// to `parts - 1` must be there. Parts past the count are left from an
/// earlier, longer write of the text and are dropped.
fn stored_parts(
    tx: &Transaction,
    table: &str,
    key: &str,
    index: u32,
    parts: u32,
) -> Result<u64, CommandError> {
    tx.execute(
        &format!("DELETE FROM {table} WHERE {key} = ?1 AND part >= ?2"),
        params![index, parts],
    )?;
    let (count, max, units): (u32, Option<u32>, Option<i64>) = tx.query_row(
        &format!("SELECT COUNT(*), MAX(part), SUM(units) FROM {table} WHERE {key} = ?1"),
        [index],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if parts == 0 || count != parts || max != Some(parts - 1) {
        return Err(invalid("A text's parts are incomplete"));
    }
    Ok(units.unwrap_or(0) as u64)
}

/// Append sections (or parts of them) to an open run. One transaction per
/// call: a stopped run keeps every call that returned.
pub fn put_pieces(
    conn: &mut Connection,
    generation: &str,
    items: Vec<PieceItem>,
    folds: Vec<FoldItem>,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    let (section_count, required) = writable(&tx, generation)?;
    let required: Vec<u32> = serde_json::from_str(&required)?;
    let required: std::collections::HashSet<u32> = required.into_iter().collect();
    for item in items {
        if item.section_index >= section_count || !required.contains(&item.section_index) {
            return Err(invalid("A section outside the run's required sections"));
        }
        store_part(
            &tx,
            "piece_text",
            "section_index",
            // The folded text stands for the section it was folded from.
            &["pieces", "piece_folds"],
            item.section_index,
            item.part,
            &item.text,
        )?;
        let Some(done) = item.done else { continue };
        let units = stored_parts(
            &tx,
            "piece_text",
            "section_index",
            item.section_index,
            done.parts,
        )?;
        if units != done.chars {
            return Err(invalid("A section's length differs from its parts"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO pieces (section_index, href, chars, has_text, parts, cuts, layout, outline)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                item.section_index,
                done.href,
                done.chars as i64,
                done.has_text,
                done.parts,
                done.cuts.get(),
                done.layout.get(),
                done.outline.as_ref().map(|outline| outline.get())
            ],
        )?;
        tx.execute(
            "DELETE FROM failures WHERE section_index = ?1",
            [item.section_index],
        )?;
        tx.execute(
            "DELETE FROM unsupported WHERE section_index = ?1",
            [item.section_index],
        )?;
        if done.has_text {
            tx.execute("UPDATE run SET has_text = 1 WHERE id = 1", [])?;
        }
    }
    for fold in folds {
        if fold.section_index >= section_count || !required.contains(&fold.section_index) {
            return Err(invalid("A section outside the run's required sections"));
        }
        store_part(
            &tx,
            "piece_fold_text",
            "section_index",
            &["piece_folds"],
            fold.section_index,
            fold.part,
            &fold.text,
        )?;
        let Some(done) = fold.done else { continue };
        let units = stored_parts(
            &tx,
            "piece_fold_text",
            "section_index",
            fold.section_index,
            done.parts,
        )?;
        if units != done.units {
            return Err(invalid("A folded section's length differs from its parts"));
        }
        // Folded text stands for a stored section, written with it.
        let stored: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM pieces WHERE section_index = ?1)",
            [fold.section_index],
            |row| row.get(0),
        )?;
        if !stored || done.locale.is_empty() || done.locale.len() > 256 {
            return Err(invalid("Folded text without its section"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO piece_folds (section_index, locale, units, parts, has_text)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                fold.section_index,
                done.locale,
                done.units as i64,
                done.parts,
                done.has_text
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Replace the run's failed and unsupported sections with the writer's.
pub fn put_outcomes(
    conn: &mut Connection,
    generation: &str,
    failures: &[Failure],
    unsupported: &[u32],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    let (section_count, _) = writable(&tx, generation)?;
    tx.execute_batch("DELETE FROM failures; DELETE FROM unsupported;")?;
    for failure in failures {
        if failure.section_index >= section_count || failure.code.is_empty() {
            return Err(invalid("Invalid section failure"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO failures (section_index, code) VALUES (?1, ?2)",
            params![failure.section_index, failure.code],
        )?;
    }
    for index in unsupported {
        if *index >= section_count {
            return Err(invalid("Invalid unsupported section"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO unsupported (section_index) VALUES (?1)",
            [index],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// What cutting a section into chapters needs of it, without its text.
#[derive(Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PieceCuts {
    pub section_index: u32,
    pub href: Option<String>,
    pub chars: u64,
    pub has_text: bool,
    pub cuts: Box<RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<Box<RawValue>>,
}

fn raw(text: String) -> Result<Box<RawValue>, CommandError> {
    RawValue::from_string(text).map_err(CommandError::from)
}

/// The sections of a run from `from`, in order, at most `limit` of them.
pub fn piece_cuts(
    conn: &Connection,
    generation: &str,
    from: u32,
    limit: u32,
    outlines: bool,
) -> Result<Vec<PieceCuts>, CommandError> {
    current(conn, generation)?;
    let mut stmt = conn.prepare(
        "SELECT section_index, href, chars, has_text, cuts, outline FROM pieces
         WHERE section_index >= ?1 ORDER BY section_index LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![from, limit.clamp(1, 10_000)], |row| {
        Ok((
            row.get::<_, u32>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, bool>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (section_index, href, chars, has_text, cuts, outline) = row?;
        out.push(PieceCuts {
            section_index,
            href,
            chars: chars as u64,
            has_text,
            cuts: raw(cuts)?,
            outline: match (outlines, outline) {
                (true, Some(outline)) => Some(raw(outline)?),
                _ => None,
            },
        });
    }
    Ok(out)
}

/// A bounded slice of a stored text: the parts from `from_part` up to the
/// read budget (always at least one), and where to continue.
#[derive(Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TextParts {
    pub parts: Vec<String>,
    pub next_part: Option<u32>,
}

fn read_parts(
    conn: &Connection,
    table: &str,
    key: &str,
    index: u32,
    total: u32,
    from_part: u32,
    budget: usize,
) -> Result<TextParts, CommandError> {
    let budget = budget.clamp(1, MAX_READ_UNITS);
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT part, units, text FROM {table} WHERE {key} = ?1 AND part >= ?2 ORDER BY part"
    ))?;
    let mut rows = stmt.query(params![index, from_part])?;
    let mut parts = Vec::new();
    let mut used = 0usize;
    let mut next = from_part;
    while let Some(row) = rows.next()? {
        let part: u32 = row.get(0)?;
        let units: i64 = row.get(1)?;
        if part != next {
            return Err(CommandError::internal("derived text part is missing"));
        }
        if !parts.is_empty() && used + units as usize > budget {
            break;
        }
        parts.push(row.get::<_, String>(2)?);
        used += units as usize;
        next += 1;
    }
    Ok(TextParts {
        parts,
        next_part: (next < total).then_some(next),
    })
}

/// A section's stored text and offsets.
#[derive(Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PieceRead {
    pub section_index: u32,
    pub href: Option<String>,
    pub chars: u64,
    pub cuts: Box<RawValue>,
    pub layout: Box<RawValue>,
    #[serde(flatten)]
    pub text: TextParts,
}

/// A section's text, from `from_part`. Any run that holds the section: the
/// cutting reads them before it publishes, and the reader's positions after.
pub fn read_piece(
    conn: &Connection,
    generation: &str,
    section_index: u32,
    from_part: u32,
    budget: usize,
) -> Result<Option<PieceRead>, CommandError> {
    current(conn, generation)?;
    let row = conn
        .query_row(
            "SELECT href, chars, parts, cuts, layout FROM pieces WHERE section_index = ?1",
            [section_index],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, u32>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((href, chars, parts, cuts, layout)) = row else {
        return Ok(None);
    };
    let text = read_parts(
        conn,
        "piece_text",
        "section_index",
        section_index,
        parts,
        from_part,
        budget,
    )?;
    Ok(Some(PieceRead {
        section_index,
        href,
        chars: chars as u64,
        cuts: raw(cuts)?,
        layout: raw(layout)?,
        text,
    }))
}

/// Where a slice of a section lands in a chapter's text (UTF-16 offsets).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChapterSource {
    pub section_index: u32,
    pub start: u64,
    pub end: u64,
    pub at: u64,
}

#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChapterDone {
    pub parts: u32,
    pub chars: u64,
    #[serde(default)]
    pub title: Option<String>,
    pub hrefs: Vec<String>,
    pub sources: Vec<ChapterSource>,
    pub blocks: u32,
    pub unit: String,
    pub layout: Box<RawValue>,
}

#[derive(Deserialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChapterItem {
    pub chapter_index: u32,
    pub part: u32,
    pub text: String,
    #[serde(default)]
    pub done: Option<ChapterDone>,
}

/// Discard an open run's chapters: cutting starts over from the first.
pub fn reset_chapters(conn: &mut Connection, generation: &str) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    writable(&tx, generation)?;
    tx.execute_batch("DELETE FROM chapters; DELETE FROM chapter_text;")?;
    tx.commit()?;
    Ok(())
}

/// Append chapters (or parts of them) to an open run.
pub fn put_chapters(
    conn: &mut Connection,
    generation: &str,
    items: Vec<ChapterItem>,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    let (section_count, _) = writable(&tx, generation)?;
    for item in items {
        store_part(
            &tx,
            "chapter_text",
            "chapter_index",
            &["chapters"],
            item.chapter_index,
            item.part,
            &item.text,
        )?;
        let Some(done) = item.done else { continue };
        let units = stored_parts(
            &tx,
            "chapter_text",
            "chapter_index",
            item.chapter_index,
            done.parts,
        )?;
        if units != done.chars
            || done.sources.iter().any(|source| {
                source.section_index >= section_count
                    || source.start > source.end
                    || source.at > done.chars
            })
        {
            return Err(invalid("A chapter's length or sources are inconsistent"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO chapters (chapter_index, title, chars, parts, hrefs, sources, blocks, unit, layout)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                item.chapter_index,
                done.title,
                done.chars as i64,
                done.parts,
                serde_json::to_string(&done.hrefs)?,
                serde_json::to_string(&done.sources)?,
                done.blocks,
                done.unit,
                done.layout.get()
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Publish an open run: every required section read, chapters 0..count
/// stored. Afterwards it is read-only until a new generation replaces it.
pub fn finalize(
    conn: &mut Connection,
    generation: &str,
    chapter_count: u32,
    outline: Option<&RawValue>,
) -> Result<TextRun, CommandError> {
    let tx = conn.transaction()?;
    writable(&tx, generation)?;
    let (required, pieces): (u32, u32) = tx.query_row(
        "SELECT required_count, (SELECT COUNT(*) FROM pieces) FROM run WHERE id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let (count, max): (u32, Option<u32>) = tx.query_row(
        "SELECT COUNT(*), MAX(chapter_index) FROM chapters",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if required == 0 || pieces != required {
        return Err(invalid(
            "Every required section must be read before publishing",
        ));
    }
    if count != chapter_count || (chapter_count > 0 && max != Some(chapter_count - 1)) {
        return Err(invalid("The published chapters are incomplete"));
    }
    tx.execute(
        "UPDATE run SET finalized = 1, chapter_count = ?1, outline = ?2, extracted_at = ?3 WHERE id = 1",
        params![chapter_count, outline.map(RawValue::get), now()],
    )?;
    let run = run_row(&tx)?.ok_or_else(|| CommandError::internal("derived text run vanished"))?;
    tx.commit()?;
    Ok(run)
}

/// A chapter, without its text and layout.
#[derive(Serialize, Debug, Clone, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChapterMeta {
    pub index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub chars: u64,
    pub hrefs: Vec<String>,
    pub sources: Vec<ChapterSource>,
    pub blocks: u32,
    pub unit: String,
}

/// The published chapters from `from`, at most `limit` of them.
pub fn chapters(
    conn: &Connection,
    generation: &str,
    from: u32,
    limit: u32,
) -> Result<Vec<ChapterMeta>, CommandError> {
    readable(conn, generation)?;
    let mut stmt = conn.prepare(
        "SELECT chapter_index, title, chars, hrefs, sources, blocks, unit FROM chapters
         WHERE chapter_index >= ?1 ORDER BY chapter_index LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![from, limit.clamp(1, 10_000)], |row| {
        Ok((
            row.get::<_, u32>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, u32>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (index, title, chars, hrefs, sources, blocks, unit) = row?;
        out.push(ChapterMeta {
            index,
            title,
            chars: chars as u64,
            hrefs: serde_json::from_str(&hrefs)?,
            sources: serde_json::from_str(&sources)?,
            blocks,
            unit,
        });
    }
    Ok(out)
}

/// A published chapter's text from `from_part`; its layout with the first part.
#[derive(Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRead {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<Box<RawValue>>,
    #[serde(flatten)]
    pub text: TextParts,
}

pub fn read_chapter(
    conn: &Connection,
    generation: &str,
    chapter_index: u32,
    from_part: u32,
    budget: usize,
    with_layout: bool,
) -> Result<Option<ChapterRead>, CommandError> {
    readable(conn, generation)?;
    let row = conn
        .query_row(
            "SELECT parts, layout FROM chapters WHERE chapter_index = ?1",
            [chapter_index],
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((parts, layout)) = row else {
        return Ok(None);
    };
    let text = if budget == 0 {
        TextParts {
            parts: Vec::new(),
            next_part: Some(from_part).filter(|part| *part < parts),
        }
    } else {
        read_parts(
            conn,
            "chapter_text",
            "chapter_index",
            chapter_index,
            parts,
            from_part,
            budget,
        )?
    };
    Ok(Some(ChapterRead {
        layout: if with_layout {
            Some(raw(layout)?)
        } else {
            None
        },
        text,
    }))
}

/// The navigation stored with the published text, if the book's own needed one.
pub fn outline(conn: &Connection, generation: &str) -> Result<Option<Box<RawValue>>, CommandError> {
    readable(conn, generation)?;
    let outline: Option<String> =
        conn.query_row("SELECT outline FROM run WHERE id = 1", [], |row| row.get(0))?;
    outline.map(raw).transpose()
}

#[cfg(test)]
#[path = "book_text_tests.rs"]
mod tests;
