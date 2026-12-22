//! Highlights and notes from a Kobo e-reader's `KoboReader.sqlite`, for the
//! annotation import (docs/features/annotation-import.md).
//!
//! The database is the user's file from another device, so it is untrusted:
//! it is opened read-only and immutable, with the schema treated as untrusted
//! and defensive mode on, and every column this reads is probed first, since
//! firmware versions differ (`Type`, `Color` and `Hidden` arrived late).
//! Rows and text are capped. Matching a book and placing a passage are the
//! host's work; this only reports what the device recorded.
use crate::error::CommandError;
use rusqlite::config::DbConfig;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use schemars::JsonSchema;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

pub const CODE_IMPORT_UNRECOGNIZED: &str = "annotations/import-unrecognized";

/// Bookmarks read at most; a device holds a few thousand.
const MAX_ROWS: usize = 100_000;
/// The longest passage a highlight event accepts (`annotation_range`).
const MAX_TEXT_CHARS: usize = 48_000;
/// The longest note body the annotation commands accept.
const MAX_NOTE_CHARS: usize = 100_000;

#[derive(Debug, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KoboAnnotation {
    /// The highlighted passage, as the device rendered it.
    pub text: String,
    pub note: Option<String>,
    /// `DateCreated` verbatim; the device writes UTC.
    pub created: Option<String>,
    /// The chapter document's `ContentID`, naming the book file and the
    /// document inside it.
    pub content_id: String,
    /// The chapter's place in the book plus the progress through it: orders
    /// a book's passages when the device recorded both.
    pub position: Option<f64>,
}

#[derive(Debug, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KoboBook {
    pub volume_id: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub annotations: Vec<KoboAnnotation>,
}

#[derive(Debug, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KoboExport {
    pub books: Vec<KoboBook>,
    /// Dog-ears and handwriting: places without a passage, which the import
    /// does not bring over.
    pub bookmarks: u32,
}

fn unrecognized(message: &str) -> CommandError {
    CommandError::new(CODE_IMPORT_UNRECOGNIZED, message)
}

fn clip(value: String, max: usize) -> String {
    match value.char_indices().nth(max) {
        Some((end, _)) => value[..end].to_string(),
        None => value,
    }
}

fn columns(conn: &Connection, table: &str) -> Result<HashSet<String>, CommandError> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT type FROM sqlite_schema WHERE name = ?1 COLLATE NOCASE",
            [table],
            |row| row.get(0),
        )
        .optional()?;
    if kind.as_deref() != Some("table") {
        return Ok(HashSet::new());
    }
    let mut statement = conn.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let names = statement
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<Result<HashSet<_>, _>>()?;
    Ok(names)
}

/// A column the query reads when this firmware has it, `NULL` otherwise.
fn optional(columns: &HashSet<String>, alias: &str, name: &str) -> String {
    if columns.contains(name) {
        format!("{alias}.\"{name}\"")
    } else {
        "NULL".to_string()
    }
}

fn open(path: &Path) -> Result<Connection, CommandError> {
    let mut uri = url_path(path);
    uri.push_str("?immutable=1");
    let conn = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| unrecognized("Not a readable SQLite database"))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)?;
    // The header is read lazily: a file that is not SQLite fails here.
    conn.query_row("SELECT count(*) FROM sqlite_schema", [], |row| {
        row.get::<_, i64>(0)
    })
    .map_err(|_| unrecognized("Not a readable SQLite database"))?;
    Ok(conn)
}

/// `file:` URI of a path. Everything a URI could read as syntax is
/// percent-encoded, separators and drive colons included, so SQLite decodes
/// exactly this path: `//` would begin an authority, which a Windows path that
/// starts with `\\` (a share, or `\\?\C:\…`) does not have.
fn url_path(path: &Path) -> String {
    let mut uri = String::from("file:");
    for &byte in path.as_os_str().as_encoded_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                uri.push(byte as char)
            }
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri
}

fn text_of(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

pub fn read_kobo_annotations(path: &Path) -> Result<KoboExport, CommandError> {
    let conn = open(path)?;
    let bookmark = columns(&conn, "Bookmark")?;
    let content = columns(&conn, "content")?;
    if !["VolumeID", "ContentID", "Text"]
        .iter()
        .all(|name| bookmark.contains(*name))
        || !["ContentID", "Title"]
            .iter()
            .all(|name| content.contains(*name))
    {
        return Err(unrecognized("Not a Kobo e-reader database"));
    }
    let hidden = if bookmark.contains("Hidden") {
        // Kobo keeps an annotation the reader deleted as a hidden row.
        "WHERE coalesce(b.\"Hidden\", 'false') <> 'true'"
    } else {
        ""
    };
    // The chapter's place in the book orders its passages; a chapter row
    // carries it in VolumeIndex. The chapters are joined once, grouped by
    // their ContentID, rather than looked up per bookmark: the database is
    // not ours, and without an index on ContentID a lookup per bookmark
    // scans the whole content table each time, which a few megabytes of
    // rows turn into minutes.
    let (position, chapters) =
        if content.contains("VolumeIndex") && bookmark.contains("ChapterProgress") {
            (
                "c.volume_index + b.\"ChapterProgress\"",
                "LEFT JOIN (SELECT \"ContentID\" AS id, min(\"VolumeIndex\") AS volume_index
                              FROM content GROUP BY \"ContentID\") c
                        ON c.id = b.\"ContentID\"",
            )
        } else {
            ("NULL", "")
        };
    let date = optional(&bookmark, "b", "DateCreated");
    let sql = format!(
        "SELECT b.\"VolumeID\", b.\"ContentID\", b.\"Text\", {annotation}, {date}, {position} AS position
           FROM Bookmark b {chapters} {hidden}
          ORDER BY b.\"VolumeID\", position, {date}
          LIMIT {limit}",
        annotation = optional(&bookmark, "b", "Annotation"),
        limit = MAX_ROWS + 1,
    );
    let mut statement = conn.prepare(&sql)?;
    let mut rows = statement.query([])?;
    let mut books: BTreeMap<String, Vec<KoboAnnotation>> = BTreeMap::new();
    let mut bookmarks = 0u32;
    let mut read = 0usize;
    while let Some(row) = rows.next()? {
        read += 1;
        if read > MAX_ROWS {
            return Err(CommandError::new(
                "annotations/import-too-large",
                "The database holds more bookmarks than one import reads",
            ));
        }
        // Columns are declared loosely in SQLite; read them as text whatever
        // their storage class, and skip a row whose identity is not text.
        let volume: Option<String> = row.get(0).ok();
        let content_id: Option<String> = row.get(1).ok();
        let (Some(volume), Some(content_id)) = (volume, content_id) else {
            continue;
        };
        let text = text_of(row.get(2).ok().flatten());
        let Some(text) = text else {
            bookmarks += 1;
            continue;
        };
        let note = text_of(row.get(3).ok().flatten()).map(|note| clip(note, MAX_NOTE_CHARS));
        books.entry(volume).or_default().push(KoboAnnotation {
            text: clip(text, MAX_TEXT_CHARS),
            note,
            created: text_of(row.get(4).ok().flatten()),
            content_id,
            position: row
                .get::<_, Option<f64>>(5)
                .ok()
                .flatten()
                .filter(|value| value.is_finite()),
        });
    }
    drop(rows);
    let kind = if content.contains("ContentType") {
        " AND \"ContentType\" = 6"
    } else {
        ""
    };
    // Each book's title and author: its first book row, read in one pass
    // over the content table rather than one lookup (one scan, without an
    // index) per book.
    let author = optional(&content, "content", "Attribution");
    let mut book_rows = conn.prepare(&format!(
        "SELECT \"ContentID\", \"Title\", {author} FROM content WHERE 1{kind}"
    ))?;
    let mut rows = book_rows.query([])?;
    let mut described: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    while let Some(row) = rows.next()? {
        let Ok(Some(id)) = row.get::<_, Option<String>>(0) else {
            continue;
        };
        if books.contains_key(&id) && !described.contains_key(&id) {
            let title = text_of(row.get(1).ok().flatten());
            let author = text_of(row.get(2).ok().flatten());
            described.insert(id, (title, author));
        }
    }
    drop(rows);
    let mut result = Vec::with_capacity(books.len());
    for (volume_id, annotations) in books {
        let (title, author) = described.remove(&volume_id).unwrap_or((None, None));
        result.push(KoboBook {
            volume_id,
            title,
            author,
            annotations,
        });
    }
    Ok(KoboExport {
        books: result,
        bookmarks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(dir: &Path, modern: bool) -> std::path::PathBuf {
        let path = dir.join("Kobo Reader.sqlite");
        let conn = Connection::open(&path).unwrap();
        if modern {
            conn.execute_batch(
                "CREATE TABLE content (ContentID TEXT, ContentType INTEGER, Title TEXT, Attribution TEXT, VolumeIndex INTEGER);
                 CREATE TABLE Bookmark (BookmarkID TEXT, VolumeID TEXT, ContentID TEXT, Text TEXT, Annotation TEXT,
                   DateCreated TEXT, ChapterProgress REAL, Hidden TEXT, Type TEXT, Color INTEGER);
                 INSERT INTO content VALUES
                   ('file:///mnt/onboard/dune.epub', 6, 'Dune', 'Frank Herbert', -1),
                   ('file:///mnt/onboard/dune.epub#(2)OEBPS/ch2.xhtml', 9, 'Chapter 2', NULL, 2),
                   ('file:///mnt/onboard/dune.epub#(1)OEBPS/ch1.xhtml', 9, 'Chapter 1', NULL, 1);
                 INSERT INTO Bookmark VALUES
                   ('b1', 'file:///mnt/onboard/dune.epub', 'file:///mnt/onboard/dune.epub#(2)OEBPS/ch2.xhtml',
                    '  Fear is the mind-killer.  ', 'The litany', '2024-03-01T10:00:00.000', 0.5, 'false', 'note', 0),
                   ('b2', 'file:///mnt/onboard/dune.epub', 'file:///mnt/onboard/dune.epub#(1)OEBPS/ch1.xhtml',
                    'A beginning is the time', NULL, '2024-03-01T09:00:00.000', 0.1, 'false', 'highlight', 1),
                   ('b3', 'file:///mnt/onboard/dune.epub', 'file:///mnt/onboard/dune.epub#(1)OEBPS/ch1.xhtml',
                    NULL, NULL, '2024-03-01T09:30:00.000', 0.2, 'false', 'dogear', NULL),
                   ('b4', 'file:///mnt/onboard/dune.epub', 'file:///mnt/onboard/dune.epub#(1)OEBPS/ch1.xhtml',
                    'Deleted on the device', NULL, '2024-03-01T09:40:00.000', 0.3, 'true', 'highlight', NULL),
                   ('b5', 'orphan-volume', 'orphan-volume!OEBPS!x.html', 'No book row', NULL, NULL, NULL, 'false', 'highlight', NULL);",
            )
            .unwrap();
        } else {
            conn.execute_batch(
                "CREATE TABLE content (ContentID TEXT, Title TEXT);
                 CREATE TABLE Bookmark (VolumeID TEXT, ContentID TEXT, Text TEXT);
                 INSERT INTO content VALUES ('vol', 'Old Firmware');
                 INSERT INTO Bookmark VALUES ('vol', 'vol!ch1', 'Passage'), ('vol', 'vol!ch1', '');",
            )
            .unwrap();
        }
        path
    }

    #[test]
    fn reads_passages_and_notes_in_book_order_and_counts_places_without_one() {
        let dir = tempfile::tempdir().unwrap();
        let export = read_kobo_annotations(&device(dir.path(), true)).unwrap();
        assert_eq!(export.bookmarks, 1);
        assert_eq!(export.books.len(), 2);
        let dune = &export.books[0];
        assert_eq!(dune.title.as_deref(), Some("Dune"));
        assert_eq!(dune.author.as_deref(), Some("Frank Herbert"));
        let texts: Vec<_> = dune.annotations.iter().map(|a| a.text.as_str()).collect();
        // Chapter 1 before chapter 2, whatever order they were made in; the
        // hidden (deleted) row is not read.
        assert_eq!(
            texts,
            ["A beginning is the time", "Fear is the mind-killer."]
        );
        assert_eq!(dune.annotations[1].note.as_deref(), Some("The litany"));
        assert_eq!(
            dune.annotations[1].created.as_deref(),
            Some("2024-03-01T10:00:00.000")
        );
        assert_eq!(dune.annotations[1].position, Some(2.5));
        // A bookmark whose book row is gone is still reported, untitled.
        assert_eq!(export.books[1].title, None);
    }

    /// Each bookmark's chapter and each book's title used to be
    /// looked up one at a time, and without an index on `ContentID` each
    /// lookup scanned the whole content table, so a few megabytes of rows
    /// took minutes. Real devices index the column; the file is not ours.
    #[test]
    fn a_database_without_an_index_is_read_in_linear_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("KoboReader.sqlite");
        let mut conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE content (ContentID TEXT, ContentType INTEGER, Title TEXT, Attribution TEXT, VolumeIndex INTEGER);
             CREATE TABLE Bookmark (VolumeID TEXT, ContentID TEXT, Text TEXT, ChapterProgress REAL);",
        )
        .unwrap();
        let books = 20_000;
        let transaction = conn.transaction().unwrap();
        for book in 0..books {
            transaction
                .execute(
                    "INSERT INTO content VALUES (?1, 6, 'Title ' || ?2, 'Author', -1),
                                                (?1 || '#ch', 9, 'Chapter', NULL, ?2)",
                    rusqlite::params![format!("book-{book}"), book],
                )
                .unwrap();
            transaction
                .execute(
                    "INSERT INTO Bookmark VALUES (?1, ?1 || '#ch', 'Passage', 0.5)",
                    [format!("book-{book}")],
                )
                .unwrap();
        }
        transaction.commit().unwrap();
        drop(conn);
        let export = crate::fuzz_regressions::finishes_within(
            crate::fuzz_regressions::REPLAY_LIMIT,
            move || read_kobo_annotations(&path).unwrap(),
        );
        assert_eq!(export.books.len(), books);
        let book = export
            .books
            .iter()
            .find(|book| book.volume_id == "book-7")
            .unwrap();
        assert_eq!(book.title.as_deref(), Some("Title 7"));
        assert_eq!(book.author.as_deref(), Some("Author"));
        assert_eq!(book.annotations[0].position, Some(7.5));
    }

    #[test]
    fn early_firmware_without_late_columns_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let export = read_kobo_annotations(&device(dir.path(), false)).unwrap();
        assert_eq!(export.bookmarks, 1);
        assert_eq!(export.books[0].title.as_deref(), Some("Old Firmware"));
        assert_eq!(export.books[0].annotations[0].position, None);
    }

    #[test]
    fn a_database_is_read_wherever_it_is_stored() {
        let dir = tempfile::tempdir().unwrap();
        // On Windows the canonical path is the verbatim one, `\\?\C:\…`.
        let root = dir.path().canonicalize().unwrap();
        let odd = if cfg!(windows) {
            "100% of #1 & 阅读"
        } else {
            "100% of #1 & 阅读? a\\b: c"
        };
        for name in ["plain", odd] {
            let folder = root.join(name);
            std::fs::create_dir(&folder).unwrap();
            let export = read_kobo_annotations(&device(&folder, false)).unwrap();
            assert_eq!(export.books.len(), 1, "{}", folder.display());
        }
    }

    #[test]
    fn other_files_are_refused_as_unrecognized() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("notes.sqlite");
        std::fs::write(&text, "==========\nnot a database").unwrap();
        assert_eq!(
            read_kobo_annotations(&text).unwrap_err().code,
            CODE_IMPORT_UNRECOGNIZED
        );
        let other = dir.path().join("other.sqlite");
        Connection::open(&other)
            .unwrap()
            .execute_batch("CREATE TABLE t (x);")
            .unwrap();
        assert_eq!(
            read_kobo_annotations(&other).unwrap_err().code,
            CODE_IMPORT_UNRECOGNIZED
        );
    }

    #[test]
    fn a_view_posing_as_the_bookmark_table_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("view.sqlite");
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE content (ContentID TEXT, Title TEXT);
                 CREATE VIEW Bookmark AS SELECT 'v' AS VolumeID, 'c' AS ContentID, 't' AS Text;",
            )
            .unwrap();
        assert_eq!(
            read_kobo_annotations(&path).unwrap_err().code,
            CODE_IMPORT_UNRECOGNIZED
        );
    }

    #[test]
    fn a_uri_holds_no_syntax_from_the_path() {
        for (path, uri) in [
            ("/tmp/a b?#.sqlite", "file:%2Ftmp%2Fa%20b%3F%23.sqlite"),
            (r"C:\data\k.sqlite", "file:C%3A%5Cdata%5Ck.sqlite"),
            (r"\\?\C:\k.sqlite", "file:%5C%5C%3F%5CC%3A%5Ck.sqlite"),
        ] {
            assert_eq!(url_path(Path::new(path)), uri);
        }
    }
}
