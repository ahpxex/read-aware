//! The archive of everything: what is in it, and what must never be.
use super::*;
use crate::storage::{init_db, StoreLock, Wait};
use std::collections::BTreeSet;
use std::io::{Cursor, Read};
use std::path::PathBuf;
use zip::ZipArchive;

struct Library {
    dir: tempfile::TempDir,
    db: Db,
    _lock: StoreLock,
}

fn opened(dir: tempfile::TempDir) -> Library {
    let lock = StoreLock::acquire(dir.path(), Wait::Fail).unwrap();
    let db = Db::new(init_db(dir.path(), &lock, Wait::Fail).unwrap());
    Library {
        dir,
        db,
        _lock: lock,
    }
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap().map(Result::unwrap) {
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

/// A library 0.8.0 left behind, with something of every kind in it.
fn released() -> Library {
    let fixture: PathBuf =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/upgrade/fixtures/v0.8.0/library");
    let dir = tempfile::tempdir().unwrap();
    copy_tree(&fixture, dir.path());
    opened(dir)
}

type Zip = ZipArchive<Cursor<Vec<u8>>>;

fn export(library: &Library, book_files: bool) -> (ExportedData, Zip) {
    let mut out = Cursor::new(Vec::new());
    let exported = export_data(
        &library.db,
        library.dir.path(),
        book_files,
        "9.9.9",
        &mut out,
    )
    .unwrap();
    (exported, ZipArchive::new(out).unwrap())
}

fn bytes(zip: &mut Zip, name: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    zip.by_name(name)
        .unwrap_or_else(|error| panic!("{name}: {error}"))
        .read_to_end(&mut bytes)
        .unwrap();
    bytes
}

fn data(zip: &mut Zip, name: &str) -> Vec<Value> {
    serde_json::from_slice(&bytes(zip, &format!("data/{name}.json"))).unwrap()
}

fn sql(library: &Library, sql: &str) {
    library.db.0.lock().unwrap().execute_batch(sql).unwrap();
}

#[test]
fn every_table_is_exported_or_says_why_not() {
    let library = opened(tempfile::tempdir().unwrap());
    let conn = library.db.0.lock().unwrap();
    let actual: BTreeSet<String> = conn
        .prepare(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'
                AND name NOT GLOB '*_fts_*'",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let named: BTreeSet<String> = TABLES
        .iter()
        .map(|(table, _)| (*table).to_owned())
        // Dropped when the library opens.
        .filter(|table| table != "blobs")
        .collect();
    assert_eq!(named, actual);

    let mut parts = HashSet::new();
    for (table, rows) in TABLES {
        match rows {
            Rows::Left(why) => assert!(!why.is_empty(), "{table}"),
            Rows::Exported(part) => {
                assert!(parts.insert(part.name), "two parts named {}", part.name);
                let columns: HashSet<String> = conn
                    .prepare(&format!("SELECT * FROM \"{table}\""))
                    .unwrap()
                    .column_names()
                    .into_iter()
                    .map(str::to_owned)
                    .collect();
                for column in part.without {
                    assert!(columns.contains(*column), "{table} has no {column}");
                }
            }
        }
    }
}

#[test]
fn a_library_comes_out_whole_with_its_files() {
    let library = released();
    let (exported, mut zip) = export(&library, true);

    let manifest: Value = serde_json::from_slice(&bytes(&mut zip, "manifest.json")).unwrap();
    assert_eq!(manifest["format"], "read-aware-export");
    assert_eq!(manifest["version"], 1);
    assert_eq!(manifest["appVersion"], "9.9.9");
    assert_eq!(manifest["counts"], json!(exported.counts));
    let readme = String::from_utf8(bytes(&mut zip, "README.md")).unwrap();

    let count = |table: &str| -> u64 {
        let conn = library.db.0.lock().unwrap();
        conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    for (table, rows) in TABLES {
        let Rows::Exported(part) = rows else { continue };
        assert_eq!(
            data(&mut zip, part.name).len() as u64,
            count(table),
            "{table}"
        );
        assert_eq!(exported.counts[part.name], count(table), "{table}");
        assert!(readme.contains(&format!("data/{}.json", part.name)));
    }

    // Records read as an API would give them, not as SQLite keeps them.
    let books = data(&mut zip, "books");
    assert!(books.iter().all(|book| book["starred"].is_boolean()));
    assert!(books
        .iter()
        .any(|book| book["progress"]["fraction"].is_number() || book["progress"].is_object()));
    assert!(books.iter().all(|book| book.get("sourcePath").is_none()));
    assert!(data(&mut zip, "messages")
        .iter()
        .all(|message| message["conversationId"].is_string()));
    assert!(data(&mut zip, "settings")
        .iter()
        .any(|entry| entry["key"] == "read-aware-reader-settings"
            && entry["value"]["fontSize"] == 19));

    // Each book that has a file here leads to those very bytes.
    let conn = library.db.0.lock().unwrap();
    let mut files = 0;
    for book in &books {
        let id = book["id"].as_str().unwrap();
        for (key, field) in [
            (book_key(id), "file"),
            (cover_key(&conn, id).unwrap().unwrap_or_default(), "cover"),
        ] {
            let stored = blob_file(&conn, library.dir.path(), &key)
                .unwrap()
                .filter(|(path, _)| path.is_file());
            match (stored, book[field].as_str()) {
                (Some((path, _)), Some(name)) => {
                    assert_eq!(bytes(&mut zip, name), std::fs::read(path).unwrap());
                    files += 1;
                }
                (None, None) => {}
                (stored, name) => panic!("{id} {field}: stored {stored:?}, exported {name:?}"),
            }
        }
    }
    assert!(files > 0, "the fixture has book files");
    let font = &data(&mut zip, "fonts")[0];
    assert!(!bytes(&mut zip, font["file"].as_str().unwrap()).is_empty());
}

#[test]
fn without_files_only_the_records_come_out() {
    let library = released();
    let (exported, mut zip) = export(&library, false);
    assert_eq!(exported.missing_book_files, 0);
    assert!(zip
        .file_names()
        .all(|name| name.starts_with("data/") || ["manifest.json", "README.md"].contains(&name)));
    assert!(data(&mut zip, "books")
        .iter()
        .all(|book| book["file"].is_null() && book["cover"].is_null()));
}

#[test]
fn nothing_that_opens_something_is_in_it() {
    let library = released();
    sql(
        &library,
        "INSERT OR REPLACE INTO app_kv(key,value_json,updated_at) VALUES
           ('read-aware-secret:ai-api-key.openai','\"LEAK-1\"','now'),
           ('read-aware-secret:plugin.webdav-sync.password','\"LEAK-2\"','now'),
           ('read-aware-ai-key','\"LEAK-3\"','now'),
           ('read-aware-sync-token','\"LEAK-4\"','now'),
           ('device:main-window-placement','\"LEAK-5\"','now'),
           ('read-aware-plugin.webdav-sync.settings','{\"url\":\"https://dav.example\"}','now'),
           ('read-aware-plugin.sample.raw','not json','now');
         INSERT OR REPLACE INTO synced_preferences(key,value_json,updated_at) VALUES
           ('secret:ai-api-key.openai','\"LEAK-6\"','now');",
    );
    let (_, mut zip) = export(&library, true);
    let names: Vec<String> = zip.file_names().map(str::to_owned).collect();
    for name in names.iter().filter(|name| name.ends_with(".json")) {
        let text = String::from_utf8(bytes(&mut zip, name)).unwrap();
        assert!(!text.contains("LEAK"), "{name} holds a credential");
    }
    let values = data(&mut zip, "pluginValues");
    assert!(values.iter().any(|value| value["pluginId"] == "webdav-sync"
        && value["key"] == "settings"
        && value["value"]["url"] == "https://dav.example"));
    assert!(values
        .iter()
        .any(|value| value["pluginId"] == "sample" && value["value"] == "not json"));
}

#[test]
fn files_of_one_name_all_arrive_and_one_that_is_gone_is_counted() {
    let library = opened(tempfile::tempdir().unwrap());
    let blobs = library.dir.path().join("blobs");
    std::fs::create_dir_all(blobs.join("x")).unwrap();
    for (id, title, format) in [
        ("a", "Dune", "epub"),
        ("b", "dune", "epub"),
        ("c", "Dune", "epub"),
        ("gone", "Gone", "epub"),
        ("remote", "Elsewhere", "epub"),
        ("feed", "Morning", "virtual"),
    ] {
        sql(
            &library,
            &format!(
                "INSERT INTO books(id,title,author,format,file_name,file_size,created_at,updated_at)
                   VALUES ('{id}','{title}','Frank Herbert','{format}','x.epub',1,'2026-01-01','2026-01-01');"
            ),
        );
        if !["feed", "remote"].contains(&id) {
            sql(
                &library,
                &format!(
                    "INSERT INTO blob_objects(key,kind,byte_size,storage_uri,sync_required,created_at)
                       VALUES ('bookfile:{id}','book_source',1,'blobs/{id}',1,'now');"
                ),
            );
        }
        if id != "gone" {
            std::fs::write(blobs.join(id), id).unwrap();
        }
    }
    let (exported, mut zip) = export(&library, true);
    assert_eq!(exported.missing_book_files, 2);
    let mut names = BTreeSet::new();
    for book in data(&mut zip, "books") {
        let id = book["id"].as_str().unwrap().to_owned();
        match book["file"].as_str() {
            Some(name) => {
                assert_eq!(bytes(&mut zip, name), id.as_bytes());
                names.insert(name.to_lowercase());
            }
            None => assert!(["gone", "remote", "feed"].contains(&id.as_str()), "{id}"),
        }
    }
    assert_eq!(names.len(), 3);
}

#[test]
fn a_file_a_plugin_keeps_is_listed_with_its_bytes_and_stays_in_its_folder() {
    let library = opened(tempfile::tempdir().unwrap());
    std::fs::create_dir_all(library.dir.path().join("blobs")).unwrap();
    std::fs::write(library.dir.path().join("blobs/asset"), "sound").unwrap();
    sql(
        &library,
        "INSERT INTO plugin_documents(plugin_id,collection,id,json,updated_at) VALUES
           ('sample','_host_assets','one','{\"name\":\"../../voice.mp3\",\"mimeType\":\"audio/mpeg\",\"size\":5,\"sha256\":\"ab\"}','now'),
           ('sample','notes','n','{\"text\":\"kept\"}','now');
         INSERT INTO blob_objects(key,kind,byte_size,storage_uri,sync_required,created_at)
           VALUES ('pluginasset:sample:ab','plugin_asset',5,'blobs/asset',0,'now');",
    );
    let (exported, mut zip) = export(&library, true);
    let file = &data(&mut zip, "pluginFiles")[0];
    let name = file["file"].as_str().unwrap();
    assert!(name.starts_with("plugin-files/sample/"));
    assert!(name.split('/').all(|part| part != ".."));
    assert_eq!(bytes(&mut zip, name), b"sound");
    let records = data(&mut zip, "pluginRecords");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["value"], json!({ "text": "kept" }));
    assert_eq!(exported.counts["pluginRecords"], 1);
}

/// Half-applied changes are not "everything".
#[test]
fn a_library_still_taking_in_synced_changes_is_refused() {
    let library = released();
    {
        let conn = library.db.0.lock().unwrap();
        crate::storage::set_projections_stale_conn(&conn, true).unwrap();
    }
    let error = export_data(
        &library.db,
        library.dir.path(),
        false,
        "9.9.9",
        Cursor::new(Vec::new()),
    )
    .unwrap_err();
    assert_eq!(error.code, "memory/conflict");
}
