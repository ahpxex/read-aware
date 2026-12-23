//! Book files kept open between requests, for the native readers a page of
//! the reader is served from (`book_archive.rs`, `palm_book.rs`).
//!
//! A page asks for its resources in a burst; reopening the file and rereading
//! its directory for each would cost more than the resource. Between bursts
//! the file is closed: books may be on a drive the reader wants to eject, and
//! a file kept open on a drive that went away and came back reads nothing.
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime},
};

use tauri::Manager;

use crate::error::CommandError;
use crate::storage::{get_blob_record_inner, DataDir, Db};

/// The books in the reader and its standby are the ones in use at a time.
const OPEN_BOOKS: usize = 3;
/// How long after its last use a book's file is closed.
const IDLE: Duration = if cfg!(test) {
    Duration::from_secs(2)
} else {
    Duration::from_secs(10)
};

pub fn unavailable(message: impl Into<String>) -> CommandError {
    CommandError::new("library/content-unavailable", message)
}

/// Book ids are UUIDs; anything else is not a lookup key.
fn valid_book_id(book_id: &str) -> bool {
    !book_id.is_empty()
        && book_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

/// The book's file and its content hash, or `None` when the bytes are not on
/// this device (a book synced in without its file).
fn book_file<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    book_id: &str,
) -> Result<Option<(PathBuf, String)>, CommandError> {
    if !valid_book_id(book_id) {
        return Err(unavailable("Book file requires a book id"));
    }
    let db = app.state::<Db>();
    let data_dir = app.state::<DataDir>();
    let conn = db.0.lock()?;
    let record = get_blob_record_inner(&conn, &data_dir.0, &format!("bookfile:{book_id}"))?;
    drop(conn);
    let Some((path, info)) = record else {
        return Ok(None);
    };
    let sha256 = info
        .sha256
        .ok_or_else(|| unavailable("Book file has no content revision"))?;
    Ok(Some((path, sha256)))
}

/// A reader over an open book file, shared by the requests using it.
type Shared<T> = Arc<Mutex<T>>;

struct Open<T> {
    book_id: String,
    /// The file's content hash: a replaced file is another book.
    sha256: String,
    path: PathBuf,
    /// The file at `path` when it was opened, to know it from one that
    /// replaced it.
    stamp: Stamp,
    /// `None` once it has not been used for a while.
    reader: Option<Shared<T>>,
    used: Instant,
}

type Stamp = (Option<SystemTime>, u64);

fn stamp(path: &Path) -> std::io::Result<Stamp> {
    let file = std::fs::metadata(path)?;
    Ok((file.modified().ok(), file.len()))
}

struct Books<T> {
    /// The most recently used books of one kind, least recent first.
    books: Vec<Open<T>>,
    /// Whether a thread waits to close the ones no longer used.
    closing: bool,
}

pub struct OpenBooks<T>(Arc<Mutex<Books<T>>>);

impl<T> Default for OpenBooks<T> {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Books {
            books: Vec::new(),
            closing: false,
        })))
    }
}

/// A book's reader, the content it is on, and whether earlier requests used it.
struct Lent<T> {
    reader: Shared<T>,
    sha256: String,
    reused: bool,
}

impl<T: Send + 'static> OpenBooks<T> {
    /// What `read` makes of the book's file and content hash, or `None` when
    /// the file is not on this device. The file is opened once for the
    /// requests that come together. `expected` pins a request to one content:
    /// a URL minted for an earlier file must not read a newer one.
    pub fn read<R: tauri::Runtime, V>(
        &self,
        app: &tauri::AppHandle<R>,
        book_id: &str,
        expected: Option<&str>,
        open: impl Fn(&Path) -> Result<T, CommandError>,
        read: impl Fn(&mut T, &str) -> Result<V, CommandError>,
    ) -> Result<Option<V>, CommandError> {
        let Some(lent) = self.lend(app, book_id, expected, &open)? else {
            return Ok(None);
        };
        let found = read(&mut *lent.reader.lock()?, &lent.sha256);
        let Err(error) = found else {
            return found.map(Some);
        };
        self.close(book_id)?;
        if !lent.reused {
            return Err(error);
        }
        // The file was opened a while ago. If its drive went away since, only
        // opening it again tells whether it is back.
        let Some(again) = self.lend(app, book_id, expected, &open)? else {
            return Ok(None);
        };
        let found = read(&mut *again.reader.lock()?, &again.sha256);
        found.map(Some)
    }

    fn lend<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        book_id: &str,
        expected: Option<&str>,
        open: &impl Fn(&Path) -> Result<T, CommandError>,
    ) -> Result<Option<Lent<T>>, CommandError> {
        // A request pinned to the content a book was last read as needs
        // nothing looked up: the hash names the bytes, whatever the library
        // says by now. This is every resource a page loads, and it must not
        // wait behind whoever holds the database.
        if let Some(expected) = expected {
            if let Some(lent) = self.held(book_id, expected, open)? {
                return Ok(Some(lent));
            }
        }
        let Some((path, sha256)) = book_file(app, book_id)? else {
            return Ok(None);
        };
        if expected.is_some_and(|expected| expected != sha256) {
            return Err(CommandError::new(
                "reader/stale-location",
                "Book file belongs to another content revision",
            ));
        }
        if let Some(lent) = self.held(book_id, &sha256, open)? {
            return Ok(Some(lent));
        }
        let stamp = stamp(&path)?;
        let reader = Arc::new(Mutex::new(open(&path)?));
        self.keep(Open {
            book_id: book_id.to_owned(),
            sha256: sha256.clone(),
            path,
            stamp,
            reader: Some(reader.clone()),
            used: Instant::now(),
        })?;
        Ok(Some(Lent {
            reader,
            sha256,
            reused: false,
        }))
    }

    /// The reader of this content of the book, now the most recently used:
    /// the open one, or one on the same file opened again.
    fn held(
        &self,
        book_id: &str,
        sha256: &str,
        open: &impl Fn(&Path) -> Result<T, CommandError>,
    ) -> Result<Option<Lent<T>>, CommandError> {
        let mut entry = {
            let mut state = self.0.lock()?;
            let Some(index) = state
                .books
                .iter()
                .position(|entry| entry.book_id == book_id && entry.sha256 == sha256)
            else {
                return Ok(None);
            };
            let mut entry = state.books.remove(index);
            entry.used = Instant::now();
            if let Some(reader) = entry.reader.clone() {
                state.books.push(entry);
                return Ok(Some(Lent {
                    reader,
                    sha256: sha256.to_owned(),
                    reused: true,
                }));
            }
            entry
        };
        // Opened without the lock: a drive that slept takes seconds, and the
        // other books are not on it. Moved or replaced, the library knows.
        if stamp(&entry.path).ok().as_ref() != Some(&entry.stamp) {
            return Ok(None);
        }
        let Ok(reader) = open(&entry.path) else {
            return Ok(None);
        };
        let reader = Arc::new(Mutex::new(reader));
        entry.reader = Some(reader.clone());
        self.keep(entry)?;
        Ok(Some(Lent {
            reader,
            sha256: sha256.to_owned(),
            reused: false,
        }))
    }

    fn keep(&self, entry: Open<T>) -> Result<(), CommandError> {
        let mut state = self.0.lock()?;
        state.books.retain(|other| other.book_id != entry.book_id);
        state.books.push(entry);
        while state.books.len() > OPEN_BOOKS {
            state.books.remove(0);
        }
        if !state.closing {
            let books = self.0.clone();
            state.closing = std::thread::Builder::new()
                .name("book-files".into())
                .spawn(move || close_when_idle(&books))
                .inspect_err(|error| log::warn!("book files stay open: {error}"))
                .is_ok();
        }
        Ok(())
    }

    /// Lets go of the book's file; requests still reading it finish.
    fn close(&self, book_id: &str) -> Result<(), CommandError> {
        for entry in &mut self.0.lock()?.books {
            if entry.book_id == book_id {
                entry.reader = None;
            }
        }
        Ok(())
    }
}

/// Closes each file `IDLE` after its last use, until none is open.
fn close_when_idle<T>(books: &Mutex<Books<T>>) {
    loop {
        let next = {
            let mut state = books.lock().unwrap_or_else(|error| error.into_inner());
            let mut next: Option<Duration> = None;
            for entry in &mut state.books {
                if entry.reader.is_none() {
                    continue;
                }
                let left = IDLE.saturating_sub(entry.used.elapsed());
                if left.is_zero() {
                    entry.reader = None;
                } else {
                    next = Some(next.map_or(left, |next| next.min(left)));
                }
            }
            if next.is_none() {
                state.closing = false;
            }
            next
        };
        match next {
            Some(wait) => std::thread::sleep(wait),
            None => return,
        }
    }
}

/// What a resource route answers: the bytes and their media type, or the
/// status that says why not.
pub type Served = Result<(Vec<u8>, &'static str), u16>;
/// No such book, file or resource, or a URL minted for an earlier file.
pub const NOT_FOUND: u16 = 404;
/// The file is there and could not be read as its format: the book is damaged.
pub const UNREADABLE: u16 = 422;

/// The status a failed read is answered with.
pub fn failure_status(error: &CommandError) -> u16 {
    if error.code == "book/parse-failed" {
        UNREADABLE
    } else {
        NOT_FOUND
    }
}

/// The content revision a request names, without its `sha256:` prefix.
/// Unpinned, a request could read a file that replaced the one asked about.
pub fn pinned_revision(content_version: &str) -> Result<&str, CommandError> {
    content_version.strip_prefix("sha256:").ok_or_else(|| {
        CommandError::new(
            "reader/stale-location",
            "Book file requires its content revision",
        )
    })
}

#[cfg(test)]
#[path = "book_files_tests.rs"]
mod tests;
