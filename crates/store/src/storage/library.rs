//! Books and collections — the shelf's read model.
//!
//! Rows are derived from the log by `apply.rs`; the one write here that
//! bypasses it is the verbatim restore (backup import, legacy IndexedDB
//! sweep), whose rows get their events from the boot-time genesis pass.
//!
//! Split out of `storage/mod.rs`; `use super::*` keeps the shared types in
//! scope, so this is a move rather than a rewrite.
use super::*;
use crate::error::CommandError;
use rusqlite::OptionalExtension;
use schemars::JsonSchema;
use std::collections::HashMap;

// --- Library projection (books + collections; book-file bytes via blob store) ---

/// Mirrors `LibraryBook` in apps/web (…/library/lib/library-types.ts). The nested
/// `progress` (ReaderProgress | null) is carried verbatim as JSON.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBook {
    pub id: String,
    pub title: String,
    pub author: String,
    pub format: String,
    pub file_name: String,
    #[serde(default)]
    pub mime_type: String,
    pub file_size: i64,
    /// `book.coverExtracted` projection: 'unchecked' | 'ready' | 'none'.
    #[serde(default = "default_cover_status")]
    pub cover_status: String,
    #[serde(default)]
    pub cover_blob_key: Option<String>,
    /// Whether the cover bytes are on this device (a synced-in book knows its
    /// cover exists before the relay hands the bytes over). Read-only.
    #[serde(default)]
    pub cover_local: bool,
    /// Content hash of the stored cover — the shelf's cache-busting token.
    #[serde(default)]
    pub cover_version: Option<String>,
    /// Whether the book's own file is on this device. A book synced in from
    /// another device has a shelf row and a cover before, or without, its
    /// bytes; such a book opens only if the bytes can still be fetched.
    /// Always false for a virtual book, which has no file. Read-only.
    #[serde(default)]
    pub file_local: bool,
    /// How many highlights, notes and questions the book carries. Read-only.
    #[serde(default)]
    pub annotation_count: i64,
    /// Pre-v24 wire shape (backup files, the IndexedDB sweep): an inline
    /// data-URL cover. Accepted on write and lifted into the blob store.
    #[serde(default, skip_serializing)]
    pub cover_url: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub last_opened_at: Option<String>,
    pub progress_percent: f64,
    pub reading_status: String,
    /// When the book was finished; None while it is not, and for one whose
    /// log no longer holds the day. Read-only.
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub progress: Value,
    /// The clock `progress` was observed at (`progress.observedAt` of
    /// `book.sessionRecorded`): the wall part of a hybrid logical clock
    /// reading, None for a position never observed. The projection keeps the
    /// last observed position across devices by this clock, and an open
    /// reader compares it with its own to tell a newer place synced from
    /// another device from its own position coming back. Read-only.
    #[serde(default)]
    pub progress_observed_at: Option<i64>,
    /// That reading's counter (`progress.observedCounter`); None when the
    /// observation carried none. Read-only.
    #[serde(default)]
    pub progress_observed_counter: Option<i64>,
    #[serde(default)]
    pub starred: Option<bool>,
    #[serde(default)]
    pub collection_id: Option<String>,
    /// 叙事性分类（book.narrativityClassified 的物化）；None = 未分类。
    #[serde(default)]
    pub narrativity: Option<String>,
    #[serde(default)]
    pub spoiler_sensitive: Option<bool>,
    /// `book.imported.sourcePath`: where a folder import found the file,
    /// relative to the picked folder. Read-only (events own it).
    #[serde(default)]
    pub source_path: Option<String>,
    /// Whether title/author still wait on the reading engine: 'deferred',
    /// 'settled', or None for a book imported before this was recorded.
    /// Read-only (events own it).
    #[serde(default)]
    pub metadata_status: Option<String>,
    /// The user's own rating, 0.5 to 5 stars (`book.rated`). Read-only.
    #[serde(default)]
    pub rating: Option<f64>,
    /// The book's tags, by display name (`book.tagsChanged`). Read-only.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Resolved `series` / `seriesIndex` (book_metadata.rs). Read-only.
    #[serde(default)]
    pub series: Option<String>,
    #[serde(default)]
    pub series_index: Option<f64>,
    /// The effective author sort name, if any: what the shelf files the book
    /// under when it orders by author (book_metadata.rs `effective_author_sort`).
    /// Read-only.
    #[serde(default)]
    pub author_sort: Option<String>,
    /// The cover the shelf paints: the reader's own, the file's, or a
    /// provider's (covers.rs). `cover_status` / `cover_blob_key` /
    /// `cover_local` / `cover_version` stay the FILE's cover. Read-only.
    #[serde(default)]
    pub shown_cover: Option<ShownCover>,
}

/// The cover a book shows, wherever it comes from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShownCover {
    /// 'user', 'file' or 'plugin:<id>'.
    pub source: String,
    pub key: String,
    /// Whether its bytes are on this device.
    pub local: bool,
    /// Content hash: the shelf's cache-busting token.
    pub version: Option<String>,
}

fn default_cover_status() -> String {
    "unchecked".to_owned()
}

/// Mirrors `Collection` in library-types.ts.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub created_at: String,
    /// When the collection itself was last opened (`collection.opened`).
    pub last_opened_at: Option<String>,
}

pub fn row_to_library_book(row: &rusqlite::Row) -> rusqlite::Result<LibraryBook> {
    let progress_str: Option<String> = row.get("progress_json")?;
    let progress = progress_str
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    Ok(LibraryBook {
        id: row.get("id")?,
        title: row.get("title")?,
        author: row.get("author")?,
        format: row.get("format")?,
        file_name: row.get("file_name")?,
        mime_type: row
            .get::<_, Option<String>>("mime_type")?
            .unwrap_or_default(),
        file_size: row.get("file_size")?,
        cover_status: row.get("cover_status")?,
        cover_blob_key: row.get("cover_blob_key")?,
        cover_local: row.get::<_, Option<i64>>("cover_local")?.unwrap_or(0) != 0,
        cover_version: row.get("cover_version")?,
        file_local: row.get::<_, Option<i64>>("file_local")?.unwrap_or(0) != 0,
        annotation_count: row.get("annotation_count")?,
        cover_url: None,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        last_opened_at: row.get("last_opened_at")?,
        progress_percent: row.get("progress_percent")?,
        reading_status: row.get("reading_status")?,
        finished_at: row.get("finished_at")?,
        progress,
        progress_observed_at: row.get("progress_observed_at")?,
        progress_observed_counter: row.get("progress_observed_counter")?,
        starred: Some(row.get::<_, i64>("starred")? != 0),
        collection_id: row.get("collection_id")?,
        narrativity: row.get("narrativity")?,
        spoiler_sensitive: row.get("spoiler_sensitive")?,
        source_path: row.get("source_path")?,
        metadata_status: row.get("metadata_status")?,
        rating: row.get("rating")?,
        tags: row
            .get::<_, Option<String>>("tags_json")?
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        series: row
            .get::<_, Option<String>>("series_json")?
            .and_then(|json| serde_json::from_str::<Value>(&json).ok())
            .and_then(|value| value.as_str().map(str::to_owned)),
        series_index: row
            .get::<_, Option<String>>("series_index_json")?
            .and_then(|json| serde_json::from_str::<Value>(&json).ok())
            .and_then(|value| value.as_f64()),
        author_sort: super::book_metadata::effective_author_sort(
            &row.get::<_, String>("author")?,
            row.get::<_, Option<String>>("author_sort_json")?.as_deref(),
            row.get::<_, Option<String>>("authors_json")?.as_deref(),
        ),
        shown_cover: match (
            row.get::<_, Option<String>>("shown_cover_key")?,
            row.get::<_, Option<String>>("shown_cover_source")?,
        ) {
            (Some(key), Some(source)) => Some(ShownCover {
                source,
                key,
                local: row.get::<_, Option<i64>>("shown_cover_local")?.unwrap_or(0) != 0,
                version: row.get("shown_cover_version")?,
            }),
            _ => None,
        },
    })
}

/// The shelf's read model, joined with the local presence of the cover and of
/// the book's own file, the cover hash, and the annotation count. Explicit
/// columns: the payload is exactly what the shelf lists, and never carries
/// image bytes.
pub static BOOK_SELECT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    format!(
        "SELECT b.id, b.title, b.author, b.format, b.file_name, b.mime_type,
        b.file_size, b.cover_status, b.cover_blob_key,
        (bo.storage_uri IS NOT NULL) AS cover_local, bo.sha256 AS cover_version,
        (bf.storage_uri IS NOT NULL) AS file_local,
        (SELECT COUNT(*) FROM annotations a WHERE a.book_id = b.id) AS annotation_count,
        b.created_at, b.updated_at, b.last_opened_at, b.progress_percent,
        b.reading_status, b.finished_at, b.progress_json, b.progress_observed_at, b.progress_observed_counter, b.starred, b.collection_id, b.narrativity, b.spoiler_sensitive,
        b.source_path, b.metadata_status, b.rating,
        {tags} AS tags_json, {series} AS series_json, {series_index} AS series_index_json,
        {author_sort} AS author_sort_json, {authors} AS authors_json,
        {shown_key} AS shown_cover_key, {shown_source} AS shown_cover_source,
        (sc.storage_uri IS NOT NULL) AS shown_cover_local, sc.sha256 AS shown_cover_version
   FROM books b
   LEFT JOIN blob_objects bo ON bo.key = b.cover_blob_key AND bo.deleted_at IS NULL
   LEFT JOIN blob_objects bf ON bf.key = 'bookfile:' || b.id AND bf.deleted_at IS NULL
   LEFT JOIN blob_objects sc ON sc.key = {shown_key} AND sc.deleted_at IS NULL",
        tags = super::book_metadata::TAGS_SQL,
        series = super::book_metadata::resolved_field_sql("series"),
        series_index = super::book_metadata::resolved_field_sql("seriesIndex"),
        author_sort = super::book_metadata::resolved_source_and_value_sql("authorSort"),
        authors = super::book_metadata::resolved_source_and_value_sql("authors"),
        shown_key = crate::covers::shown_cover_key_sql(),
        shown_source = crate::covers::shown_cover_source_sql(),
    )
});

/// Every shelf book, in no particular order.
pub fn list_books_inner(conn: &Connection) -> Result<Vec<LibraryBook>, CommandError> {
    let mut statement = conn.prepare(&BOOK_SELECT)?;
    let rows = statement.query_map([], row_to_library_book)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// One shelf book, or None when no book has this id.
pub fn get_book_inner(conn: &Connection, id: &str) -> Result<Option<LibraryBook>, CommandError> {
    Ok(conn
        .query_row(
            &format!("{} WHERE b.id = ?1", *BOOK_SELECT),
            params![id],
            row_to_library_book,
        )
        .optional()?)
}

/// The shelf books with these ids, in no particular order. Ids with no book
/// are simply absent, so a caller compares lengths to find the missing ones.
pub fn get_books_inner(
    conn: &Connection,
    ids: &[String],
) -> Result<Vec<LibraryBook>, CommandError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(ids)?;
    let mut statement = conn.prepare(&format!(
        "{} WHERE b.id IN (SELECT value FROM json_each(?1))",
        *BOOK_SELECT
    ))?;
    let rows = statement.query_map(params![ids_json], row_to_library_book)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// How many books the library holds: all of them, and those of each
/// collection that has any.
#[derive(Debug, Serialize, JsonSchema)]
pub struct LibraryCounts {
    pub books: u32,
    pub collections: HashMap<String, u32>,
}

pub fn library_counts_inner(conn: &Connection) -> Result<LibraryCounts, CommandError> {
    let books = conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))?;
    let collections = conn
        .prepare(
            "SELECT collection_id, COUNT(*) FROM books
              WHERE collection_id IS NOT NULL GROUP BY collection_id",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(LibraryCounts { books, collections })
}

/// What a search of the shelf's stored texts reads, the most recently opened
/// books first: every book, or those of `ids`. `virtual_versions` says what a
/// plugin's book currently holds; the store itself knows no version of it.
pub fn list_text_sources_inner(
    conn: &Connection,
    ids: Option<&[String]>,
    virtual_versions: &HashMap<String, String>,
) -> Result<Vec<crate::book_text::shelf::ShelfSource>, CommandError> {
    let ids = ids.map(serde_json::to_string).transpose()?;
    let mut statement = conn.prepare(
        "SELECT b.id, bf.sha256 FROM books b
           LEFT JOIN blob_objects bf ON bf.key = 'bookfile:' || b.id
            AND bf.deleted_at IS NULL AND bf.storage_uri IS NOT NULL AND bf.sha256 <> ''
          WHERE ?1 IS NULL OR b.id IN (SELECT value FROM json_each(?1))
          ORDER BY COALESCE(b.last_opened_at, b.updated_at) DESC, b.id",
    )?;
    let rows = statement.query_map(params![ids], |row| {
        let book_id: String = row.get(0)?;
        let sha256: Option<String> = row.get(1)?;
        let content_version = sha256
            .map(|sha256| format!("sha256:{sha256}"))
            .or_else(|| virtual_versions.get(&book_id).cloned());
        Ok(crate::book_text::shelf::ShelfSource {
            book_id,
            content_version,
            through: None,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

// Collection deletion has no command of its own: `collection.removed` describes
// it, and applying that event drops the row and clears its books' membership.

// ── Content identity (dedup) ─────────────────────────────────────────────────

/// A book already holding this exact source file, if any — the import gate
/// (import.rs): re-importing content the shelf has (including a copy synced
/// in from another device, whose manifest row carries the sha before any
/// bytes do) is a duplicate, not a new book.
pub fn find_book_by_sha_inner(
    conn: &Connection,
    sha256: &str,
    exclude_id: Option<&str>,
) -> Result<Option<String>, CommandError> {
    conn.query_row(
        "SELECT b.id FROM books b
         JOIN blob_objects bo ON bo.key = 'bookfile:' || b.id
         WHERE bo.sha256 = ?1 AND bo.sha256 IS NOT NULL AND bo.sha256 != ''
           AND b.id != COALESCE(?2, '')
         ORDER BY b.created_at, b.id LIMIT 1",
        params![sha256, exclude_id],
        |row| row.get(0),
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(other.into()),
    })
}
