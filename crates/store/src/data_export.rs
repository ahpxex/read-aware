//! Everything the app holds, in one ZIP another program can read: a JSON file
//! for each kind of record, the books' original files with their covers, the
//! reader's fonts and the files plugins keep.
//!
//! It is not a backup. A full backup restores a library and is readable only
//! by ReadAware; this is for the reader to take elsewhere, so it holds what
//! the app shows, in plain JSON, and nothing imports it back.
//!
//! `TABLES` says for every table of the database whether its rows are exported
//! or why not, and a test fails for a table it does not name: data a later
//! version adds cannot be left out unnoticed.
use crate::book_export::{clean_component, export_file_name};
use crate::error::CommandError;
use crate::storage::{
    apply::iso_from_millis, blob_file, list_books_inner, plugin_assets, projections_stale_conn, Db,
};
use rusqlite::{types::ValueRef, Connection, OpenFlags, OptionalExtension};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{ErrorKind, Seek, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const FORMAT: &str = "read-aware-export";
const FORMAT_VERSION: u32 = 1;

#[derive(Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportedData {
    /// Records in each `data/<name>.json`, by name.
    pub counts: BTreeMap<String, u64>,
    /// Books whose original file is not on this device.
    pub missing_book_files: u64,
}

enum Rows {
    /// As `data/<name>.json`.
    Exported(Part),
    /// The reason is for whoever adds the next table.
    Left(#[allow(dead_code)] &'static str),
}

struct Part {
    name: &'static str,
    about: &'static str,
    order: &'static str,
    /// Columns that mean something only to this device or this build.
    without: &'static [&'static str],
}

const fn part(
    name: &'static str,
    about: &'static str,
    order: &'static str,
    without: &'static [&'static str],
) -> Rows {
    Rows::Exported(Part {
        name,
        about,
        order,
        without,
    })
}

const SYNC: &str = "how far this device and the relay have got with each other";
const QUEUE: &str = "work this device has yet to finish";
const DERIVED: &str = "rebuilt from what is exported";
const STORAGE: &str = "where this device keeps its files; the files themselves are exported";

const TABLES: &[(&str, Rows)] = &[
    (
        "books",
        part(
            "books",
            "The books on the shelf, with progress, rating and status. `file` and `cover` name their files in this archive.",
            "created_at, id",
            &[
                "source_path",
                "progress_observed_at",
                "progress_observed_counter",
                "cover_status",
                "cover_blob_key",
                "metadata_status",
                "metadata_extracted",
            ],
        ),
    ),
    (
        "book_metadata",
        part(
            "bookDetails",
            "Publisher, language, series and the like, one field at a time, and where each came from.",
            "book_id, field, source",
            &[],
        ),
    ),
    ("book_tags", part("bookTags", "The tags of each book.", "book_id, name", &["tag_key"])),
    (
        "book_aliases",
        part(
            "mergedBooks",
            "Books that were merged into another: older records may name `mergedId`.",
            "merged_id",
            &[],
        ),
    ),
    ("collections", part("collections", "The shelf’s collections.", "created_at, id", &[])),
    (
        "annotations",
        part("annotations", "Highlights and notes, each with the passage it is about.", "book_id, created_at, id", &[]),
    ),
    ("bookmarks", part("bookmarks", "Bookmarks.", "book_id, created_at, id", &[])),
    (
        "reading_time_totals",
        part("readingTime", "How long each book was read, in milliseconds.", "book_id", &[]),
    ),
    (
        "reading_time_daily",
        part("readingTimeByDay", "The same by day.", "local_day, book_id", &[]),
    ),
    (
        "reading_time_hourly",
        part("readingTimeByHour", "The same by hour.", "local_hour, book_id", &[]),
    ),
    (
        "ai_conversations",
        part("conversations", "Conversations with ReadAware. A book’s own has the book’s id.", "created_at, id", &[]),
    ),
    (
        "ai_messages",
        part("messages", "What was said in them, in order.", "conversation_id, seq", &[]),
    ),
    (
        "ai_message_marks",
        part("answerMarks", "Passages the reader marked in answers.", "conversation_id, created_at, id", &[]),
    ),
    (
        "user_profile",
        part("profile", "What ReadAware knows of the reader.", "id", &["id", "updated_event_id"]),
    ),
    (
        "memories",
        part("memories", "What ReadAware remembers, about the reader and about each book.", "created_at, id", &["content_key"]),
    ),
    (
        "entities",
        part("entities", "People, places and ideas met in the books.", "created_at, id", &["updated_event_id"]),
    ),
    ("entity_aliases", part("entityNames", "Their other names.", "entity_id, alias", &[])),
    (
        "entity_redirects",
        part("mergedEntities", "Those found to be the same one.", "merged_id", &["updated_event_id"]),
    ),
    (
        "chapter_digests",
        part(
            "chapterSummaries",
            "Chapter summaries ReadAware wrote while the book was read.",
            "book_id, chapter_index",
            &["digest_version", "content_version"],
        ),
    ),
    ("reminders", part("reminders", "Reading reminders.", "created_at, id", &[])),
    ("vocabulary_entries", part("vocabulary", "Words looked up and kept.", "added_at, id", &[])),
    (
        "user_fonts",
        part("fonts", "Fonts the reader added. `file` names the font in this archive.", "created_at, id", &["blob_key"]),
    ),
    (
        "synced_plugin_documents",
        part(
            "syncedPluginRecords",
            "Records plugins keep that follow the reader to every device.",
            "plugin_id, collection, id",
            &["revision"],
        ),
    ),
    (
        "plugin_documents",
        part("pluginRecords", "Records plugins keep on this device.", "plugin_id, collection, id", &["revision"]),
    ),
    ("app_kv", Rows::Left("`SETTINGS` and `PLUGIN_VALUES` sort its keys, and leave credentials out")),
    ("synced_preferences", Rows::Left("the synced copy of settings that are in `app_kv`")),
    ("domain_events", Rows::Left("the log the exported records come from; it also remembers what the reader deleted")),
    ("dormant_events", Rows::Left("the log’s own bookkeeping")),
    ("plugin_folders", Rows::Left("folders of this device its reader handed to a plugin")),
    ("plugin_synced_collections", Rows::Left("declared by the plugins each time they start")),
    ("book_covers", Rows::Left("candidates for the cover; the one the book shows is exported")),
    ("reading_sessions_pending", Rows::Left("the page being read now, until it counts as reading time")),
    ("onboarding_receipts", Rows::Left("guards against saving the first questions twice; the answers are exported")),
    ("blob_objects", Rows::Left(STORAGE)),
    ("blobs", Rows::Left(STORAGE)),
    ("book_roots", Rows::Left(STORAGE)),
    ("book_placements", Rows::Left(STORAGE)),
    ("book_leftovers", Rows::Left(STORAGE)),
    ("book_storage", Rows::Left(STORAGE)),
    ("blob_sync_state", Rows::Left(SYNC)),
    ("blob_remote_release", Rows::Left(SYNC)),
    ("event_sync_state", Rows::Left(SYNC)),
    ("sync_cursors", Rows::Left(SYNC)),
    ("sync_profile", Rows::Left(SYNC)),
    ("local_device", Rows::Left(SYNC)),
    ("book_import_cleanup", Rows::Left(QUEUE)),
    ("book_removal_cleanup", Rows::Left(QUEUE)),
    ("user_font_removal_cleanup", Rows::Left(QUEUE)),
    ("restored_credential_publications", Rows::Left(QUEUE)),
    ("plugin_update_journal", Rows::Left(QUEUE)),
    ("capability_changes", Rows::Left("what plugins have been told of")),
    ("capability_change_state", Rows::Left("what plugins have been told of")),
    ("capability_change_cursors", Rows::Left("what plugins have been told of")),
    ("plugin_document_generations", Rows::Left(DERIVED)),
    ("identity_consolidation_checkpoint", Rows::Left(DERIVED)),
    ("projection_checkpoints", Rows::Left(DERIVED)),
    ("projection_local_layer", Rows::Left(DERIVED)),
    ("annotations_fts", Rows::Left(DERIVED)),
    ("memories_fts", Rows::Left(DERIVED)),
    ("schema_migrations", Rows::Left("the database’s own")),
];

const SETTINGS: (&str, &str) = ("settings", "The app’s settings.");
const PLUGIN_VALUES: (&str, &str) = ("pluginValues", "The settings and values of plugins.");
const PLUGIN_FILES: (&str, &str) = (
    "pluginFiles",
    "Files plugins keep. `file` names each one in this archive.",
);

/// Columns SQLite keeps as 0 and 1.
const FLAGS: &[&str] = &[
    "alarm",
    "enabled",
    "italic",
    "pinned",
    "spoiler_sensitive",
    "starred",
];

/// Values that open something, belong to this device, or track its own work.
const PRIVATE_KEYS: &[&str] = &[
    "read-aware-secret:",
    "read-aware-ai-key",
    "device:",
    "read-aware-sync-",
    "read-aware-migrated-",
    "read-aware-wipe-",
    "read-aware-backup-restore-accepted:",
    "read-aware-plugin-host.",
];

/// What an archive made today is called: "ReadAware data 2027-01-01.zip".
pub fn archive_name() -> String {
    format!("ReadAware data {}.zip", jiff::Zoned::now().date())
}

/// Write everything into `out`. `app_version` names the build in the manifest.
///
/// It reads over a connection of its own, so the app stays usable meanwhile.
/// The files go first and the records after them, in one transaction: each
/// record says whether its file made it in.
pub fn export_data(
    db: &Db,
    data_dir: &Path,
    book_files: bool,
    app_version: &str,
    out: impl Write + Seek,
) -> Result<ExportedData, CommandError> {
    let conn = own_connection(db)?;
    let mut archive = Archive {
        zip: ZipWriter::new(out),
        names: HashSet::new(),
        counts: BTreeMap::new(),
    };
    let mut files = HashMap::new();
    let mut missing = 0;
    if book_files {
        missing = archive.book_files(&conn, data_dir, &mut files)?;
        archive.other_files(&conn, data_dir, &mut files)?;
    }

    let snapshot = conn.unchecked_transaction()?;
    if projections_stale_conn(&snapshot)? {
        return Err(CommandError::new(
            "memory/conflict",
            "The library is still taking in synced changes",
        ));
    }
    for (table, rows) in TABLES {
        if let Rows::Exported(part) = rows {
            archive.table(&snapshot, table, part, &files)?;
        }
    }
    archive.key_values(&snapshot)?;
    archive.plugin_files(&snapshot, &files)?;
    drop(snapshot);

    let exported = ExportedData {
        counts: archive.counts.clone(),
        missing_book_files: missing,
    };
    archive.finish(app_version, book_files, &exported)?;
    Ok(exported)
}

/// [`export_data`] to `path`, which must not exist: the file appears there
/// once it is whole, or not at all.
pub fn export_data_to(
    db: &Db,
    data_dir: &Path,
    book_files: bool,
    app_version: &str,
    path: &Path,
) -> Result<ExportedData, CommandError> {
    let taken = || {
        CommandError::new(
            "export/target-invalid",
            format!("{} already exists", path.display()),
        )
    };
    if path.symlink_metadata().is_ok() {
        return Err(taken());
    }
    let folder = match path.parent() {
        Some(folder) if !folder.as_os_str().is_empty() => folder,
        _ => Path::new("."),
    };
    let cannot = |error: std::io::Error| {
        CommandError::context(&format!("Cannot write to {}", folder.display()), error)
    };
    let mut staged = tempfile::NamedTempFile::new_in(folder).map_err(cannot)?;
    let exported = export_data(db, data_dir, book_files, app_version, staged.as_file_mut())?;
    staged.as_file().sync_all()?;
    staged.persist_noclobber(path).map_err(|failed| {
        if failed.error.kind() == ErrorKind::AlreadyExists {
            taken()
        } else {
            cannot(failed.error)
        }
    })?;
    Ok(exported)
}

fn own_connection(db: &Db) -> Result<Connection, CommandError> {
    let shared = db.0.lock()?;
    let path = shared
        .path()
        .filter(|path| !path.is_empty())
        .ok_or_else(|| CommandError::internal("the library has no file to read"))?;
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?)
}

/// Where a record's file is in the archive, by the record's blob key.
type Files = HashMap<String, String>;

struct Archive<W: Write + Seek> {
    zip: ZipWriter<W>,
    /// Names taken, in lower case: most file systems hold "A" and "a" as one.
    names: HashSet<String>,
    counts: BTreeMap<String, u64>,
}

fn zip_error(error: zip::result::ZipError) -> CommandError {
    match error {
        zip::result::ZipError::Io(error) => error.into(),
        other => CommandError::context("writing the export", other.to_string()),
    }
}

impl<W: Write + Seek> Archive<W> {
    /// Every book's original file and cover; how many books had none here.
    fn book_files(
        &mut self,
        conn: &Connection,
        data_dir: &Path,
        files: &mut Files,
    ) -> Result<u64, CommandError> {
        let mut missing = 0;
        for book in list_books_inner(conn)? {
            // A plugin's book has no file anywhere.
            if book.format != "virtual" {
                let added = match blob_file(conn, data_dir, &book_key(&book.id))? {
                    Some((path, _)) => {
                        let name = export_file_name(
                            &book.title,
                            &book.author,
                            &book.file_name,
                            &book.format,
                        );
                        self.copy(&path, &format!("books/{name}"))?
                    }
                    None => None,
                };
                match added {
                    Some(name) => {
                        files.insert(book_key(&book.id), name);
                    }
                    None => missing += 1,
                }
            }
            let Some(key) = cover_key(conn, &book.id)? else {
                continue;
            };
            if let Some((path, info)) = blob_file(conn, data_dir, &key)? {
                let extension = info.mime_type.as_deref().map_or("jpg", image_extension);
                let wanted = format!("covers/{}.{extension}", safe_name(&book.id));
                if let Some(name) = self.copy(&path, &wanted)? {
                    files.insert(key, name);
                }
            }
        }
        Ok(missing)
    }

    /// The reader's fonts, and the files plugins keep.
    fn other_files(
        &mut self,
        conn: &Connection,
        data_dir: &Path,
        files: &mut Files,
    ) -> Result<(), CommandError> {
        let mut wanted: Vec<(String, String)> = conn
            .prepare("SELECT blob_key, name, format, file_name FROM user_fonts ORDER BY id")?
            .query_map([], |row| {
                let (key, name, format, file_name): (String, String, String, String) =
                    (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
                let name = if file_name.is_empty() {
                    format!("{name}.{format}")
                } else {
                    file_name
                };
                Ok((key, format!("fonts/{}", safe_name(&name))))
            })?
            .collect::<Result<_, _>>()?;
        for asset in assets(conn)? {
            wanted.push((
                asset.blob_key,
                format!(
                    "plugin-files/{}/{}",
                    safe_name(&asset.plugin_id),
                    safe_name(&asset.name)
                ),
            ));
        }
        for (key, name) in wanted {
            if files.contains_key(&key) {
                continue;
            }
            if let Some((path, _)) = blob_file(conn, data_dir, &key)? {
                if let Some(name) = self.copy(&path, &name)? {
                    files.insert(key, name);
                }
            }
        }
        Ok(())
    }

    /// Copy a file in under `wanted`, or the next free name. `None` when it is
    /// no longer there: the app may drop a book while this runs.
    fn copy(&mut self, source: &Path, wanted: &str) -> Result<Option<String>, CommandError> {
        let mut file = match File::open(source) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let name = self.free_name(wanted);
        let large = file.metadata()?.len() >= u64::from(u32::MAX) / 2;
        let options = SimpleFileOptions::default()
            .compression_method(compression(&name))
            .large_file(large);
        self.zip
            .start_file(name.as_str(), options)
            .map_err(zip_error)?;
        std::io::copy(&mut file, &mut self.zip)?;
        Ok(Some(name))
    }

    fn free_name(&mut self, wanted: &str) -> String {
        let (folder, file) = wanted.rsplit_once('/').unwrap_or(("", wanted));
        // After the first dot of the extension, so ".fb2.zip" stays one.
        let dot = file
            .strip_suffix(".zip")
            .and_then(|stem| stem.rfind('.'))
            .or_else(|| file.rfind('.'))
            .filter(|dot| *dot > 0)
            .unwrap_or(file.len());
        let (stem, extension) = file.split_at(dot);
        let mut name = wanted.to_owned();
        let mut number = 2;
        while !self.names.insert(name.to_lowercase()) {
            name = format!("{folder}/{stem} ({number}){extension}");
            number += 1;
        }
        name
    }

    fn table(
        &mut self,
        conn: &Connection,
        table: &str,
        part: &Part,
        files: &Files,
    ) -> Result<(), CommandError> {
        let mut statement = conn.prepare(&format!(
            "SELECT * FROM \"{table}\" ORDER BY {}",
            part.order
        ))?;
        let columns: Vec<String> = statement
            .column_names()
            .into_iter()
            .map(str::to_owned)
            .collect();
        let mut query = statement.query([])?;
        let mut list = self.list(part.name)?;
        while let Some(row) = query.next()? {
            let mut record = Map::new();
            for (index, column) in columns.iter().enumerate() {
                if !part.without.contains(&column.as_str()) {
                    let (field, value) = field(column, row.get_ref(index)?);
                    record.insert(field, value);
                }
            }
            let file = |key: Option<String>| json!(key.and_then(|key| files.get(&key)));
            match table {
                "books" => {
                    let id: String = row.get("id")?;
                    record.insert("file".into(), file(Some(book_key(&id))));
                    record.insert("cover".into(), file(row.get("cover_blob_key")?));
                }
                "user_fonts" => {
                    record.insert("file".into(), file(row.get("blob_key")?));
                }
                // Listed with their files.
                "plugin_documents"
                    if row.get_ref("collection")?.as_str().ok()
                        == Some(plugin_assets::COLLECTION) =>
                {
                    continue
                }
                _ => {}
            }
            list.add(&Value::Object(record))?;
        }
        list.end()
    }

    /// `app_kv`: the app's settings, and what plugins keep by key.
    fn key_values(&mut self, conn: &Connection) -> Result<(), CommandError> {
        let rows: Vec<(String, String, String)> = conn
            .prepare("SELECT key, value_json, updated_at FROM app_kv ORDER BY key")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<_, _>>()?;
        let (mut settings, mut values) = (Vec::new(), Vec::new());
        for (key, value, updated_at) in rows {
            if PRIVATE_KEYS.iter().any(|prefix| key.starts_with(prefix)) {
                continue;
            }
            let value = parsed(&value);
            match key
                .strip_prefix("read-aware-plugin.")
                .and_then(|rest| rest.split_once('.'))
            {
                Some((plugin, name)) => values.push(
                    json!({ "pluginId": plugin, "key": name, "value": value, "updatedAt": updated_at }),
                ),
                None => settings.push(json!({ "key": key, "value": value, "updatedAt": updated_at })),
            }
        }
        for (name, records) in [(SETTINGS.0, settings), (PLUGIN_VALUES.0, values)] {
            let mut list = self.list(name)?;
            for record in &records {
                list.add(record)?;
            }
            list.end()?;
        }
        Ok(())
    }

    fn plugin_files(&mut self, conn: &Connection, files: &Files) -> Result<(), CommandError> {
        let assets = assets(conn)?;
        let mut list = self.list(PLUGIN_FILES.0)?;
        for asset in assets {
            list.add(&json!({
                "pluginId": asset.plugin_id,
                "id": asset.id,
                "name": asset.name,
                "updatedAt": asset.updated_at,
                "file": files.get(&asset.blob_key),
            }))?;
        }
        list.end()
    }

    /// One record a line: a file of thousands can be read, compared and
    /// searched without parsing all of it.
    fn list(&mut self, name: &'static str) -> Result<List<'_, W>, CommandError> {
        self.text(&format!("data/{name}.json"))?;
        self.zip.write_all(b"[")?;
        Ok(List {
            archive: self,
            name,
            count: 0,
        })
    }

    fn text(&mut self, name: &str) -> Result<(), CommandError> {
        // Zip64: no one knows how long a list gets before it ends.
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .large_file(true);
        self.zip.start_file(name, options).map_err(zip_error)
    }

    fn finish(
        mut self,
        app_version: &str,
        book_files: bool,
        exported: &ExportedData,
    ) -> Result<(), CommandError> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as i64);
        self.text("manifest.json")?;
        let manifest = serde_json::to_vec_pretty(&json!({
            "format": FORMAT,
            "version": FORMAT_VERSION,
            "exportedAt": iso_from_millis(now),
            "appVersion": app_version,
            "bookFiles": book_files,
            "missingBookFiles": exported.missing_book_files,
            "counts": exported.counts,
        }))?;
        self.zip.write_all(&manifest)?;
        self.text("README.md")?;
        self.zip.write_all(readme().as_bytes())?;
        self.zip.finish().map_err(zip_error)?.flush()?;
        Ok(())
    }
}

struct List<'a, W: Write + Seek> {
    archive: &'a mut Archive<W>,
    name: &'static str,
    count: u64,
}

impl<W: Write + Seek> List<'_, W> {
    fn add(&mut self, record: &Value) -> Result<(), CommandError> {
        let zip = &mut self.archive.zip;
        zip.write_all(if self.count == 0 { b"\n" } else { b",\n" })?;
        zip.write_all(&serde_json::to_vec(record)?)?;
        self.count += 1;
        Ok(())
    }

    fn end(self) -> Result<(), CommandError> {
        self.archive.zip.write_all(b"\n]\n")?;
        self.archive.counts.insert(self.name.to_owned(), self.count);
        Ok(())
    }
}

fn readme() -> String {
    let mut text = String::from(
        "# Everything in ReadAware\n\n\
         Each file in `data/` is a JSON list with one record a line. Records name each other by id \
         (`bookId`, `conversationId`). Times are UTC, days and hours are the reader’s own. \
         The books’ original files are in `books/`, and `manifest.json` says when this was made and \
         how many records each list holds.\n\n\
         Passwords and keys are never in here. ReadAware cannot import this archive; to keep a copy \
         to restore from, make a backup in its settings.\n\n",
    );
    let parts = TABLES.iter().filter_map(|(_, rows)| match rows {
        Rows::Exported(part) => Some((part.name, part.about)),
        Rows::Left(_) => None,
    });
    for (name, about) in parts.chain([SETTINGS, PLUGIN_VALUES, PLUGIN_FILES]) {
        text.push_str(&format!("- `data/{name}.json`: {about}\n"));
    }
    text
}

fn book_key(book_id: &str) -> String {
    format!("bookfile:{book_id}")
}

fn cover_key(conn: &Connection, book_id: &str) -> Result<Option<String>, CommandError> {
    Ok(conn
        .query_row(
            "SELECT cover_blob_key FROM books WHERE id=?1",
            [book_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

struct Asset {
    plugin_id: String,
    id: String,
    name: String,
    updated_at: String,
    blob_key: String,
}

fn assets(conn: &Connection) -> Result<Vec<Asset>, CommandError> {
    let assets = conn
        .prepare(
            "SELECT plugin_id, id, json_extract(json, '$.name'), updated_at,
                    json_extract(json, '$.sha256')
               FROM plugin_documents WHERE collection=?1 ORDER BY plugin_id, id",
        )?
        .query_map([plugin_assets::COLLECTION], |row| {
            let (plugin_id, hash): (String, String) = (row.get(0)?, row.get(4)?);
            Ok(Asset {
                blob_key: plugin_assets::blob_key(&plugin_id, &hash),
                plugin_id,
                id: row.get(1)?,
                name: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(assets)
}

/// `cfi_range` is `cfiRange`; `attachments_json` is `attachments`, as JSON.
fn field(column: &str, value: ValueRef<'_>) -> (String, Value) {
    let stored_json = column == "json" || column.ends_with("_json");
    let name = match column {
        "json" => "value",
        other => other.strip_suffix("_json").unwrap_or(other),
    };
    let mut words = name.split('_');
    let mut field = words.next().unwrap_or_default().to_owned();
    for word in words {
        let (first, rest) = word.split_at(word.len().min(1));
        field.push_str(&first.to_ascii_uppercase());
        field.push_str(rest);
    }
    let value = match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) if FLAGS.contains(&column) => json!(number != 0),
        ValueRef::Integer(number) => json!(number),
        ValueRef::Real(number) => json!(number),
        ValueRef::Text(text) => {
            let text = String::from_utf8_lossy(text);
            if stored_json {
                parsed(&text)
            } else {
                json!(text)
            }
        }
        // No exported table has one; a later one must not lose it in silence.
        ValueRef::Blob(bytes) => json!({ "bytes": bytes.len() }),
    };
    (field, value)
}

/// Stored JSON as itself; text a plugin stored that is not JSON as the text.
fn parsed(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|_| json!(text))
}

/// A name that stays inside its folder when the archive is unpacked.
fn safe_name(name: &str) -> String {
    match clean_component(name).trim_matches(['.', ' ']) {
        "" => "file".to_owned(),
        name => name.to_owned(),
    }
}

fn image_extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        _ => "jpg",
    }
}

/// Most book formats are compressed already; text is not.
fn compression(name: &str) -> CompressionMethod {
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    let text = [
        "txt", "html", "htm", "xhtml", "md", "markdown", "fb2", "rtf",
    ];
    match extension.map(str::to_ascii_lowercase) {
        Some(extension) if text.contains(&extension.as_str()) => CompressionMethod::Deflated,
        _ => CompressionMethod::Stored,
    }
}

#[cfg(test)]
#[path = "data_export_tests.rs"]
mod tests;
