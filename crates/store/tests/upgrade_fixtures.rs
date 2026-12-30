//! Libraries written by released builds, upgraded straight to the current
//! schema.
//!
//! Each `tests/upgrade/fixtures/<tag>/` holds a library directory that the
//! release `<tag>` wrote with its own code (`tests/upgrade/generate.sh`), and
//! `manifest.json`, what that release read back from it. A user can jump from
//! any of these releases to this build in one launch, so every fixture is
//! opened the way the app and the CLI open a library (`init_db`), and then:
//!
//! - (a) the schema is current and structurally identical to a new library's,
//!   and SQLite's integrity and foreign-key checks pass;
//! - (b) everything the manifest records is still read back, with the same
//!   values, through the store's read APIs (the same queries the desktop IPC
//!   commands run where the store has no function of its own);
//! - (c) the projections the upgrade left equal a rebuild from the event log
//!   through the shared replay rules (`verify_inner`), and what the chat
//!   shows — the presentation the release kept on its messages (rendered
//!   parts, display order, failed-turn stubs) and the thread order — is
//!   still shown after the replay an upgrade can leave for the first boot
//!   (stale projections, no checkpoint of this schema) and after a rebuild;
//! - (d) the upgraded library takes new writes, and opening it again runs no
//!   migration and changes nothing.
//!
//! Between (b) and (c) the desktop app's first boot runs: first the shell's
//! own recovery passes (plugin assets, staged sync events, interrupted removal
//! and import cleanup, the cover sweep), which must leave every live book and
//! file in place, then the store passes its
//! webview drives after `init_db` (profile migration, closing reading sessions
//! the old build left open, moving retired Jumper bookmarks into the library,
//! and the genesis passes that give pre-event rows their events), and the data
//! those passes move is checked again afterwards.
use read_aware_store::covers::recover_image_cover_sweep;
use read_aware_store::storage::book_metadata::{get_book_metadata_inner, list_tags_inner};
use read_aware_store::storage::plugin_assets;
use read_aware_store::storage::{
    adopt_plugin_documents_inner, ai_chat_load_all_inner, ai_chat_marks_inner,
    annotations_list_inner, annotations_search_inner, blob_file_name, bookmarks_list_inner,
    commit_events_in_transaction, finalize_staged_events_inner, get_blob_record_inner,
    get_kv_inner, init_db, list_books_inner, next_local_stamps, plugin_docs_list_inner,
    preferences_load_all_inner, profile_initialize_inner, profile_inspect_inner, read_boot_theme,
    reading_session_flush_inner, reading_sessions_pending_inner, reading_time_genesis_inner,
    reading_time_load_conn, rebuild_projections_inner, recover_book_removal_cleanup,
    recover_import_cleanup, reminders_list_inner, row_to_ai_message, row_to_memory, schema_version,
    set_kv_batch_inner, set_projections_stale_conn, verify_inner, BookmarkAdoption, Db, EventRow,
    StoreLock, Wait, SCHEMA_VERSION,
};
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/upgrade/fixtures")
}

/// Every fixture has a test of its own below, so a failure names the release.
macro_rules! upgrade_fixture_tests {
    ($($name:ident => $tag:literal),+ $(,)?) => {
        $(
            #[test]
            fn $name() {
                upgrade_fixture($tag);
            }
        )+

        const TAGS: &[&str] = &[$($tag),+];
    };
}

upgrade_fixture_tests! {
    upgrades_v0_4_2 => "v0.4.2",
    upgrades_v0_5_4 => "v0.5.4",
    upgrades_v0_6_5 => "v0.6.5",
    upgrades_v0_6_12 => "v0.6.12",
    upgrades_v0_7_0 => "v0.7.0",
    upgrades_v0_7_1 => "v0.7.1",
    upgrades_v0_7_2 => "v0.7.2",
    upgrades_v0_8_0 => "v0.8.0",
}

#[test]
fn every_fixture_directory_is_tested() {
    let on_disk: BTreeSet<String> = std::fs::read_dir(fixtures_root())
        .expect("fixtures directory")
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    let tested: BTreeSet<String> = TAGS.iter().map(|tag| tag.to_string()).collect();
    assert_eq!(
        on_disk, tested,
        "add a line to upgrade_fixture_tests! for each fixture"
    );
}

// ─── Harness ─────────────────────────────────────────────────────────────────

struct Upgraded {
    tag: String,
    manifest: Value,
    dir: PathBuf,
    _temp: tempfile::TempDir,
}

impl Upgraded {
    fn section(&self, name: &str) -> Option<&Map<String, Value>> {
        self.manifest.get(name).and_then(Value::as_object)
    }

    fn absent(&self, name: &str) -> Vec<String> {
        self.manifest["absent"][name]
            .as_array()
            .map(|ids| {
                ids.iter()
                    .map(|id| id.as_str().unwrap().to_string())
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).unwrap();
        }
    }
}

/// Open a library the way the desktop app and `ra` do.
fn open(dir: &Path) -> (StoreLock, Db) {
    let lock = StoreLock::acquire(dir, Wait::Fail).expect("store lock");
    let conn = init_db(dir, &lock, Wait::Fail).expect("init_db upgrades the library");
    (lock, Db::new(conn))
}

fn upgrade_fixture(tag: &str) {
    let source = fixtures_root().join(tag);
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(source.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest["tag"], tag, "manifest belongs to another release");
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("library");
    copy_dir(&source.join("library"), &dir);

    // The fixture really is the release's schema, not an already-upgraded copy.
    {
        let conn = Connection::open(dir.join("read-aware.db")).unwrap();
        assert_eq!(
            schema_version(&conn).unwrap(),
            manifest["schemaVersion"].as_i64().unwrap(),
            "{tag}: fixture schema version"
        );
    }

    // What the release's chat shows, read from its own library.
    let release_chat = {
        let conn = Connection::open(dir.join("read-aware.db")).unwrap();
        chat_presentation(&conn)
    };
    let fixture = Upgraded {
        tag: tag.to_string(),
        manifest,
        dir,
        _temp: temp,
    };
    let (lock, db) = open(&fixture.dir);
    {
        let conn = db.0.lock().unwrap();
        check_schema(&fixture, &conn);
        check_data(&fixture, &conn);
    }
    native_boot(&fixture, &db);
    let before_boot = verify_inner(&db).expect("verify");
    let boot = desktop_first_boot(&fixture, &db);
    if boot.cover_verdicts == 0 {
        assert!(
            before_boot.consistent,
            "{}: the upgraded projections differ from a replay of the log: {:#?}",
            fixture.tag, before_boot.drift
        );
    } else {
        // Only the cover verdicts may differ before the boot pass gives them events.
        let tables: BTreeSet<&str> = before_boot.drift.iter().map(|d| d.table.as_str()).collect();
        assert!(
            tables.iter().all(|table| *table == "books"),
            "{}: drift beyond the books' cover verdicts: {:#?}",
            fixture.tag,
            before_boot.drift
        );
    }
    {
        let mut conn = db.0.lock().unwrap();
        check_after_boot(&fixture, &mut conn, &boot);
    }
    check_projections_replay(&fixture, &db);
    check_chat_presentation_across_replays(&fixture, &db, &release_chat);
    check_new_writes_and_reopen(&fixture, lock, db);
}

// ─── (a) schema and integrity ────────────────────────────────────────────────

fn check_schema(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    assert_eq!(
        schema_version(conn).unwrap(),
        SCHEMA_VERSION,
        "{tag}: schema version"
    );
    let integrity: Vec<String> = conn
        .prepare("PRAGMA integrity_check")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(integrity, ["ok"], "{tag}: integrity_check");
    let violations: Vec<String> = conn
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query_map([], |row| {
            Ok(format!(
                "{} rowid {:?} -> {}",
                row.get::<_, String>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(
        violations.is_empty(),
        "{tag}: foreign_key_check: {violations:#?}"
    );

    // Same tables, columns, indexes and triggers as a library created by this
    // build: an upgrade must not leave a shape no fresh install has.
    let fresh_temp = tempfile::tempdir().unwrap();
    let (_fresh_lock, fresh) = open(fresh_temp.path());
    let fresh = fresh.0.lock().unwrap();
    let upgraded_shape = schema_shape(conn);
    let fresh_shape = schema_shape(&fresh);
    let only_upgraded: Vec<_> = upgraded_shape.difference(&fresh_shape).collect();
    let only_fresh: Vec<_> = fresh_shape.difference(&upgraded_shape).collect();
    assert!(
        only_upgraded.is_empty() && only_fresh.is_empty(),
        "{tag}: upgraded schema differs from a fresh one\nonly upgraded: {only_upgraded:#?}\nonly fresh: {only_fresh:#?}"
    );
}

/// The schema as a set of comparable facts. Column order is ignored (an
/// `ALTER TABLE ADD COLUMN` appends where a rebuilt table may not); SQL text is
/// compared with whitespace collapsed for triggers and views only.
fn schema_shape(conn: &Connection) -> BTreeSet<String> {
    let objects: Vec<(String, String, Option<String>)> = conn
        .prepare(
            "SELECT type, name, sql FROM sqlite_master
              WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut shape = BTreeSet::new();
    for (kind, name, sql) in objects {
        match kind.as_str() {
            "table" => {
                shape.insert(format!("table {name}"));
                let mut stmt = conn
                    .prepare("SELECT name, type, \"notnull\", dflt_value, pk, hidden FROM pragma_table_xinfo(?1)")
                    .unwrap();
                let columns = stmt
                    .query_map(params![name], |row| {
                        Ok(format!(
                            "column {name}.{} {} notnull={} default={:?} pk={} hidden={}",
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, Option<String>>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, i64>(5)?,
                        ))
                    })
                    .unwrap();
                for column in columns {
                    shape.insert(column.unwrap());
                }
                let mut stmt = conn
                    .prepare(
                        "SELECT \"table\", \"from\", \"to\", on_update, on_delete
                           FROM pragma_foreign_key_list(?1)",
                    )
                    .unwrap();
                let keys = stmt
                    .query_map(params![name], |row| {
                        Ok(format!(
                            "foreign key {name}.{} -> {}.{:?} update={} delete={}",
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, String>(4)?,
                        ))
                    })
                    .unwrap();
                for key in keys {
                    shape.insert(key.unwrap());
                }
            }
            "index" => {
                let mut stmt = conn
                    .prepare("SELECT name, \"desc\", coll, key FROM pragma_index_xinfo(?1) ORDER BY seqno")
                    .unwrap();
                let columns: Vec<String> = stmt
                    .query_map(params![name], |row| {
                        Ok(format!(
                            "{:?}{}{}",
                            row.get::<_, Option<String>>(0)?,
                            if row.get::<_, i64>(1)? == 1 {
                                " desc"
                            } else {
                                ""
                            },
                            if row.get::<_, i64>(3)? == 1 {
                                ""
                            } else {
                                " (aux)"
                            },
                        ))
                    })
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                let partial = sql.as_deref().and_then(|sql| {
                    sql.to_ascii_uppercase()
                        .find(" WHERE ")
                        .map(|at| collapse(&sql[at..]))
                });
                shape.insert(format!("index {name} ({}) {partial:?}", columns.join(", ")));
            }
            _ => {
                shape.insert(format!(
                    "{kind} {name}: {}",
                    collapse(sql.as_deref().unwrap_or(""))
                ));
            }
        }
    }
    shape
}

fn collapse(sql: &str) -> String {
    sql.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ─── (b) the release's data, read back ───────────────────────────────────────

fn check_data(fixture: &Upgraded, conn: &Connection) {
    check_books(fixture, conn);
    check_collections(fixture, conn);
    check_annotations(fixture, conn);
    check_bookmarks(fixture, conn);
    check_conversations(fixture, conn);
    check_memories(fixture, conn);
    check_reading_time(fixture, conn);
    check_settings(fixture, conn);
    check_plugin_documents(fixture, conn);
    check_blobs(fixture, conn);
    check_book_metadata(fixture, conn);
    check_reminders(fixture, conn);
    check_questions(fixture, conn);
    check_answers(fixture, conn);
    check_rows(fixture, conn);
    let events: i64 = conn
        .query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        events,
        fixture.manifest["eventCount"].as_i64().unwrap(),
        "{}: the upgrade neither loses nor invents events",
        fixture.tag
    );
}

/// Compare the manifest's fields of one record with what the current read
/// model reports for them.
fn assert_fields(tag: &str, what: &str, expected: &Value, actual: &Value) {
    for (field, want) in expected.as_object().unwrap() {
        let got = actual.get(field).unwrap_or(&Value::Null);
        assert!(
            same_value(want, got),
            "{tag}: {what}.{field}: expected {want}, got {got}"
        );
    }
}

/// JSON equality that treats 1 and 1.0 as the same number.
fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same_value(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| same_value(v, w)))
        }
        _ => a == b,
    }
}

fn check_books(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("books") else {
        return;
    };
    let books: BTreeMap<String, Value> = list_books_inner(conn)
        .unwrap()
        .into_iter()
        .map(|book| (book.id.clone(), serde_json::to_value(&book).unwrap()))
        .collect();
    let ids: BTreeSet<&String> = books.keys().collect();
    let expected_ids: BTreeSet<&String> = expected.keys().collect();
    assert_eq!(
        ids, expected_ids,
        "{tag}: the shelf holds exactly the release's books"
    );
    for (id, want) in expected {
        let book = &books[id];
        let progress = book.get("progress").cloned().unwrap_or(Value::Null);
        let mut actual = book.clone();
        let fields = actual.as_object_mut().unwrap();
        fields.insert(
            "cfi".into(),
            progress.get("cfi").cloned().unwrap_or(Value::Null),
        );
        fields.insert(
            "href".into(),
            progress.get("href").cloned().unwrap_or(Value::Null),
        );
        fields.insert("starred".into(), Value::Bool(book["starred"] == true));
        let has_cover = book["coverStatus"] == "ready" && book["coverLocal"] == true;
        fields.insert("hasCover".into(), Value::Bool(has_cover));
        let tags = book["tags"].clone();
        fields.insert("tags".into(), tags);
        assert_fields(tag, &format!("book {id}"), want, &actual);
    }
    for id in fixture.absent("books") {
        assert!(
            !books.contains_key(&id),
            "{tag}: removed book {id} came back"
        );
    }
}

fn check_collections(fixture: &Upgraded, conn: &Connection) {
    let Some(expected) = fixture.section("collections") else {
        return;
    };
    // `library_list_collections`' query.
    let collections: Map<String, Value> = conn
        .prepare("SELECT id, name FROM collections")
        .unwrap()
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, Value::String(row.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(&collections, expected, "{}: collections", fixture.tag);
}

fn check_annotations(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("annotations") else {
        return;
    };
    let annotations: BTreeMap<String, Value> = annotations_list_inner(conn, None)
        .unwrap()
        .into_iter()
        .map(|a| (a.id.clone(), serde_json::to_value(&a).unwrap()))
        .collect();
    let ids: BTreeSet<&String> = annotations.keys().collect();
    let expected_ids: BTreeSet<&String> = expected.keys().collect();
    assert_eq!(ids, expected_ids, "{tag}: annotations");
    for (id, want) in expected {
        let mut actual = annotations[id].clone();
        // Absent optional fields serialize as missing; the manifest says null.
        for field in ["color", "style", "content", "cfiRange", "chapterHref"] {
            actual
                .as_object_mut()
                .unwrap()
                .entry(field)
                .or_insert(Value::Null);
        }
        assert_fields(tag, &format!("annotation {id}"), want, &actual);
        // The full-text index still finds it after the upgrade's rebuilds.
        let text = want["text"].as_str().unwrap();
        let body = want["content"].as_str().unwrap_or("");
        let query = if text.is_empty() { body } else { text };
        if !query.is_empty() {
            let book_id = want["bookId"].as_str().unwrap();
            let hits = annotations_search_inner(conn, query, Some(book_id), None).unwrap();
            assert!(
                hits.iter().any(|hit| &hit.id == id),
                "{tag}: annotation search for {query:?} misses {id}"
            );
        }
    }
    for id in fixture.absent("annotations") {
        assert!(
            !annotations.contains_key(&id),
            "{tag}: removed annotation {id} came back"
        );
    }
}

fn check_bookmarks(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("bookmarks") else {
        return;
    };
    let bookmarks: BTreeMap<String, Value> = bookmarks_list_inner(conn, None)
        .unwrap()
        .into_iter()
        .map(|b| (b.id.clone(), serde_json::to_value(&b).unwrap()))
        .collect();
    let ids: BTreeSet<&String> = bookmarks.keys().collect();
    let expected_ids: BTreeSet<&String> = expected.keys().collect();
    assert_eq!(ids, expected_ids, "{tag}: bookmarks");
    for (id, want) in expected {
        assert_fields(tag, &format!("bookmark {id}"), want, &bookmarks[id]);
    }
}

fn check_conversations(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("conversations") else {
        return;
    };
    // `ai_chat_load_all`'s query.
    let rows = conn
        .prepare("SELECT * FROM ai_messages ORDER BY conversation_id, seq, created_at, id")
        .unwrap()
        .query_map([], row_to_ai_message)
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    let mut conversations: Map<String, Value> = Map::new();
    let mut stubs = Vec::new();
    for message in rows {
        if message.error.is_some() {
            stubs.push(json!({
                "id": message.id, "conversationId": message.conversation_id, "error": message.error,
            }));
            continue;
        }
        let attachments = message
            .attachments_json
            .as_deref()
            .map(|json| serde_json::from_str::<Value>(json).unwrap());
        conversations
            .entry(message.conversation_id.clone())
            .or_insert_with(|| Value::Array(Vec::new()))
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": message.id, "role": message.role, "content": message.content,
                "attachments": attachments,
            }));
    }
    for (conversation, want) in expected {
        let got = conversations.get(conversation).unwrap_or(&Value::Null);
        assert!(
            same_value(want, got),
            "{tag}: conversation {conversation}\nexpected {want:#}\ngot {got:#}"
        );
    }
    assert_eq!(
        conversations.len(),
        expected.len(),
        "{tag}: no conversation appears or vanishes"
    );
    // Error stubs are this device's presentation state: kept as they were.
    if let Some(want) = fixture.manifest.get("chatErrorStubs") {
        assert!(
            same_value(want, &Value::Array(stubs.clone())),
            "{tag}: error stubs {stubs:?}"
        );
    }
    for id in fixture.absent("messages") {
        assert!(
            !conversations
                .values()
                .flat_map(|list| list.as_array().unwrap())
                .any(|m| m["id"] == id.as_str()),
            "{tag}: removed message {id} came back"
        );
    }
    if let Some(titles) = fixture.section("conversationTitles") {
        for (conversation, title) in titles {
            let got: Option<String> = conn
                .query_row(
                    "SELECT title FROM ai_conversations WHERE id = ?1",
                    params![conversation],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(
                got.as_deref(),
                title.as_str(),
                "{tag}: title of {conversation}"
            );
        }
    }
}

fn check_memories(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("memories") else {
        return;
    };
    // `memories_list_all`'s query.
    let memories: BTreeMap<String, Value> = conn
        .prepare("SELECT * FROM memories")
        .unwrap()
        .query_map([], row_to_memory)
        .unwrap()
        .map(|m| {
            let m = m.unwrap();
            (m.id.clone(), serde_json::to_value(&m).unwrap())
        })
        .collect();
    let ids: BTreeSet<&String> = memories.keys().collect();
    let expected_ids: BTreeSet<&String> = expected.keys().collect();
    assert_eq!(ids, expected_ids, "{tag}: memories");
    for (id, want) in expected {
        assert_fields(tag, &format!("memory {id}"), want, &memories[id]);
    }
}

fn check_reading_time(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let Some(expected) = fixture.section("readingTime") else {
        return;
    };
    let wire = reading_time_load_conn(conn, None).unwrap();
    let mut actual = Map::new();
    for total in &wire.totals {
        let daily: Map<String, Value> = wire
            .daily
            .iter()
            .filter(|d| d.book_id == total.book_id)
            .map(|d| (d.local_day.clone(), json!(d.ms)))
            .collect();
        let hourly: Map<String, Value> = wire
            .hourly
            .iter()
            .filter(|h| h.book_id == total.book_id)
            .map(|h| (h.local_hour.to_string(), json!(h.ms)))
            .collect();
        actual.insert(
            total.book_id.clone(),
            json!({"totalMs": total.total_ms, "daily": daily, "hourly": hourly}),
        );
    }
    assert!(
        same_value(
            &Value::Object(expected.clone()),
            &Value::Object(actual.clone())
        ),
        "{tag}: reading time\nexpected {expected:#?}\ngot {actual:#?}"
    );
}

fn check_settings(fixture: &Upgraded, conn: &Connection) {
    let Some(expected) = fixture.section("kv") else {
        return;
    };
    for (key, value) in expected {
        assert_eq!(
            get_kv_inner(conn, key).unwrap().as_deref(),
            value.as_str(),
            "{}: setting {key}",
            fixture.tag
        );
    }
}

fn check_plugin_documents(fixture: &Upgraded, conn: &Connection) {
    let Some(expected) = fixture
        .manifest
        .get("pluginDocuments")
        .and_then(Value::as_array)
    else {
        return;
    };
    for want in expected {
        let plugin = want["pluginId"].as_str().unwrap();
        let collection = want["collection"].as_str().unwrap();
        let docs =
            plugin_docs_list_inner(conn, plugin, collection, None, None, Some(true)).unwrap();
        let doc = docs
            .iter()
            .find(|doc| doc.id == want["id"].as_str().unwrap())
            .unwrap_or_else(|| panic!("{}: plugin document {want} is gone", fixture.tag));
        assert_fields(
            &fixture.tag,
            &format!("plugin document {}", doc.id),
            &json!({"json": want["json"], "bookId": want["bookId"], "anchor": want["anchor"]}),
            &json!({"json": doc.json, "bookId": doc.book_id, "anchor": doc.anchor}),
        );
    }
}

fn check_blobs(fixture: &Upgraded, conn: &Connection) {
    let Some(expected) = fixture.section("blobs") else {
        return;
    };
    for (key, want) in expected {
        let (path, info) = get_blob_record_inner(conn, &fixture.dir, key)
            .unwrap()
            .unwrap_or_else(|| panic!("{}: blob {key} is gone", fixture.tag));
        let bytes = std::fs::read(path).unwrap();
        let sha: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            sha,
            want["sha256"].as_str().unwrap(),
            "{}: blob {key} bytes",
            fixture.tag
        );
        assert_eq!(
            info.byte_size,
            want["size"].as_u64().unwrap(),
            "{}: blob {key} size",
            fixture.tag
        );
    }
    // Every live registry row names a file the library holds, where the blob
    // store puts it: sync pushes these bytes and a full backup captures them,
    // so a row without them (once, a virtual book's empty source key) stops
    // both.
    let mut rows = conn
        .prepare("SELECT key, storage_uri FROM blob_objects WHERE deleted_at IS NULL")
        .unwrap();
    let rows = rows
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .unwrap();
    for row in rows {
        let (key, uri) = row.unwrap();
        let want = format!("blobs/{}", blob_file_name(&key));
        assert_eq!(
            uri.as_deref(),
            Some(want.as_str()),
            "{}: storage path of blob {key:?}",
            fixture.tag
        );
        assert!(
            fixture.dir.join(&want).is_file(),
            "{}: file of blob {key:?}",
            fixture.tag
        );
    }
}

fn check_book_metadata(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    if let Some(expected) = fixture.section("bookMetadata") {
        for (id, want) in expected {
            let record = get_book_metadata_inner(conn, id)
                .unwrap()
                .unwrap_or_else(|| panic!("{tag}: metadata of {id} is gone"));
            let fields: Map<String, Value> = record
                .fields
                .iter()
                .map(|f| {
                    (
                        f.field.clone(),
                        json!({"value": f.value, "source": f.source}),
                    )
                })
                .collect();
            let actual = json!({
                "fields": fields, "tags": record.tags, "rating": record.rating,
                "extractedVersion": record.extracted_version,
            });
            assert_fields(tag, &format!("metadata of {id}"), want, &actual);
        }
    }
    if let Some(expected) = fixture.section("tags") {
        let tags: Map<String, Value> = list_tags_inner(conn)
            .unwrap()
            .into_iter()
            .map(|t| (t.name, json!(t.book_count)))
            .collect();
        assert_eq!(&tags, expected, "{tag}: tags");
    }
    if let Some(expected) = fixture.section("spoilerSensitive") {
        let books: BTreeMap<String, Value> = list_books_inner(conn)
            .unwrap()
            .into_iter()
            .map(|b| (b.id.clone(), serde_json::to_value(&b).unwrap()))
            .collect();
        for (id, want) in expected {
            let got = books[id]
                .get("spoilerSensitive")
                .cloned()
                .unwrap_or(Value::Null);
            assert!(
                same_value(want, &got),
                "{tag}: spoiler protection of {id}: expected {want}, got {got}"
            );
        }
    }
}

fn check_reminders(fixture: &Upgraded, conn: &Connection) {
    let Some(expected) = fixture.section("reminders") else {
        return;
    };
    let reminders: Map<String, Value> =
        reminders_list_inner(conn, jiff::Timestamp::now(), &jiff::tz::TimeZone::UTC)
            .unwrap()
            .into_iter()
            .map(|r| (r.id.clone(), serde_json::to_value(&r).unwrap()))
            .collect();
    let ids: BTreeSet<&String> = reminders.keys().collect();
    let expected_ids: BTreeSet<&String> = expected.keys().collect();
    assert_eq!(ids, expected_ids, "{}: reminders", fixture.tag);
    for (id, want) in expected {
        let mut actual = reminders[id].clone();
        for field in ["note", "bookId"] {
            actual
                .as_object_mut()
                .unwrap()
                .entry(field)
                .or_insert(Value::Null);
        }
        assert_fields(&fixture.tag, &format!("reminder {id}"), want, &actual);
    }
}

/// The chapter a question was asked in, and the reader's marks on answers.
fn check_questions(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    if let Some(expected) = fixture.section("questionChapters") {
        let chapters: Map<String, Value> = ai_chat_load_all_inner(conn)
            .unwrap()
            .into_iter()
            .filter_map(|m| Some((m.id, Value::String(m.chapter_href?))))
            .collect();
        assert_eq!(&chapters, expected, "{tag}: the questions' chapters");
    }
    if let Some(expected) = fixture.section("answerMarks") {
        let conversations: BTreeSet<&str> = expected
            .values()
            .map(|mark| mark["conversationId"].as_str().unwrap())
            .collect();
        let marks: Map<String, Value> = conversations
            .into_iter()
            .flat_map(|conversation| ai_chat_marks_inner(conn, conversation).unwrap())
            .map(|mark| (mark.id.clone(), serde_json::to_value(&mark).unwrap()))
            .collect();
        assert_eq!(&marks, expected, "{tag}: the marks on answers");
    }
}

/// The question each answer names, and the day each finished book was finished.
fn check_answers(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    if let Some(expected) = fixture.section("answeredQuestions") {
        let answered: Map<String, Value> = ai_chat_load_all_inner(conn)
            .unwrap()
            .into_iter()
            .filter_map(|m| Some((m.id, Value::String(m.question_id?))))
            .collect();
        assert_eq!(&answered, expected, "{tag}: the questions answers name");
    }
    if let Some(expected) = fixture.section("finishedDays") {
        let finished: Map<String, Value> = list_books_inner(conn)
            .unwrap()
            .into_iter()
            .filter_map(|book| Some((book.id, Value::String(book.finished_at?))))
            .collect();
        assert_eq!(&finished, expected, "{tag}: the days books were finished");
    }
}

/// Smaller read models: the queries their IPC commands run.
fn check_rows(fixture: &Upgraded, conn: &Connection) {
    let tag = &fixture.tag;
    let rows = |sql: &str,
                row: fn(&rusqlite::Row) -> rusqlite::Result<(String, Value)>|
     -> Map<String, Value> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], row)
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    if let Some(expected) = fixture.section("collectionsOpened") {
        let got = rows(
            "SELECT id, last_opened_at FROM collections WHERE last_opened_at IS NOT NULL",
            |r| Ok((r.get(0)?, Value::String(r.get(1)?))),
        );
        assert_eq!(&got, expected, "{tag}: collections' last opened");
    }
    if let Some(expected) = fixture.section("preferences") {
        let got: Map<String, Value> = preferences_load_all_inner(conn)
            .unwrap()
            .into_iter()
            .map(|p| (p.key, Value::String(p.value_json)))
            .collect();
        assert_eq!(&got, expected, "{tag}: synced preferences");
    }
    if let Some(expected) = fixture.section("chapterDigests") {
        let got = rows(
            "SELECT book_id || '#' || chapter_index, json_object('chapterHref', chapter_href, 'summary', summary,
                    'digestVersion', digest_version, 'flavor', flavor) FROM chapter_digests",
            |r| Ok((r.get(0)?, serde_json::from_str(&r.get::<_, String>(1)?).unwrap())),
        );
        assert!(
            same_value(
                &Value::Object(expected.clone()),
                &Value::Object(got.clone())
            ),
            "{tag}: chapter digests {got:#?}"
        );
    }
    if let Some(expected) = fixture.section("bookAliases") {
        let got = rows("SELECT merged_id, keep_id FROM book_aliases", |r| {
            Ok((r.get(0)?, Value::String(r.get(1)?)))
        });
        assert_eq!(&got, expected, "{tag}: merged books' aliases");
    }
    if let Some(expected) = fixture.section("entities") {
        let got = rows(
            "SELECT id, json_object('kind', kind, 'canonicalName', canonical_name) FROM entities",
            |r| {
                Ok((
                    r.get(0)?,
                    serde_json::from_str(&r.get::<_, String>(1)?).unwrap(),
                ))
            },
        );
        assert_eq!(&got, expected, "{tag}: entities");
    }
    if let Some(expected) = fixture.section("userFonts") {
        // `user_fonts_list`'s registry rows.
        let got = rows(
            "SELECT id, json_object('name', name, 'format', format, 'fileName', file_name, 'byteSize', byte_size,
                    'sha256', sha256, 'blobKey', blob_key, 'weight', weight, 'italic', json(CASE WHEN italic THEN 'true' ELSE 'false' END))
               FROM user_fonts",
            |r| Ok((r.get(0)?, serde_json::from_str(&r.get::<_, String>(1)?).unwrap())),
        );
        assert_eq!(&got, expected, "{tag}: user fonts");
    }
    // Sessions the release left open are still there for the boot to close.
    if let Some(expected) = fixture
        .manifest
        .get("pendingReadingSessions")
        .and_then(Value::as_array)
    {
        let got: Vec<Value> = reading_sessions_pending_inner(conn)
            .unwrap()
            .into_iter()
            .map(|b| {
                json!({"bookId": b.book_id, "localDay": b.local_day, "localHour": b.local_hour,
                "ms": b.ms, "progress": b.progress})
            })
            .collect();
        assert!(
            same_value(&Value::Array(expected.clone()), &Value::Array(got.clone())),
            "{tag}: open reading sessions {got:#?}"
        );
    }
}

// ─── The desktop's first boot ────────────────────────────────────────────────

/// What the boot passes did.
struct Boot {
    /// The summary a legacy profile key held, now a `profile.updated` event.
    profile_migrated: bool,
    /// Reading sessions the old build left open, now `book.sessionRecorded`.
    sessions_flushed: Vec<Value>,
    /// Retired Jumper bookmarks moved into the library.
    jumper_adopted: usize,
    /// `book.coverExtracted` events the genesis pass gave pre-event verdicts.
    cover_verdicts: usize,
}

fn mint(
    tx: &rusqlite::Transaction<'_>,
    drafts: Vec<(&str, &str, Value, Option<String>)>,
) -> Vec<EventRow> {
    let stamps = next_local_stamps(tx, drafts.len()).unwrap();
    drafts
        .into_iter()
        .zip(stamps)
        .enumerate()
        .map(|(i, ((event_type, origin, payload, created_at), hlc))| {
            let aggregate = match event_type.split('.').next().unwrap() {
                "book" => Some(("book", "bookId")),
                "bookmark" => Some(("bookmark", "bookmarkId")),
                _ => None,
            };
            let mut row = json!({
                "id": format!("upgrade-boot-{}-{}-{i}", event_type, hlc.wall_ms),
                "type": event_type,
                "hlc": hlc,
                "origin": origin,
                "payload": payload,
            });
            if let Some((kind, key)) = aggregate {
                row["aggregateType"] = json!(kind);
                row["aggregateId"] = row["payload"][key].clone();
            }
            if let Some(created_at) = created_at {
                row["createdAt"] = json!(created_at);
            }
            serde_json::from_value(row).unwrap()
        })
        .collect()
}

/// The store passes the desktop webview runs once the library is open
/// (`hydrateLocalStore`, `adoptRetiredJumperBookmarks`), with the events
/// their TypeScript callers mint.
/// What the desktop shell runs over the library after `init_db` and before
/// the webview loads (`lib.rs` setup and its background recovery), except the
/// passes that live in the desktop crate. None of it may take a live file or
/// row from the upgraded library.
fn native_boot(fixture: &Upgraded, db: &Db) {
    let tag = &fixture.tag;
    {
        let mut conn = db.0.lock().unwrap();
        plugin_assets::recover_all(&conn, &fixture.dir);
        // The first frame takes the theme the release's settings chose.
        let theme = fixture.manifest["kv"]["read-aware-app-settings"]
            .as_str()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|settings| settings["theme"].as_str().map(str::to_owned));
        let expected = theme
            .as_deref()
            .filter(|theme| *theme == "light" || *theme == "dark");
        assert_eq!(read_boot_theme(&conn), expected, "{tag}: boot theme");
        assert!(
            finalize_staged_events_inner(&mut conn, &fixture.dir)
                .unwrap()
                .is_none(),
            "{tag}: a release left staged sync events"
        );
    }
    recover_book_removal_cleanup(db, &fixture.dir).unwrap();
    recover_import_cleanup(db, &fixture.dir).unwrap();
    recover_image_cover_sweep(db, &fixture.dir).unwrap();
    let conn = db.0.lock().unwrap();
    check_books(fixture, &conn);
    check_blobs(fixture, &conn);
}

fn desktop_first_boot(fixture: &Upgraded, db: &Db) -> Boot {
    let tag = &fixture.tag;
    let mut conn = db.0.lock().unwrap();

    // `flushPendingReadingSessions` (interim-projections.ts): each open bucket
    // becomes its `sessionDraft`.
    let buckets = reading_sessions_pending_inner(&conn).unwrap();
    let worth: Vec<_> = buckets
        .iter()
        .filter(|b| b.ms > 0 || !b.progress.is_null())
        .collect();
    let sessions_flushed: Vec<Value> = worth
        .iter()
        .map(|b| {
            let mut payload = json!({
                "bookId": b.book_id, "ms": b.ms, "startedAt": b.started_at, "endedAt": b.last_at,
                "localDay": b.local_day, "localHour": b.local_hour,
            });
            if !b.progress.is_null() {
                let mut progress = b.progress.clone();
                progress["observedAt"] = json!(b.position_at.unwrap_or(b.last_at));
                if let (Some(_), Some(counter)) = (b.position_at, b.position_counter) {
                    progress["observedCounter"] = json!(counter);
                }
                payload["progress"] = progress;
            }
            payload
        })
        .collect();
    if !sessions_flushed.is_empty() {
        let events = {
            let tx = conn.transaction().unwrap();
            let drafts = sessions_flushed
                .iter()
                .map(|p| ("book.sessionRecorded", "user", p.clone(), None))
                .collect();
            mint(&tx, drafts)
        };
        let report = reading_session_flush_inner(&mut conn, &events)
            .unwrap_or_else(|e| panic!("{tag}: flushing the open reading sessions: {e:?}"));
        assert_eq!(
            report.appended,
            events.len(),
            "{tag}: every open session is recorded"
        );
    }

    // `initializeUserProfile`: a system `profile.updated` with an empty
    // payload, which the store fills from the legacy summary.
    let envelope = {
        let tx = conn.transaction().unwrap();
        mint(&tx, vec![("profile.updated", "system", json!({}), None)]).remove(0)
    };
    let receipt = profile_initialize_inner(&mut conn, &envelope)
        .unwrap_or_else(|e| panic!("{tag}: profile initialization: {e:?}"));
    let profile_migrated = serde_json::to_value(&receipt).unwrap()["migrated"] == true;

    // `adoptRetiredJumperBookmarks` (bookmark-adoption.ts).
    let documents =
        plugin_docs_list_inner(&conn, "jumper", "bookmarks", None, None, Some(true)).unwrap();
    let adoptions: Vec<(String, Value, String)> = documents
        .iter()
        .filter_map(|doc| {
            let data: Value = serde_json::from_str(&doc.json).ok()?;
            if data["version"] != 1 {
                return None;
            }
            let mut target = data["target"].as_object()?.clone();
            let book_id = target.remove("bookId")?;
            let mut bookmark = json!({
                "bookId": book_id, "name": data["name"].as_str()?.trim(), "kind": data["kind"], "target": target,
            });
            if let Some(href) = target_href(&bookmark) {
                bookmark["chapterHref"] = json!(href);
            }
            bookmark["bookmarkId"] = json!(format!("jumper-{}", doc.id));
            Some((doc.id.clone(), bookmark, doc.updated_at.clone()))
        })
        .collect();
    let jumper_adopted = if adoptions.is_empty() {
        0
    } else {
        let events = {
            let tx = conn.transaction().unwrap();
            let drafts = adoptions
                .iter()
                .map(|(_, payload, updated_at)| {
                    (
                        "bookmark.created",
                        "system",
                        payload.clone(),
                        Some(updated_at.clone()),
                    )
                })
                .collect();
            mint(&tx, drafts)
        };
        let adoptions: Vec<BookmarkAdoption> = adoptions
            .iter()
            .zip(events)
            .map(|((document_id, ..), event)| BookmarkAdoption {
                document_id: document_id.clone(),
                event,
            })
            .collect();
        adopt_plugin_documents_inner(&mut conn, "jumper", "bookmarks", &adoptions)
            .unwrap_or_else(|e| panic!("{tag}: adopting Jumper bookmarks: {e:?}"))
    };

    // `reconcileGenesisEvents` (event-genesis.ts). For libraries written
    // through events, the one row kind without its event is a cover verdict
    // from before `book.coverExtracted` had a producer (inline covers the v24
    // pass lifted into blobs, or a cover cache flag): until this pass a replay
    // leaves those books `unchecked`. Same rule: one `book.coverExtracted` per
    // book whose `ready`/`none` verdict no event records. Then the reading
    // time genesis.
    let cover_verdicts = {
        let tx = conn.transaction().unwrap();
        let rows: Vec<(String, String, Option<String>, String)> = tx
            .prepare(
                "SELECT id, cover_status, cover_blob_key, updated_at FROM books
                  WHERE (cover_status = 'ready' AND cover_blob_key IS NOT NULL OR cover_status = 'none')
                    AND id NOT IN (SELECT aggregate_id FROM domain_events
                                    WHERE type = 'book.coverExtracted' AND aggregate_id IS NOT NULL)
                  ORDER BY created_at, id",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let drafts = rows
            .iter()
            .map(|(book_id, status, key, updated_at)| {
                let payload = match status.as_str() {
                    "ready" => json!({"bookId": book_id, "status": "ready", "coverBlobKey": key}),
                    _ => json!({"bookId": book_id, "status": "none"}),
                };
                (
                    "book.coverExtracted",
                    "system",
                    payload,
                    Some(updated_at.clone()),
                )
            })
            .collect();
        let events = mint(&tx, drafts);
        commit_events_in_transaction(&tx, &events).unwrap();
        tx.commit().unwrap();
        events.len()
    };
    reading_time_genesis_inner(&mut conn)
        .unwrap_or_else(|e| panic!("{tag}: reading time genesis: {e:?}"));

    Boot {
        profile_migrated,
        sessions_flushed,
        jumper_adopted,
        cover_verdicts,
    }
}

fn target_href(bookmark: &Value) -> Option<String> {
    bookmark["target"]["href"].as_str().map(str::to_string)
}

/// What the boot passes moved, read back where it now lives.
fn check_after_boot(fixture: &Upgraded, conn: &mut Connection, boot: &Boot) {
    let tag = &fixture.tag;
    // The profile: the summary the release had, now from the event log.
    let legacy = fixture
        .section("kv")
        .and_then(|kv| kv.get("read-aware-agent-profile"))
        .and_then(Value::as_str);
    let expected = fixture
        .manifest
        .get("profileSummary")
        .and_then(Value::as_str)
        .or(legacy);
    assert_eq!(
        boot.profile_migrated,
        legacy.is_some(),
        "{tag}: legacy profile migration"
    );
    let profile =
        profile_inspect_inner(conn).unwrap_or_else(|e| panic!("{tag}: profile_inspect: {e:?}"));
    assert_eq!(
        profile.summary.as_deref(),
        expected,
        "{tag}: profile summary"
    );
    assert_eq!(
        get_kv_inner(conn, "read-aware-agent-profile").unwrap(),
        None,
        "{tag}: legacy profile key"
    );

    // Open reading sessions: recorded, and their time counted.
    let pending = fixture
        .manifest
        .get("pendingReadingSessions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    assert_eq!(
        boot.sessions_flushed.len(),
        pending.len(),
        "{tag}: open sessions closed at boot"
    );
    assert!(
        reading_sessions_pending_inner(conn).unwrap().is_empty(),
        "{tag}: no session left open"
    );
    if let Some(expected) = fixture.section("readingTime") {
        let wire = reading_time_load_conn(conn, None).unwrap();
        for bucket in &pending {
            let book = bucket["bookId"].as_str().unwrap();
            let before = expected
                .get(book)
                .map_or(0, |t| t["totalMs"].as_i64().unwrap());
            let total = wire
                .totals
                .iter()
                .find(|t| t.book_id == book)
                .map_or(0, |t| t.total_ms);
            assert_eq!(
                total,
                before + bucket["ms"].as_i64().unwrap(),
                "{tag}: reading time of {book} after boot"
            );
        }
    }

    // Jumper's bookmarks: in the library, except those whose book is gone.
    let jumper: Vec<&Value> = fixture
        .manifest
        .get("pluginDocuments")
        .and_then(Value::as_array)
        .map(|docs| docs.iter().filter(|d| d["pluginId"] == "jumper").collect())
        .unwrap_or_default();
    let books: BTreeSet<String> = list_books_inner(conn)
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    let bookmarks: BTreeMap<String, Value> = bookmarks_list_inner(conn, None)
        .unwrap()
        .into_iter()
        .map(|b| (b.id.clone(), serde_json::to_value(&b).unwrap()))
        .collect();
    let left = plugin_docs_list_inner(conn, "jumper", "bookmarks", None, None, Some(true)).unwrap();
    let mut adopted = 0;
    for doc in jumper {
        let data: Value = serde_json::from_str(doc["json"].as_str().unwrap()).unwrap();
        let id = doc["id"].as_str().unwrap();
        let book = data["target"]["bookId"].as_str().unwrap();
        if books.contains(book) {
            adopted += 1;
            let bookmark = bookmarks
                .get(&format!("jumper-{id}"))
                .unwrap_or_else(|| panic!("{tag}: Jumper bookmark {id} was not adopted"));
            assert_eq!(
                bookmark["name"], data["name"],
                "{tag}: adopted bookmark {id}"
            );
            assert_eq!(bookmark["bookId"], book, "{tag}: adopted bookmark {id}");
            assert!(
                left.iter().all(|d| d.id != id),
                "{tag}: adopted document {id} stays behind"
            );
        } else {
            assert!(
                left.iter().any(|d| d.id == id),
                "{tag}: unadoptable document {id} is kept"
            );
        }
    }
    assert_eq!(
        boot.jumper_adopted, adopted,
        "{tag}: Jumper bookmarks adopted"
    );
}

// ─── (c) projections = replay of the log ─────────────────────────────────────

fn check_projections_replay(fixture: &Upgraded, db: &Db) {
    let report = verify_inner(db).expect("verify");
    assert!(
        report.consistent,
        "{}: the upgraded projections differ from a replay of the log: {:#?}",
        fixture.tag, report.drift
    );
}

/// What the chat shows beyond the log's facts, per message: the display
/// order, the rendered parts and the failure (with its code from v73), and
/// per thread its activity time. Columns are named so a release's own
/// schema reads too.
fn chat_presentation(conn: &Connection) -> Value {
    let has_code: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_messages') WHERE name = 'error_code')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let code = if has_code { "error_code" } else { "NULL" };
    let messages: Map<String, Value> = conn
        .prepare(&format!(
            "SELECT id, conversation_id, seq, parts_json, error, {code} FROM ai_messages ORDER BY id"
        ))
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                json!({
                    "conversation": row.get::<_, String>(1)?,
                    "seq": row.get::<_, i64>(2)?,
                    "parts": row.get::<_, Option<String>>(3)?,
                    "error": row.get::<_, Option<String>>(4)?,
                    "errorCode": row.get::<_, Option<String>>(5)?,
                }),
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let threads: Map<String, Value> = conn
        .prepare("SELECT id, updated_at FROM ai_conversations ORDER BY id")
        .unwrap()
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, json!(row.get::<_, String>(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    json!({ "messages": messages, "threads": threads })
}

fn check_chat_presentation_across_replays(fixture: &Upgraded, db: &Db, release: &Value) {
    let tag = &fixture.tag;
    let messages = release["messages"].as_object().unwrap();
    assert!(
        messages.values().any(|m| !m["parts"].is_null())
            && messages.values().any(|m| !m["error"].is_null()),
        "{tag}: the fixture's chat has rendered parts and a failed turn"
    );
    let shown = |conn: &Connection| chat_presentation(conn);
    {
        let conn = db.0.lock().unwrap();
        assert_eq!(
            shown(&conn),
            *release,
            "{tag}: the upgrade kept the chat's presentation"
        );
    }
    // A migration that changes an apply rule (v53/v54, v65–v67, v77) marks
    // the projections stale; the first boot's finalize replays them from
    // empty, since no checkpoint of an older schema can serve as its base.
    {
        let mut conn = db.0.lock().unwrap();
        set_projections_stale_conn(&conn, true).unwrap();
        let report = finalize_staged_events_inner(&mut conn, &fixture.dir)
            .unwrap()
            .unwrap_or_else(|| panic!("{tag}: the stale projections are replayed"));
        assert_eq!(report.checkpoint, None, "{tag}: from an empty base");
        assert_eq!(shown(&conn), *release, "{tag}: after the boot's replay");
        rebuild_projections_inner(&mut conn).unwrap();
        assert_eq!(shown(&conn), *release, "{tag}: after a rebuild");
    }
    check_projections_replay(fixture, db);
}

// ─── (d) new writes, and a second open ───────────────────────────────────────

fn migrations(conn: &Connection) -> Vec<(i64, String, String)> {
    conn.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn check_new_writes_and_reopen(fixture: &Upgraded, lock: StoreLock, db: Db) {
    let tag = &fixture.tag;
    let book_id = fixture
        .section("books")
        .and_then(|books| books.keys().next().cloned())
        .expect("fixture has a book");
    let (applied, annotations, books) = {
        let mut conn = db.0.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let hlc = next_local_stamps(&tx, 1).unwrap().remove(0);
        let event: EventRow = serde_json::from_value(json!({
            "id": format!("upgrade-check-{tag}"),
            "type": "highlight.created",
            "hlc": hlc,
            "aggregateType": "highlight",
            "aggregateId": "upgrade-check-highlight",
            "origin": "user",
            "payload": {
                "highlightId": "upgrade-check-highlight", "bookId": book_id,
                "text": "written after the upgrade", "color": "yellow",
            },
        }))
        .unwrap();
        let report = commit_events_in_transaction(&tx, &[event]).unwrap();
        tx.commit().unwrap();
        assert_eq!(report.applied, 1, "{tag}: a new event applies");
        set_kv_batch_inner(
            &mut conn,
            vec![(
                "read-aware-upgrade-check".into(),
                Some("\"written\"".into()),
            )],
        )
        .unwrap();
        let annotations = annotations_list_inner(&conn, None).unwrap().len();
        assert!(
            annotations_list_inner(&conn, Some(&book_id))
                .unwrap()
                .iter()
                .any(|a| a.id == "upgrade-check-highlight"),
            "{tag}: the new highlight reads back"
        );
        (
            migrations(&conn),
            annotations,
            list_books_inner(&conn).unwrap().len(),
        )
    };
    check_projections_replay(fixture, &db);
    drop(db);
    drop(lock);

    let (_lock, db) = open(&fixture.dir);
    let conn = db.0.lock().unwrap();
    assert_eq!(
        migrations(&conn),
        applied,
        "{tag}: a second open runs no migration"
    );
    assert_eq!(
        annotations_list_inner(&conn, None).unwrap().len(),
        annotations,
        "{tag}: annotations after reopen"
    );
    assert_eq!(
        list_books_inner(&conn).unwrap().len(),
        books,
        "{tag}: books after reopen"
    );
    assert_eq!(
        get_kv_inner(&conn, "read-aware-upgrade-check")
            .unwrap()
            .as_deref(),
        Some("\"written\""),
        "{tag}: settings after reopen"
    );
    drop(conn);
    check_projections_replay(fixture, &db);
}
