//! Resources as the host uses them: through the commands, on a real library.
use super::{Entry, MAX_CHUNK, MAX_HANDLES};
use crate::save_targets::{SaveTarget, SaveTargets};
use crate::test_shell::{archive, epub, file_count, image, Carrier, Shell, CARRIERS};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Instant;
use tauri::Manager;
use tauri_plugin_dialog::FilePath;

fn create(shell: &Shell) -> String {
    let info = shell.call("resource_create", json!({})).unwrap();
    assert_eq!(info["size"], 0);
    info["id"].as_str().unwrap().to_owned()
}

fn append(
    shell: &Shell,
    carrier: Carrier,
    id: &str,
    offset: u64,
    bytes: &[u8],
) -> Result<Value, String> {
    let offset = offset.to_string();
    let headers = [("x-resource-id", id), ("x-resource-offset", &offset)];
    shell
        .send(carrier, "resource_append", &headers, bytes)
        .map_err(|failure| failure.code)
}

/// A sealed resource holding `bytes`.
fn sealed(shell: &Shell, bytes: &[u8]) -> String {
    let id = create(shell);
    append(shell, Carrier::Desktop, &id, 0, bytes).unwrap();
    shell.call("resource_commit", json!({ "id": id })).unwrap();
    id
}

fn read(shell: &Shell, id: &str) -> Result<Vec<u8>, String> {
    shell
        .bytes(
            "resource_read",
            json!({ "id": id, "offset": 0, "length": MAX_CHUNK }),
        )
        .map_err(|failure| failure.code)
}

/// A token for a place the user chose in the save dialog.
fn chosen(shell: &Shell, path: &Path) -> String {
    let target = SaveTarget::Picked(FilePath::Path(path.to_owned()));
    let targets = shell.app().state::<SaveTargets>();
    targets.issue(target, Instant::now()).unwrap()
}

#[test]
fn a_resource_is_written_in_order_sealed_and_then_read() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let id = create(&shell);
        // Kept in the app's private cache, never where the process happens to run.
        assert!(shell.cache_dir().join("resources").is_dir());
        assert_eq!(append(&shell, carrier, &id, 0, b"hello ").unwrap(), 6);
        // A repeated or skipped chunk is refused, and what is there stays.
        for offset in [0, 5, 7] {
            assert_eq!(
                append(&shell, carrier, &id, offset, b"again").unwrap_err(),
                "ui/invalid-target"
            );
        }
        assert_eq!(append(&shell, carrier, &id, 6, b"world").unwrap(), 11);
        assert_eq!(read(&shell, &id).unwrap_err(), "ui/invalid-target");
        shell.call("resource_commit", json!({ "id": id })).unwrap();
        assert_eq!(read(&shell, &id).unwrap(), b"hello world");
        assert_eq!(
            append(&shell, carrier, &id, 11, b"!").unwrap_err(),
            "ui/invalid-target"
        );
        let part = |offset: u64, length: usize| {
            shell
                .bytes(
                    "resource_read",
                    json!({ "id": id, "offset": offset, "length": length }),
                )
                .map_err(|failure| failure.code)
        };
        assert_eq!(part(6, 3).unwrap(), b"wor");
        assert_eq!(part(11, 3).unwrap(), b"");
        assert_eq!(part(12, 3).unwrap_err(), "ui/invalid-target");
        assert_eq!(part(0, MAX_CHUNK + 1).unwrap_err(), "ui/invalid-target");

        shell.call("resource_release", json!({ "id": id })).unwrap();
        assert_eq!(read(&shell, &id).unwrap_err(), "fs/not-found");
        // Releasing twice is not an error: the host cleans up unconditionally.
        shell.call("resource_release", json!({ "id": id })).unwrap();
    }
}

#[test]
fn a_chunk_needs_its_resource_its_offset_and_a_bounded_binary_body() {
    let shell = Shell::new();
    let id = create(&shell);
    let send = |headers: &[(&str, &str)], bytes: &[u8]| {
        shell
            .send(Carrier::Desktop, "resource_append", headers, bytes)
            .unwrap_err()
            .code
    };
    assert_eq!(send(&[("x-resource-offset", "0")], b"a"), "fs/not-found");
    assert_eq!(send(&[("x-resource-id", &id)], b"a"), "ui/invalid-target");
    for offset in ["", "-1", "one"] {
        let headers = [
            ("x-resource-id", id.as_str()),
            ("x-resource-offset", offset),
        ];
        assert_eq!(send(&headers, b"a"), "ui/invalid-target");
    }
    assert_eq!(
        append(&shell, Carrier::Desktop, "gone", 0, b"a").unwrap_err(),
        "fs/not-found"
    );
    let over = vec![7; MAX_CHUNK + 1];
    assert_eq!(
        append(&shell, Carrier::Desktop, &id, 0, &over).unwrap_err(),
        "ui/invalid-target"
    );
    assert_eq!(
        append(&shell, Carrier::Desktop, &id, 0, &over[1..]).unwrap(),
        MAX_CHUNK
    );
    // A JSON body that is not bytes.
    assert_eq!(
        shell.refused("resource_append", json!({ "id": id })),
        "fs/not-found"
    );
}

#[test]
fn open_resources_are_limited_and_freed_by_release() {
    let shell = Shell::new();
    let mut ids: Vec<String> = (0..MAX_HANDLES).map(|_| create(&shell)).collect();
    assert_eq!(
        shell.refused("resource_create", json!({})),
        "ui/unavailable"
    );
    shell
        .call("resource_release", json!({ "id": ids.pop() }))
        .unwrap();
    create(&shell);
}

#[test]
fn a_picked_file_is_copied_and_only_a_file() {
    let shell = Shell::new();
    let path = shell.user_file("notes.txt", b"before");
    let info = shell
        .call("resource_open_file", json!({ "path": path }))
        .unwrap();
    assert_eq!(info["size"], 6);
    std::fs::write(&path, "changed since").unwrap();
    assert_eq!(
        read(&shell, info["id"].as_str().unwrap()).unwrap(),
        b"before"
    );
    assert_eq!(
        shell.refused("resource_open_file", json!({ "path": shell.user_dir() })),
        "ui/invalid-target"
    );
    assert_eq!(
        shell.refused(
            "resource_open_file",
            json!({ "path": shell.user_dir().join("gone") })
        ),
        "fs/not-found"
    );
}

#[test]
fn a_book_and_the_cover_it_shows_open_as_resources() {
    let shell = Shell::new();
    let bytes = epub("Shelf");
    let book = shell.import("shelf.epub", &bytes);
    let bare = shell.import("bare.txt", b"No cover here.");
    let opened = shell
        .call("resource_open_book", json!({ "bookId": book }))
        .unwrap();
    assert_eq!(read(&shell, opened["id"].as_str().unwrap()).unwrap(), bytes);
    assert_eq!(
        shell.refused("resource_open_book", json!({ "bookId": "unknown" })),
        "library/book-not-found"
    );

    let cover = |book: &str| shell.call("resource_open_cover", json!({ "bookId": book }));
    let own = cover(&book).unwrap();
    assert_eq!(own["mimeType"], "image/png");
    // The reader's own choice is the cover, once there is one.
    let picked = image(image::ImageFormat::Jpeg);
    let path = shell.user_file("picked.jpg", &picked);
    shell
        .call(
            "library_choose_cover",
            json!({ "bookId": book, "path": path }),
        )
        .unwrap();
    let chosen = cover(&book).unwrap();
    assert_eq!(chosen["mimeType"], "image/jpeg");
    assert_eq!(
        read(&shell, chosen["id"].as_str().unwrap()).unwrap(),
        picked
    );
    assert_eq!(cover(&bare).unwrap(), Value::Null);
    assert_eq!(cover("unknown").unwrap_err().code, "reader/book-not-found");
    // Its bytes are still on their way from another device.
    shell
        .db(|conn| conn.execute("UPDATE blob_objects SET storage_uri = NULL", []))
        .unwrap();
    assert_eq!(cover(&book).unwrap(), Value::Null);
    let file = shell.call("resource_open_book", json!({ "bookId": book }));
    assert_eq!(file.unwrap(), Value::Null);
}

#[test]
fn a_resource_is_saved_once_and_only_where_the_user_chose() {
    let shell = Shell::new();
    let id = sealed(&shell, b"exported");
    let path = shell.user_file("out.txt", b"previous");
    let token = chosen(&shell, &path);
    let save = |id: &str, token: &str| {
        shell
            .call("resource_save", json!({ "id": id, "token": token }))
            .map_err(|failure| failure.code)
    };
    // A path is not a token.
    assert_eq!(
        save(&id, path.to_str().unwrap()).unwrap_err(),
        "export/target-invalid"
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"previous");
    assert_eq!(save(&id, &token).unwrap(), true);
    assert_eq!(std::fs::read(&path).unwrap(), b"exported");
    assert_eq!(save(&id, &token).unwrap_err(), "export/target-invalid");

    // A failed save spends the token too, and leaves the file as it was.
    let open = create(&shell);
    let token = chosen(&shell, &path);
    assert_eq!(save(&open, &token).unwrap_err(), "ui/invalid-target");
    assert_eq!(save(&id, &token).unwrap_err(), "export/target-invalid");
    let token = chosen(&shell, &path);
    assert_eq!(save("gone", &token).unwrap_err(), "fs/not-found");
    assert_eq!(std::fs::read(&path).unwrap(), b"exported");
}

#[test]
fn an_exported_text_is_written_once_and_only_where_the_user_chose() {
    let shell = Shell::new();
    let path = shell.user_dir().join("notes.md");
    let write = |token: &str, content: &str, base64: Option<bool>| {
        shell
            .call(
                "write_export_file",
                json!({ "token": token, "content": content, "base64": base64 }),
            )
            .map_err(|failure| failure.code)
    };
    assert_eq!(
        write("guess", "text", None).unwrap_err(),
        "export/target-invalid"
    );
    let token = chosen(&shell, &path);
    assert_eq!(write(&token, "# 笔记\n", None).unwrap(), true);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "# 笔记\n");
    assert_eq!(
        write(&token, "again", None).unwrap_err(),
        "export/target-invalid"
    );
    // Text that looks encoded is text unless the call says otherwise.
    write(&chosen(&shell, &path), "AAEC", Some(false)).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"AAEC");
    write(&chosen(&shell, &path), "AAEC", Some(true)).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), [0, 1, 2]);
    // A broken payload must not cost the file it was to replace.
    assert_eq!(
        write(&chosen(&shell, &path), "not base64!", Some(true)).unwrap_err(),
        "internal"
    );
    assert_eq!(std::fs::read(&path).unwrap(), [0, 1, 2]);
    assert_eq!(file_count(&shell.user_dir()), 1, "no staging file remains");
}

#[test]
fn a_context_resource_is_read_only_while_its_source_is_current() {
    let shell = Shell::new();
    let id = create(&shell);
    append(&shell, Carrier::Desktop, &id, 0, b"[]").unwrap();
    assert_eq!(
        shell.refused(
            "resource_commit_context",
            json!({ "id": id, "expectedReadRevision": "stale" })
        ),
        "memory/conflict"
    );
    // Refused, so still open for writing and nothing to read.
    assert_eq!(read(&shell, &id).unwrap_err(), "ui/invalid-target");
    append(&shell, Carrier::Desktop, &id, 2, b"\n").unwrap();
}

#[test]
fn a_folder_is_read_through_its_grant_alone() {
    let shell = Shell::new();
    shell.user_file("shelf/b.txt", b"bb");
    shell.user_file("shelf/a.txt", b"a");
    shell.user_file("shelf/sub/c.txt", b"ccc");
    shell.user_file("private.txt", b"private");
    let folder = shell.user_dir().join("shelf");
    let grant = shell
        .call("resource_open_directory", json!({ "path": folder }))
        .unwrap();
    let list = |query: Value| {
        shell
            .call(
                "resource_list_directory",
                json!({ "id": grant, "query": query }),
            )
            .map_err(|failure| failure.code)
    };
    let mut page = list(json!({ "limit": 2 })).unwrap();
    for entry in page["entries"].as_array_mut().unwrap() {
        let written = entry.as_object_mut().unwrap().remove("modifiedAt").unwrap();
        assert!(written.as_i64().unwrap() > 0);
    }
    assert_eq!(
        page["entries"],
        json!([
            { "name": "a.txt", "relativePath": "a.txt", "kind": "file", "size": 1 },
            { "name": "b.txt", "relativePath": "b.txt", "kind": "file", "size": 2 },
        ])
    );
    let cursor = page["nextCursor"].as_str().unwrap().to_owned();
    let rest = list(json!({ "limit": 2, "cursor": cursor })).unwrap();
    assert_eq!(
        rest["entries"],
        json!([{ "name": "sub", "relativePath": "sub", "kind": "directory", "size": null, "modifiedAt": null }])
    );
    assert_eq!(rest["nextCursor"], Value::Null);
    let sub = list(json!({ "relativePath": "sub" })).unwrap();
    assert_eq!(sub["entries"][0]["relativePath"], "sub/c.txt");

    let prefix = cursor.rsplit_once(':').unwrap().0;
    for (query, code) in [
        (json!({ "limit": 0 }), "ui/invalid-target"),
        (json!({ "limit": 101 }), "ui/invalid-target"),
        (json!({ "relativePath": ".." }), "ui/invalid-target"),
        (json!({ "relativePath": "/" }), "ui/invalid-target"),
        (json!({ "relativePath": "gone" }), "fs/not-found"),
        (json!({ "cursor": "x".repeat(91) }), "ui/invalid-target"),
        (json!({ "cursor": "dir1:other:1" }), "ui/superseded"),
        (
            json!({ "cursor": format!("{prefix}:0") }),
            "ui/invalid-target",
        ),
        (
            json!({ "cursor": format!("{prefix}:01") }),
            "ui/invalid-target",
        ),
        (
            json!({ "cursor": format!("{prefix}:3") }),
            "ui/invalid-target",
        ),
        (
            json!({ "cursor": format!("{prefix}:x") }),
            "ui/invalid-target",
        ),
        // The page of one folder does not continue another.
        (
            json!({ "cursor": cursor, "relativePath": "sub" }),
            "ui/superseded",
        ),
    ] {
        assert_eq!(list(query.clone()).unwrap_err(), code, "{query}");
    }
    assert!(list(json!({ "cursor": format!("{prefix}:2") })).is_ok());

    let open = |path: &str| {
        shell
            .call(
                "resource_open_directory_file",
                json!({ "id": grant, "relativePath": path }),
            )
            .map_err(|failure| failure.code)
    };
    let file = open("sub/c.txt").unwrap();
    assert_eq!(read(&shell, file["id"].as_str().unwrap()).unwrap(), b"ccc");
    for path in ["../private.txt", "", "sub/../../private.txt", "sub"] {
        assert!(open(path).is_err(), "{path}");
    }
    shell
        .call("resource_release_directory", json!({ "id": grant }))
        .unwrap();
    assert_eq!(list(json!({})).unwrap_err(), "fs/not-found");
    assert_eq!(open("a.txt").unwrap_err(), "fs/not-found");

    let file = json!({ "path": folder.join("a.txt") });
    assert!(shell.call("resource_open_directory", file).is_err());
    // Grants are few: one a plugin forgets must not pile up.
    for _ in 0..16 {
        shell
            .call("resource_open_directory", json!({ "path": folder }))
            .unwrap();
    }
    assert_eq!(
        shell.refused("resource_open_directory", json!({ "path": folder })),
        "ui/unavailable"
    );
}

#[test]
fn a_plugin_keeps_a_resource_as_its_own_asset() {
    let shell = Shell::new();
    let id = sealed(&shell, b"asset bytes");
    let store = |id: &str, revision: Value| {
        shell
            .call(
                "resource_store_plugin_asset",
                json!({
                    "pluginId": "tts", "key": "voice", "expectedRevision": revision,
                    "id": id, "name": "voice.bin", "mimeType": "application/octet-stream",
                }),
            )
            .map_err(|failure| failure.code)
    };
    let open = create(&shell);
    assert_eq!(store(&open, Value::Null).unwrap_err(), "ui/invalid-target");
    let receipt = store(&id, Value::Null).unwrap();
    let revision = receipt["asset"]["revision"].clone();
    // Another write since: the plugin decides again on what is there now.
    assert!(store(&id, json!("other")).is_err());
    let asset = |plugin: &str, revision: Value| {
        shell
            .call(
                "resource_open_plugin_asset",
                json!({ "pluginId": plugin, "key": "voice", "expectedRevision": revision }),
            )
            .map_err(|failure| failure.code)
    };
    let opened = asset("tts", revision.clone()).unwrap();
    assert_eq!(opened["name"], "voice.bin");
    assert_eq!(
        read(&shell, opened["id"].as_str().unwrap()).unwrap(),
        b"asset bytes"
    );
    assert!(asset("dictionary", revision).is_err(), "another plugin's");
    assert!(asset("tts", json!("other")).is_err());
}

/// A Kobo's database is copied to a private directory for as long as it is
/// read, whether or not it can be.
#[test]
fn a_kobo_database_is_read_from_a_private_copy_that_goes_away() {
    let shell = Shell::new();
    let read = |id: &str| {
        shell
            .call("annotations_read_kobo", json!({ "resourceId": id }))
            .map_err(|failure| failure.code)
    };
    let path = shell.user_dir().join("KoboReader.sqlite");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "CREATE TABLE content (ContentID TEXT, ContentType INTEGER, Title TEXT, Attribution TEXT);
             CREATE TABLE Bookmark (BookmarkID TEXT, VolumeID TEXT, ContentID TEXT, Text TEXT,
               Annotation TEXT, Type TEXT, DateCreated TEXT, Color INTEGER, ChapterProgress REAL,
               StartContainerPath TEXT, Hidden TEXT);
             INSERT INTO content VALUES ('vol', 6, 'Emma', 'Jane Austen');
             INSERT INTO Bookmark (BookmarkID, VolumeID, ContentID, Text, Type, DateCreated, Hidden)
               VALUES ('b1', 'vol', 'vol', 'handsome, clever, and rich', 'highlight',
                       '2024-01-02T03:04:05.000', 'false');",
        )
        .unwrap();
    let id = sealed(&shell, &std::fs::read(&path).unwrap());
    let export = read(&id).unwrap();
    assert!(
        export.to_string().contains("handsome, clever, and rich"),
        "{export}"
    );
    assert!(read(&sealed(&shell, b"not a database")).is_err());
    assert_eq!(read("gone").unwrap_err(), "fs/not-found");
    assert_eq!(read(&create(&shell)).unwrap_err(), "ui/invalid-target");
    assert_eq!(file_count(&shell.cache_dir().join("annotation-import")), 0);
}

#[test]
fn a_book_is_imported_from_whatever_the_host_names() {
    let shell = Shell::new();
    let import = |source: Value, extra: Value| {
        let mut request = json!({
            "bookId": uuid::Uuid::new_v4().to_string(),
            "fileName": "emma - jane austen.txt",
            "source": source,
        });
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        shell
            .call("library_import", json!({ "request": request }))
            .map_err(|failure| failure.code)
    };
    let id = sealed(&shell, b"Emma Woodhouse, handsome, clever, and rich.");
    let resource = json!({ "kind": "resource", "id": id });
    let imported = import(resource.clone(), json!({ "origin": "plugin:shop" })).unwrap();
    assert_eq!(imported["status"], "imported");
    assert_eq!(imported["book"]["title"], "Emma");
    assert_eq!(imported["events"][0]["origin"], "plugin:shop");
    assert_eq!(import(resource, json!({})).unwrap()["status"], "duplicate");
    assert_eq!(file_count(&shell.cache_dir().join("book-imports")), 0);
    let gone = json!({ "kind": "resource", "id": "gone" });
    assert_eq!(import(gone, json!({})).unwrap_err(), "fs/not-found");

    // Bytes the webview staged itself; none are there for a new book.
    assert_eq!(
        import(json!({ "kind": "blob" }), json!({})).unwrap_err(),
        "internal"
    );
    let staged = uuid::Uuid::new_v4().to_string();
    let bytes = archive(&[("mimetype", b"application/epub+zip")]);
    let key = format!("bookfile:{staged}");
    shell
        .send(
            Carrier::Desktop,
            "put_blob",
            &[("x-blob-key", key.as_str())],
            &bytes,
        )
        .unwrap();
    let extra = json!({ "bookId": staged, "fileName": "dropped.epub" });
    let imported = import(json!({ "kind": "blob" }), extra).unwrap();
    assert_eq!(imported["book"]["id"], staged);

    // A file the system opened with the app, from a batch that was replaced.
    let path = shell.user_file("other.txt", b"other");
    let opened = json!({ "kind": "path", "path": path });
    let failure = import(opened.clone(), json!({ "externalOpenEpoch": "stale" }));
    assert!(failure.is_err());
    let shelf = shell.db(|conn| crate::storage::list_books_inner(conn).unwrap().len());
    assert_eq!(shelf, 2);
    assert!(import(opened, json!({})).is_ok());
}

/// Two gibibytes in open resources is all the disk a session may borrow.
#[test]
fn a_file_past_the_total_size_is_refused_before_it_is_copied() {
    let shell = Shell::new();
    let path = shell.user_file("large.bin", b"");
    let file = std::fs::File::options().write(true).open(&path).unwrap();
    let open = || shell.call("resource_open_file", json!({ "path": path }));
    // A length without bytes; Windows would set a gibibyte aside for it.
    #[cfg(unix)]
    {
        file.set_len(super::MAX_FILE + 1).unwrap();
        assert_eq!(open().unwrap_err().code, "ui/unavailable");
    }
    // Room is what the total leaves, not only what one file may be.
    let id = create(&shell);
    let state = shell.app().state::<super::ResourceFiles>();
    let used = |size: u64| {
        let mut entries = state.0.lock().unwrap();
        let entry: &mut Entry = entries.get_mut(&id).unwrap();
        entry.size = size;
    };
    file.set_len(100).unwrap();
    used(super::MAX_TOTAL - 99);
    assert_eq!(open().unwrap_err().code, "ui/unavailable");
    used(super::MAX_TOTAL - 100);
    assert_eq!(open().unwrap()["size"], 100);
}
