//! Handing a library book's original file back out: where its bytes live on
//! this device, the file name an export gives them, and writing copies into a
//! folder without ever replacing a file that is already there.
//!
//! The desktop shell (single and bulk export, the Agent's export-only book
//! resource) and the `ra` CLI all export through this module, so a book gets
//! the same name and the same bytes whichever way it leaves the library.
use crate::book_format::BOOK_IMPORT_FORMATS;
use crate::error::CommandError;
use crate::storage::{get_blob_record_inner, get_book_inner, Db, LibraryBook};
use rusqlite::Connection;
use schemars::JsonSchema;
use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

/// The error code for a book whose file is not on this device: a book synced
/// in from another device before (or without) its bytes, or a plugin-provided
/// virtual book, which has no file at all.
pub const CODE_CONTENT_UNAVAILABLE: &str = "library/content-unavailable";
pub const CODE_BOOK_NOT_FOUND: &str = "library/book-not-found";

/// The placeholder import writes when neither the file nor its name says who
/// wrote the book (`file_name.rs`); it does not belong in an exported name.
const UNKNOWN_AUTHOR: &str = "Unknown author";
/// Room for the stem in bytes. Common file systems cap a name at 255 bytes;
/// this leaves space for the extension and a collision suffix (" (9999)").
const MAX_STEM_BYTES: usize = 200;
/// How many collision suffixes `create_unique` tries before giving up.
const MAX_NAME_ATTEMPTS: u32 = 10_000;

/// A book's original file as this device stores it.
#[derive(Debug, Clone)]
pub struct BookOriginal {
    pub book_id: String,
    /// The managed blob holding the exact bytes that were imported.
    pub path: PathBuf,
    /// What an export calls it: see [`export_file_name`].
    pub export_name: String,
    pub mime_type: String,
    pub byte_size: u64,
    pub sha256: Option<String>,
}

/// The book's original file. `Err(library/book-not-found)` when there is no
/// such book; `Ok(None)` when the book exists but its file is not on this
/// device.
pub fn book_original(
    conn: &Connection,
    data_dir: &Path,
    book_id: &str,
) -> Result<Option<BookOriginal>, CommandError> {
    let book = get_book_inner(conn, book_id)?.ok_or_else(|| {
        CommandError::new(CODE_BOOK_NOT_FOUND, format!("No book with id {book_id}"))
    })?;
    original_of(conn, data_dir, &book)
}

/// [`book_original`] for a book already read.
pub fn original_of(
    conn: &Connection,
    data_dir: &Path,
    book: &LibraryBook,
) -> Result<Option<BookOriginal>, CommandError> {
    let Some((path, info)) =
        get_blob_record_inner(conn, data_dir, &format!("bookfile:{}", book.id))?
    else {
        return Ok(None);
    };
    let mime_type = info
        .mime_type
        .filter(|mime| !mime.is_empty())
        .unwrap_or_else(|| book.mime_type.clone());
    Ok(Some(BookOriginal {
        book_id: book.id.clone(),
        path,
        export_name: export_file_name(&book.title, &book.author, &book.file_name, &book.format),
        mime_type: if mime_type.is_empty() {
            "application/octet-stream".to_owned()
        } else {
            mime_type
        },
        byte_size: info.byte_size,
        sha256: info.sha256,
    }))
}

/// The name an exported original gets: "Title - Author.ext", the book's own
/// file name when it has no title, and safe on every platform the app or the
/// CLI runs on. The extension is the one the file was imported with (so an
/// ".fb2.zip" stays one), else the format's usual one.
pub fn export_file_name(title: &str, author: &str, file_name: &str, format: &str) -> String {
    let (original_stem, original_extension) = split_extension(file_name);
    let extension = original_extension.map(str::to_owned).or_else(|| {
        BOOK_IMPORT_FORMATS
            .iter()
            .find(|entry| entry.format == format)
            .and_then(|entry| entry.extensions.first())
            .map(|extension| (*extension).to_owned())
    });
    let title = clean_component(title);
    let author = clean_component(author);
    let stem = if title.is_empty() {
        clean_component(original_stem)
    } else if author.is_empty() || author.eq_ignore_ascii_case(UNKNOWN_AUTHOR) {
        title
    } else {
        // A long title gives way, not the author, so the name still says
        // whose book it is; the author keeps at most half the room.
        let author = truncate_bytes(&author, MAX_STEM_BYTES / 2).trim_end();
        let title = truncate_bytes(&title, MAX_STEM_BYTES - " - ".len() - author.len()).trim_end();
        format!("{title} - {author}")
    };
    let stem = safe_stem(&stem);
    match extension {
        Some(extension) => format!("{stem}.{extension}"),
        None => stem,
    }
}

/// A known book extension at the end of `file_name` (longest match, in the
/// file's own case), else its last extension when that looks like one.
fn split_extension(file_name: &str) -> (&str, Option<&str>) {
    let known = BOOK_IMPORT_FORMATS
        .iter()
        .flat_map(|entry| entry.extensions.iter())
        .filter_map(|extension| {
            // `.` plus an ASCII extension: a byte suffix of the same length.
            let at = file_name.len().checked_sub(extension.len() + 1)?;
            let suffix = file_name.get(at..)?.strip_prefix('.')?;
            (at > 0 && suffix.eq_ignore_ascii_case(extension)).then_some(at)
        })
        .min();
    if let Some(at) = known {
        return (&file_name[..at], Some(&file_name[at + 1..]));
    }
    match file_name.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && (1..=8).contains(&extension.len())
                && extension.chars().all(|c| c.is_ascii_alphanumeric()) =>
        {
            (stem, Some(extension))
        }
        _ => (file_name, None),
    }
}

/// One part of a name: characters that separate paths or that Windows,
/// macOS or Android refuse become "_", control characters disappear, and runs
/// of whitespace collapse to one space.
pub(crate) fn clean_component(value: &str) -> String {
    let replaced: String = value
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            other => other,
        })
        .collect();
    replaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A stem no file system rejects: no leading dot (a hidden file) and no
/// trailing dots or spaces (Windows drops them), not a reserved Windows
/// device name, and short enough for a 255-byte name.
fn safe_stem(stem: &str) -> String {
    let mut stem = truncate_bytes(stem, MAX_STEM_BYTES)
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' '])
        .to_owned();
    if stem.is_empty() {
        stem = "book".to_owned();
    }
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((device.starts_with("COM") || device.starts_with("LPT"))
            && device.len() == 4
            && device.as_bytes()[3].is_ascii_digit());
    if reserved {
        stem.push('_');
    }
    stem
}

fn truncate_bytes(value: &str, max: usize) -> &str {
    if value.len() <= max {
        return value;
    }
    let mut end = max;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

/// `name`, then "stem (2).ext", "stem (3).ext"… for a name that is taken.
fn candidate_names(name: &str) -> impl Iterator<Item = String> + '_ {
    let (stem, extension) = split_extension(name);
    (1..=MAX_NAME_ATTEMPTS).map(move |attempt| match (attempt, extension) {
        (1, _) => name.to_owned(),
        (n, Some(extension)) => format!("{stem} ({n}).{extension}"),
        (n, None) => format!("{stem} ({n})"),
    })
}

fn names_exhausted(name: &str, dir: &Path) -> CommandError {
    CommandError::internal(format!(
        "Too many files named like {name} in {}",
        dir.display()
    ))
}

/// Create `name` in `dir`, or "stem (2).ext", "stem (3).ext"… when a file by
/// that name (in any case, on a case-insensitive volume) is already there.
/// Creation is exclusive, so an existing file is never opened, let alone
/// truncated, even if another process creates it concurrently.
pub fn create_unique(dir: &Path, name: &str) -> Result<(File, PathBuf), CommandError> {
    for candidate in candidate_names(name) {
        let path = dir.join(&candidate);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((file, path)),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(CommandError::context(
                    &format!("Cannot create {}", path.display()),
                    error,
                ))
            }
        }
    }
    Err(names_exhausted(name, dir))
}

/// Put `original` into a private staging `dir` under its export name (made
/// unique) as a hard link to the stored blob, so staging a whole library for
/// a platform export picker does not double its size on disk; a copy when the
/// file system cannot link. Only for an app-private stage that is read once
/// and deleted: a linked file *is* the library's blob, so nothing may write
/// to it. Returns the staged file's name.
pub fn stage_into_dir(original: &BookOriginal, dir: &Path) -> Result<String, CommandError> {
    for candidate in candidate_names(&original.export_name) {
        match std::fs::hard_link(&original.path, dir.join(&candidate)) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => {
                log::info!("staging by copy, the blob cannot be linked: {error}");
                let path = export_into_dir(original, dir)?;
                return Ok(path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default());
            }
        }
    }
    Err(names_exhausted(&original.export_name, dir))
}

/// Copy `original` into `dir` under its export name (made unique). The new
/// file is synced before this returns; a copy that fails part-way is removed.
pub fn export_into_dir(original: &BookOriginal, dir: &Path) -> Result<PathBuf, CommandError> {
    let (mut file, path) = create_unique(dir, &original.export_name)?;
    let copied = (|| -> Result<(), CommandError> {
        let mut source = File::open(&original.path)?;
        std::io::copy(&mut source, &mut file)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();
    match copied {
        Ok(()) => Ok(path),
        Err(error) => {
            drop(file);
            if let Err(cleanup) = std::fs::remove_file(&path) {
                log::warn!(
                    "could not remove the partial export {}: {cleanup}",
                    path.display()
                );
            }
            Err(error)
        }
    }
}

/// A folder's name need not be Unicode (Linux allows any bytes), and serde
/// refuses such a path: the whole report would be lost. What cannot be written
/// shows as U+FFFD.
fn path_as_text<S: serde::Serializer>(
    path: &Option<PathBuf>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    path.as_ref()
        .map(|path| path.to_string_lossy())
        .serialize(serializer)
}

/// What happened to one book of a bulk export.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum BookExport {
    /// The copy is in place; `file_name` is what it is called there.
    #[serde(rename_all = "camelCase")]
    Exported {
        book_id: String,
        file_name: String,
        /// Where it landed, when that is a path (not a document provider's).
        #[serde(
            skip_serializing_if = "Option::is_none",
            serialize_with = "path_as_text"
        )]
        path: Option<PathBuf>,
    },
    /// The book's file is not on this device.
    #[serde(rename_all = "camelCase")]
    Unavailable { book_id: String },
    #[serde(rename_all = "camelCase")]
    Failed {
        book_id: String,
        code: String,
        message: String,
    },
}

impl BookExport {
    pub fn failed(book_id: &str, error: CommandError) -> Self {
        BookExport::Failed {
            book_id: book_id.to_owned(),
            code: error.code,
            message: error.message,
        }
    }
}

/// Resolve each book's original under a short database lock, then hand it to
/// `write`. Every book is attempted; one failure never stops the rest.
pub fn export_each(
    db: &Db,
    data_dir: &Path,
    book_ids: &[String],
    mut write: impl FnMut(&BookOriginal) -> Result<(String, Option<PathBuf>), CommandError>,
) -> Vec<BookExport> {
    book_ids
        .iter()
        .map(|book_id| {
            let resolved =
                db.0.lock()
                    .and_then(|conn| book_original(&conn, data_dir, book_id));
            match resolved {
                Ok(Some(original)) => match write(&original) {
                    Ok((file_name, path)) => BookExport::Exported {
                        book_id: book_id.clone(),
                        file_name,
                        path,
                    },
                    Err(error) => BookExport::failed(book_id, error),
                },
                Ok(None) => BookExport::Unavailable {
                    book_id: book_id.clone(),
                },
                Err(error) => BookExport::failed(book_id, error),
            }
        })
        .collect()
}

/// Export each book into `dir`, never replacing a file already there.
pub fn export_books_to_dir(
    db: &Db,
    data_dir: &Path,
    book_ids: &[String],
    dir: &Path,
) -> Vec<BookExport> {
    export_each(db, data_dir, book_ids, |original| {
        let path = export_into_dir(original, dir)?;
        let file_name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok((file_name, Some(path)))
    })
}

#[cfg(test)]
#[path = "book_export_tests.rs"]
mod tests;
