use super::*;
use crate::import::{import_book, ImportBookOutcome, ImportBookRequest, ImportIntent, StageFrom};
use crate::storage::{init_db, StoreLock, Wait};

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

/// Import `bytes` as `file_name`; the book's id.
fn import(lib: &Library, file_name: &str, bytes: &[u8]) -> String {
    let path = lib.dir.path().join("picked").join(file_name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    let request = ImportBookRequest {
        book_id: uuid::Uuid::new_v4().to_string(),
        file_name: file_name.to_owned(),
        mime_type: None,
        source_path: None,
        origin: None,
        dedupe_by_name: false,
    };
    match import_book(
        &lib.db,
        lib.dir.path(),
        "owner",
        &request,
        StageFrom::File(&path),
        ImportIntent::Record,
    )
    .unwrap()
    {
        ImportBookOutcome::Imported { book, .. } => book.id,
        ImportBookOutcome::Duplicate { .. } => panic!("expected an import"),
    }
}

#[test]
fn names_are_title_and_author_with_the_imported_extension() {
    assert_eq!(
        export_file_name("Dune", "Frank Herbert", "dune_retail.EPUB", "epub"),
        "Dune - Frank Herbert.EPUB"
    );
    assert_eq!(
        export_file_name("Мастер", "Булгаков", "x.fb2.zip", "fb2"),
        "Мастер - Булгаков.fb2.zip"
    );
    // The import placeholder author is not part of the name.
    assert_eq!(
        export_file_name("Notes", "Unknown author", "notes.txt", "txt"),
        "Notes.txt"
    );
    assert_eq!(
        export_file_name("Notes", "  ", "notes.txt", "txt"),
        "Notes.txt"
    );
}

#[test]
fn a_missing_extension_comes_from_the_format_and_a_missing_title_from_the_file() {
    // Android picks can arrive without an extension.
    assert_eq!(
        export_file_name("三体", "刘慈欣", "document", "epub"),
        "三体 - 刘慈欣.epub"
    );
    assert_eq!(
        export_file_name("", "", "my scan.pdf", "pdf"),
        "my scan.pdf"
    );
    assert_eq!(export_file_name("", "", "", "unknown"), "book");
    // A multi-byte character where an extension would start is just a name.
    assert_eq!(export_file_name("", "", "阎明", "pdf"), "阎明.pdf");
    assert_eq!(
        export_file_name("", "", "史铁生.mobi", "mobi"),
        "史铁生.mobi"
    );
}

#[test]
fn names_are_safe_on_every_platform() {
    assert_eq!(
        export_file_name("Dune: Messiah / Part 1?", "A\\B", "d.epub", "epub"),
        "Dune_ Messiah _ Part 1_ - A_B.epub"
    );
    // Control characters (an ANSI escape) vanish; whitespace collapses.
    assert_eq!(
        export_file_name("Evil\u{1b}[31m\n  Title", "", "e.txt", "txt"),
        "Evil[31m Title.txt"
    );
    // No hidden files, no trailing dots, no Windows device names.
    assert_eq!(
        export_file_name("..hidden.", "", "h.txt", "txt"),
        "hidden.txt"
    );
    assert_eq!(export_file_name("CON", "", "c.txt", "txt"), "CON_.txt");
    assert_eq!(export_file_name("com1", "", "c.txt", "txt"), "com1_.txt");
    // Long names stay under 255 bytes, cut on a character boundary.
    let name = export_file_name(&"书".repeat(200), "", "long.epub", "epub");
    assert!(name.len() <= 255, "{} bytes", name.len());
    assert!(name.ends_with(".epub"));
    // A long title is cut before the author, never the author with it.
    let name = export_file_name(
        &"卡拉马佐夫兄弟".repeat(20),
        "陀思妥耶夫斯基",
        "k.epub",
        "epub",
    );
    assert!(name.len() <= 255, "{} bytes", name.len());
    assert!(name.ends_with(" - 陀思妥耶夫斯基.epub"), "{name}");
    // …and an absurdly long author leaves the title room too.
    let name = export_file_name("Title", &"Author ".repeat(60), "t.epub", "epub");
    assert!(name.starts_with("Title - Author"), "{name}");
    assert!(name.len() <= 255, "{} bytes", name.len());
}

#[test]
fn creating_never_replaces_an_existing_file_in_any_case() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("Dune.epub"), b"mine").unwrap();
    let (_, second) = create_unique(dir.path(), "Dune.epub").unwrap();
    let (_, third) = create_unique(dir.path(), "Dune.epub").unwrap();
    assert_eq!(second.file_name().unwrap(), "Dune (2).epub");
    assert_eq!(third.file_name().unwrap(), "Dune (3).epub");
    assert_eq!(
        std::fs::read(dir.path().join("Dune.epub")).unwrap(),
        b"mine"
    );
    let (_, compound) = create_unique(dir.path(), "x.fb2.zip").unwrap();
    let (_, compound_again) = create_unique(dir.path(), "x.fb2.zip").unwrap();
    assert_eq!(compound.file_name().unwrap(), "x.fb2.zip");
    assert_eq!(compound_again.file_name().unwrap(), "x (2).fb2.zip");
}

#[test]
fn exports_are_the_imported_bytes_and_report_each_book() {
    let lib = library();
    let bytes = b"It was the best of times, it was the worst of times.\n";
    let other = b"It was the age of wisdom, it was the age of foolishness.\n";
    // Two books whose titles and authors agree: their exports need two names.
    let first = import(&lib, "a tale of two cities - charles dickens.txt", bytes);
    let twin = import(&lib, "a tale of two cities - charles dickens.text", other);
    let out = tempfile::tempdir().unwrap();
    let ids = vec![first.clone(), twin, "no-such-book".to_owned()];
    let results = export_books_to_dir(&lib.db, lib.dir.path(), &ids, out.path());

    let mut written = Vec::new();
    for (result, expected) in results[..2].iter().zip([&bytes[..], &other[..]]) {
        let BookExport::Exported {
            path, file_name, ..
        } = result
        else {
            panic!("expected an export, got {result:?}");
        };
        let path = path.as_ref().unwrap();
        assert_eq!(std::fs::read(path).unwrap(), expected);
        written.push(file_name.clone());
    }
    assert_eq!(written[0], "A Tale Of Two Cities - Charles Dickens.txt");
    assert_ne!(written[0], written[1], "two copies never share a name");
    assert!(matches!(
        &results[2],
        BookExport::Failed { code, .. } if code == CODE_BOOK_NOT_FOUND
    ));

    let original = {
        let conn = lib.db.0.lock().unwrap();
        book_original(&conn, lib.dir.path(), &first)
            .unwrap()
            .unwrap()
    };
    let (hash, _) = crate::import::hash_file(out.path().join(&written[0]).as_path()).unwrap();
    assert_eq!(Some(hash), original.sha256);
    assert_eq!(original.byte_size, bytes.len() as u64);
}

#[test]
fn a_book_whose_file_is_not_here_is_unavailable() {
    let lib = library();
    let id = import(&lib, "gone.txt", b"bytes that will be removed\n");
    let path = {
        let conn = lib.db.0.lock().unwrap();
        book_original(&conn, lib.dir.path(), &id)
            .unwrap()
            .unwrap()
            .path
    };
    std::fs::remove_file(path).unwrap();
    let out = tempfile::tempdir().unwrap();
    let results = export_books_to_dir(&lib.db, lib.dir.path(), &[id], out.path());
    assert!(matches!(&results[0], BookExport::Unavailable { .. }));
    assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 0);
}

#[test]
fn staging_links_the_blob_under_unique_names() {
    let lib = library();
    let bytes = b"Call me Ishmael.\n";
    let id = import(&lib, "moby dick - herman melville.txt", bytes);
    let original = {
        let conn = lib.db.0.lock().unwrap();
        book_original(&conn, lib.dir.path(), &id).unwrap().unwrap()
    };
    let stage = tempfile::tempdir_in(lib.dir.path()).unwrap();
    let first = stage_into_dir(&original, stage.path()).unwrap();
    let second = stage_into_dir(&original, stage.path()).unwrap();
    assert_eq!(first, "Moby Dick - Herman Melville.txt");
    assert_eq!(second, "Moby Dick - Herman Melville (2).txt");
    assert_eq!(std::fs::read(stage.path().join(&second)).unwrap(), bytes);
    // Removing the stage leaves the library's file in place.
    drop(stage);
    assert_eq!(std::fs::read(&original.path).unwrap(), bytes);
}

/// Unix file names are bytes; a folder whose name is not Unicode must not cost
/// the report of what was exported into it.
#[cfg(unix)]
#[test]
fn a_folder_name_that_is_not_text_still_reports_the_export() {
    use std::os::unix::ffi::OsStrExt;
    let path = Path::new(std::ffi::OsStr::from_bytes(b"/out\xff/Emma.txt")).to_path_buf();
    let exported = |path| {
        serde_json::to_value(BookExport::Exported {
            book_id: "b1".into(),
            file_name: "Emma.txt".into(),
            path,
        })
        .unwrap()
    };
    assert_eq!(exported(Some(path))["path"], "/out\u{fffd}/Emma.txt");
    assert!(exported(None).get("path").is_none());
}
