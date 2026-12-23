use super::*;
use crate::storage::{blob_file_name, init_db, put_blob_inner, StoreLock, Wait};

struct Library {
    dir: tempfile::TempDir,
    db: Db,
    _lock: StoreLock,
}

fn library() -> Library {
    let dir = tempfile::tempdir().unwrap();
    let lock = StoreLock::acquire(dir.path(), Wait::Fail).unwrap();
    let db = Db::new(init_db(dir.path(), &lock, Wait::Fail).unwrap());
    Library {
        dir,
        db,
        _lock: lock,
    }
}

fn request(file_name: &str) -> ImportBookRequest {
    ImportBookRequest {
        book_id: uuid::Uuid::new_v4().to_string(),
        file_name: file_name.to_owned(),
        mime_type: None,
        source_path: None,
        origin: None,
        dedupe_by_name: true,
    }
}

fn source(lib: &Library, name: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = lib.dir.path().join("picked").join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    path
}

fn count(lib: &Library, sql: &str) -> i64 {
    lib.db
        .0
        .lock()
        .unwrap()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

fn import(
    lib: &Library,
    request: &ImportBookRequest,
    path: &Path,
) -> Result<ImportBookOutcome, CommandError> {
    import_book(
        &lib.db,
        lib.dir.path(),
        "owner",
        request,
        StageFrom::File(path),
        ImportIntent::Record,
    )
}

const PROSE: &[u8] = b"It was the best of times, it was the worst of times.\n";

#[test]
fn a_text_file_imports_with_its_file_name_and_a_settled_verdict() {
    let lib = library();
    let path = source(&lib, "a tale of two cities - charles dickens.txt", PROSE);
    let req = request("a tale of two cities - charles dickens.txt");
    let ImportBookOutcome::Imported {
        book,
        cover,
        metadata_deferred,
        events,
    } = import(&lib, &req, &path).unwrap()
    else {
        panic!("expected an import");
    };
    assert_eq!(book.id, req.book_id);
    assert_eq!(book.title, "A Tale Of Two Cities");
    assert_eq!(book.author, "Charles Dickens");
    assert_eq!(book.format, "txt");
    assert_eq!(book.file_size, PROSE.len() as i64);
    assert_eq!(book.cover_status, "none");
    assert_eq!(book.metadata_status.as_deref(), Some("settled"));
    assert_eq!(cover, CoverOutcome::None);
    assert!(!metadata_deferred);
    let types: Vec<_> = events
        .iter()
        .map(|event| event.event_type.as_str())
        .collect();
    // Plain text carries no metadata, and that is settled too: no device extracts it again.
    assert_eq!(
        types,
        [
            "book.imported",
            "book.coverExtracted",
            "book.metadataExtracted"
        ]
    );
    assert_eq!(events[2].payload["fields"], serde_json::json!({}));
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM book_import_cleanup"), 0);
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM event_sync_state"), 3);
    assert!(lib
        .dir
        .path()
        .join("blobs")
        .join(blob_file_name(&format!("bookfile:{}", req.book_id)))
        .exists());
}

#[test]
fn the_same_file_again_is_a_duplicate_by_name_or_by_content() {
    let lib = library();
    let path = source(&lib, "book.txt", PROSE);
    let ImportBookOutcome::Imported { book: first, .. } =
        import(&lib, &request("book.txt"), &path).unwrap()
    else {
        panic!("expected an import");
    };
    // Same name and size: no copy at all.
    match import(&lib, &request("book.txt"), &path).unwrap() {
        ImportBookOutcome::Duplicate { book } => assert_eq!(book.id, first.id),
        other => panic!("expected a duplicate, got {other:?}"),
    }
    // Renamed: caught by content, and this import's files are released.
    let renamed = source(&lib, "renamed.txt", PROSE);
    let req = request("renamed.txt");
    match import(&lib, &req, &renamed).unwrap() {
        ImportBookOutcome::Duplicate { book } => assert_eq!(book.id, first.id),
        other => panic!("expected a duplicate, got {other:?}"),
    }
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM books"), 1);
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM book_import_cleanup"), 0);
    assert!(!lib
        .dir
        .path()
        .join("blobs")
        .join(blob_file_name(&format!("bookfile:{}", req.book_id)))
        .exists());
}

#[test]
fn two_imports_of_the_same_file_at_once_make_one_book() {
    // Two pickers (or the app and the CLI) can import the same file at the
    // same moment: both pass the early dedupe before either commits. Large
    // enough that hashing and copying overlap; repeated to catch the window.
    let text = PROSE.repeat(64 * 1024);
    for round in 0..6 {
        let lib = library();
        let path = source(&lib, "book.txt", &text);
        let requests = [request("book.txt"), request("book.txt")];
        let start = std::sync::Barrier::new(2);
        let outcomes: Vec<ImportBookOutcome> = std::thread::scope(|scope| {
            let workers: Vec<_> = requests
                .iter()
                .map(|req| {
                    let (lib, path, start) = (&lib, &path, &start);
                    scope.spawn(move || {
                        start.wait();
                        import(lib, req, path)
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap().unwrap())
                .collect()
        });
        let imported: Vec<_> = outcomes
            .iter()
            .filter_map(|outcome| match outcome {
                ImportBookOutcome::Imported { book, .. } => Some(book.id.clone()),
                ImportBookOutcome::Duplicate { .. } => None,
            })
            .collect();
        assert_eq!(
            imported.len(),
            1,
            "round {round}: {} imports",
            imported.len()
        );
        let duplicate_of: Vec<_> = outcomes
            .iter()
            .filter_map(|outcome| match outcome {
                ImportBookOutcome::Duplicate { book } => Some(book.id.clone()),
                ImportBookOutcome::Imported { .. } => None,
            })
            .collect();
        assert_eq!(duplicate_of, imported, "round {round}");
        assert_eq!(
            count(&lib, "SELECT COUNT(*) FROM books"),
            1,
            "round {round}"
        );
        assert_eq!(
            count(
                &lib,
                "SELECT COUNT(*) FROM blob_objects WHERE key LIKE 'bookfile:%' AND deleted_at IS NULL"
            ),
            1,
            "round {round}: the duplicate's copy is released"
        );
        for req in requests.iter().filter(|req| req.book_id != imported[0]) {
            assert!(!lib
                .dir
                .path()
                .join("blobs")
                .join(blob_file_name(&format!("bookfile:{}", req.book_id)))
                .exists());
        }
        assert_eq!(
            count(&lib, "SELECT COUNT(*) FROM book_import_cleanup"),
            0,
            "round {round}"
        );
    }
}

#[test]
fn an_unreadable_format_leaves_nothing_behind() {
    let lib = library();
    let junk: Vec<u8> = (0..256).map(|i| (i * 37 + 11) as u8).collect();
    let path = source(&lib, "mystery.bin", &junk);
    let error = import(&lib, &request("mystery.bin"), &path).unwrap_err();
    assert_eq!(error.code, "book/unsupported-format");
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM books"), 0);
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM book_import_cleanup"), 0);
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM blob_objects"), 0);
}

#[test]
fn engine_only_formats_wait_for_the_reader_and_a_settlement_closes_them() {
    let lib = library();
    let path = source(
        &lib,
        "comic.cbr",
        b"Rar!\x1a\x07\x00 not really a rar archive",
    );
    let req = request("comic.cbr");
    let ImportBookOutcome::Imported {
        book,
        cover,
        metadata_deferred,
        events,
    } = import(&lib, &req, &path).unwrap()
    else {
        panic!("expected an import");
    };
    assert_eq!(cover, CoverOutcome::Deferred);
    assert!(metadata_deferred);
    assert_eq!(book.cover_status, "unchecked");
    assert_eq!(book.metadata_status.as_deref(), Some("deferred"));
    assert_eq!(events.len(), 1, "no cover verdict yet");

    let mut conn = lib.db.0.lock().unwrap();
    let tx = conn.transaction().unwrap();
    let hlc = next_local_stamps(&tx, 1).unwrap().remove(0);
    let settled = EventRow {
        id: uuid::Uuid::new_v4().to_string(),
        event_type: "book.metadataSettled".into(),
        hlc,
        schema_version: Some(1),
        aggregate_type: Some("book".into()),
        aggregate_id: Some(req.book_id.clone()),
        actor_id: None,
        origin: Some("system".into()),
        created_at: None,
        payload: serde_json::json!({ "bookId": req.book_id }),
    };
    commit_events_in_transaction(&tx, &[settled]).unwrap();
    tx.commit().unwrap();
    let book = get_book_inner(&conn, &req.book_id).unwrap().unwrap();
    assert_eq!(book.metadata_status.as_deref(), Some("settled"));
}

#[test]
fn bytes_the_host_staged_import_under_the_intent_it_recorded() {
    let lib = library();
    let req = request("dropped.txt");
    {
        let conn = lib.db.0.lock().unwrap();
        begin_inner(&conn, lib.dir.path(), &req.book_id, "owner").unwrap();
        put_blob_inner(
            &conn,
            lib.dir.path(),
            &format!("bookfile:{}", req.book_id),
            None,
            PROSE,
        )
        .unwrap();
    }
    let outcome = import_book(
        &lib.db,
        lib.dir.path(),
        "owner",
        &req,
        StageFrom::Staged,
        ImportIntent::AlreadyRecorded,
    )
    .unwrap();
    assert!(matches!(outcome, ImportBookOutcome::Imported { .. }));
    // The committed book cleared the host's intent.
    assert_eq!(count(&lib, "SELECT COUNT(*) FROM book_import_cleanup"), 0);
}

/// A small EPUB with a title, an author and a cover image.
fn epub_with_a_cover(lib: &Library) -> Vec<u8> {
    use std::io::{Cursor, Write};
    let mut cover = Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(300, 450, image::Rgba([40, 90, 160, 255]))
        .write_to(&mut cover, image::ImageFormat::Png)
        .unwrap();
    let path = lib.dir.path().join("built.epub");
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let files: [(&str, Vec<u8>); 4] = [
        ("mimetype", b"application/epub+zip".to_vec()),
        (
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#.to_vec(),
        ),
        (
            "OEBPS/content.opf",
            br#"<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>The Left Hand of Darkness</dc:title><dc:creator>Ursula K. Le Guin</dc:creator><dc:language>en</dc:language><meta name="cover" content="cover-image"/></metadata><manifest><item id="cover-image" href="cover.png" media-type="image/png"/></manifest><spine/></package>"#.to_vec(),
        ),
        ("OEBPS/cover.png", cover.into_inner()),
    ];
    for (name, bytes) in files {
        writer.start_file(name, options).unwrap();
        writer.write_all(&bytes).unwrap();
    }
    writer.finish().unwrap();
    std::fs::read(&path).unwrap()
}

/// What an import settled about a book, without its identity.
fn settled(outcome: ImportBookOutcome) -> serde_json::Value {
    let ImportBookOutcome::Imported {
        book,
        cover,
        metadata_deferred,
        events,
    } = outcome
    else {
        panic!("expected an import");
    };
    let fields: Vec<_> = events
        .iter()
        .filter(|event| event.event_type == "book.metadataExtracted")
        .map(|event| event.payload["fields"].clone())
        .collect();
    serde_json::json!({
        "title": book.title,
        "author": book.author,
        "format": book.format,
        "coverStatus": book.cover_status,
        "metadataStatus": book.metadata_status,
        "cover": format!("{cover:?}"),
        "metadataDeferred": metadata_deferred,
        "events": events.iter().map(|event| event.event_type.clone()).collect::<Vec<_>>(),
        "fields": fields,
    })
}

#[test]
fn a_picked_file_and_bytes_the_host_staged_settle_the_same_metadata() {
    // A picked path is read in place; drag-and-drop, mobile picks and plugin
    // imports arrive as staged bytes. Both must extract title, author and
    // cover at import, not leave the staged one to a file-name title.
    let picked = library();
    let bytes = epub_with_a_cover(&picked);
    let path = source(&picked, "left-hand.epub", &bytes);
    let from_file = settled(import(&picked, &request("left-hand.epub"), &path).unwrap());

    let staged = library();
    let req = request("left-hand.epub");
    {
        let conn = staged.db.0.lock().unwrap();
        begin_inner(&conn, staged.dir.path(), &req.book_id, "owner").unwrap();
        put_blob_inner(
            &conn,
            staged.dir.path(),
            &format!("bookfile:{}", req.book_id),
            None,
            &bytes,
        )
        .unwrap();
    }
    let from_staged = settled(
        import_book(
            &staged.db,
            staged.dir.path(),
            "owner",
            &req,
            StageFrom::Staged,
            ImportIntent::AlreadyRecorded,
        )
        .unwrap(),
    );

    assert_eq!(from_file["title"], "The Left Hand of Darkness");
    assert_eq!(from_file["author"], "Ursula K. Le Guin");
    assert_eq!(from_file["coverStatus"], "ready");
    assert_eq!(from_staged, from_file);
    assert_eq!(
        count(
            &staged,
            "SELECT COUNT(*) FROM blob_objects WHERE key LIKE 'cover:%' AND deleted_at IS NULL"
        ),
        1
    );
}

#[test]
fn native_stamps_follow_a_frontier_from_the_future() {
    let lib = library();
    let future = 4_102_444_800_000_i64;
    {
        let conn = lib.db.0.lock().unwrap();
        let device: String = conn
            .query_row("SELECT device_id FROM local_device WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        conn.execute(
            "INSERT INTO domain_events (id, type, schema_version, hlc_wall_ms, hlc_counter, hlc_device, payload_json, created_at)
             VALUES ('ahead', 'book.starred', 1, ?1, 4, ?2, '{}', 'now')",
            params![future, device],
        )
        .unwrap();
    }
    let path = source(&lib, "later.txt", PROSE);
    let ImportBookOutcome::Imported { events, .. } =
        import(&lib, &request("later.txt"), &path).unwrap()
    else {
        panic!("expected an import");
    };
    let stamps: Vec<_> = events
        .iter()
        .map(|event| (event.hlc.wall_ms, event.hlc.counter))
        .collect();
    assert_eq!(stamps, [(future, 5), (future, 6), (future, 7)]);
}

#[test]
fn a_book_already_in_the_library_is_extracted_again_from_its_own_file() {
    let lib = library();
    let bytes = epub_with_a_cover(&lib);
    let extract = |book_id: &str| extract_file_metadata(&lib.db, lib.dir.path(), book_id).unwrap();
    let add = |name: &str, bytes: &[u8]| {
        let req = request(name);
        import(&lib, &req, &source(&lib, name, bytes)).unwrap();
        req.book_id
    };
    let events = || count(&lib, "SELECT COUNT(*) FROM domain_events");

    let epub = add("left-hand.epub", &bytes);
    let text = add("two-cities.txt", PROSE);
    let comic = add("comic.cbr", b"Rar!\x1a\x07\x00 not really a rar archive");
    // The import refuses a file that is not what its name says, so these two
    // come by their format afterwards.
    let relabelled = |name: &str, format: &str| {
        let id = add(name, name.as_bytes());
        let conn = lib.db.0.lock().unwrap();
        conn.execute("UPDATE books SET format = ?2 WHERE id = ?1", [&id, format])
            .unwrap();
        id
    };
    let pdf = relabelled("report.txt", "pdf");
    let broken = relabelled("broken.txt", "epub");
    let before = events();

    let FileMetadataOutcome::Native { fields, version } = extract(&epub) else {
        panic!("the native extractor reads an EPUB");
    };
    assert_eq!(fields["authors"], serde_json::json!(["Ursula K. Le Guin"]));
    assert_eq!(
        version,
        crate::storage::book_metadata::METADATA_EXTRACTOR_VERSION
    );
    // A format that carries no metadata is settled, with nothing found.
    assert_eq!(
        extract(&text),
        FileMetadataOutcome::Native {
            fields: serde_json::Map::new(),
            version,
        }
    );
    for engine in [&comic, &broken, &pdf] {
        assert_eq!(extract(engine), FileMetadataOutcome::Engine);
    }
    assert_eq!(extract("no-such-book"), FileMetadataOutcome::Unavailable);
    // A book known here whose file another device still holds.
    lib.db
        .0
        .lock()
        .unwrap()
        .execute(
            "DELETE FROM blob_objects WHERE key = 'bookfile:' || ?1",
            [&epub],
        )
        .unwrap();
    assert_eq!(extract(&epub), FileMetadataOutcome::Unavailable);
    assert_eq!(events(), before, "extracting records nothing by itself");
}
