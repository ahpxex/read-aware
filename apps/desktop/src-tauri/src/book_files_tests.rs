//! A book's file as the reader reads it: the directory and documents the
//! engine asks for (`book_archive.rs`, `palm_book.rs`) and the
//! `rablob://localhost/{book,palm}/…` resources a page loads.
use super::{OpenBooks, IDLE, OPEN_BOOKS};
use crate::error::CommandError;
use crate::test_shell::{archive, epub, Shell};
use serde_json::{json, Value};

/// A MOBI file: a Palm database holding these records.
fn palm_database(records: &[&[u8]]) -> Vec<u8> {
    let mut file = vec![0; 78];
    file[60..68].copy_from_slice(b"BOOKMOBI");
    file[76..78].copy_from_slice(&(records.len() as u16).to_be_bytes());
    let mut offset = (file.len() + records.len() * 8) as u32;
    for record in records {
        file.extend_from_slice(&offset.to_be_bytes());
        file.extend_from_slice(&[0; 4]);
        offset += record.len() as u32;
    }
    file.extend(records.concat());
    file
}

/// Record 0 of an uncompressed text book, then text, an index and an image.
fn mobi() -> Vec<u8> {
    let mut head = vec![0, 1, 0, 0, 0, 0, 0, 10, 0, 2, 16, 0, 0, 0, 0, 0];
    head.extend_from_slice(b"TEXt");
    palm_database(&[&head, b"Hello", b"World", b"INDX.", b"GIF89a....", b"OP"])
}

/// Replace the book's file, as sync or a repaired import does.
fn replace_file(shell: &Shell, book: &str, bytes: &[u8]) {
    let data_dir = shell.data_dir();
    shell
        .db(|conn| {
            crate::storage::put_blob_inner(
                conn,
                &data_dir,
                &format!("bookfile:{book}"),
                None,
                bytes,
            )
        })
        .unwrap();
}

fn status(shell: &Shell, path: &str) -> u16 {
    shell.get(path).status().as_u16()
}

/// `(content version, its hash alone)` of an opened book.
fn revision(opened: &Value) -> (String, String) {
    let version = opened["contentVersion"].as_str().unwrap().to_owned();
    let hash = version.strip_prefix("sha256:").unwrap().to_owned();
    (version, hash)
}

#[test]
fn an_archives_directory_documents_and_resources_are_read_where_the_file_is() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let opened = shell
        .call("book_archive_open", json!({ "bookId": book }))
        .unwrap();
    let names: Vec<_> = opened["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap())
        .collect();
    assert_eq!(names[0], "mimetype");
    assert!(names.contains(&"OPS/images/cover art.png"), "{names:?}");
    let (version, hash) = revision(&opened);

    let texts = |version: &str, names: &[&str]| {
        shell.call(
            "book_archive_texts",
            json!({ "bookId": book, "contentVersion": version, "names": names }),
        )
    };
    assert_eq!(
        texts(&version, &["OPS/page.xhtml", "OPS/none.xhtml"]).unwrap(),
        json!(["<html><body>Hello</body></html>", null])
    );
    // A page of another file must never read this one.
    for stale in [hash.as_str(), "sha256:0000", ""] {
        assert_eq!(
            texts(stale, &["mimetype"]).unwrap_err().code,
            "reader/stale-location"
        );
    }

    // A document of the book is data to the engine, never a page.
    let page = shell.get(&format!("book/{book}/{hash}/OPS/page.xhtml"));
    assert_eq!(page.body(), b"<html><body>Hello</body></html>");
    assert_eq!(page.headers()["content-type"], "application/octet-stream");
    for missing in [
        "book".to_owned(),
        format!("book/{book}"),
        format!("book/{book}/{hash}"),
        format!("book/{book}/{hash}/OPS/none.png"),
        format!("book/{book}/{hash}/%ff"),
        format!("book/{book}/{}/mimetype", "0".repeat(64)),
        format!("book/unknown-book/{hash}/mimetype"),
        format!("book/a%20b/{hash}/mimetype"),
        // Another reader's route over the same book.
        format!("palm/{book}/{hash}/records/9-9x"),
    ] {
        let status = status(&shell, &missing);
        assert!(matches!(status, 404 | 422), "{missing}: {status}");
    }
    assert_eq!(status(&shell, &format!("book/{book}/{hash}/none")), 404);
}

#[test]
fn a_replaced_file_is_another_book_to_every_reader() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("First"));
    let open = || {
        shell
            .call("book_archive_open", json!({ "bookId": book }))
            .unwrap()
    };
    let (first, first_hash) = revision(&open());
    let page = format!("book/{book}/{first_hash}/mimetype");
    assert_eq!(status(&shell, &page), 200);

    replace_file(&shell, &book, &epub("Second"));
    // The page still open keeps reading the content its address names.
    assert_eq!(status(&shell, &page), 200);
    let (second, second_hash) = revision(&open());
    assert_ne!(second, first);
    // Its reader is gone now, and the new file is not what it asked for.
    assert_eq!(status(&shell, &page), 404);
    assert_eq!(
        shell.refused(
            "book_archive_texts",
            json!({ "bookId": book, "contentVersion": first, "names": ["mimetype"] })
        ),
        "reader/stale-location"
    );
    assert_eq!(
        status(&shell, &format!("book/{book}/{second_hash}/mimetype")),
        200
    );
}

#[test]
fn a_book_whose_file_is_not_here_opens_as_nothing() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let opened = shell
        .call("book_archive_open", json!({ "bookId": "unknown" }))
        .unwrap();
    assert_eq!(opened, Value::Null);
    assert_eq!(
        shell
            .call("book_records_open", json!({ "bookId": "unknown" }))
            .unwrap(),
        Value::Null
    );
    for command in ["book_archive_open", "book_records_open"] {
        for id in ["", "../../secret.key", "a b"] {
            assert_eq!(
                shell.refused(command, json!({ "bookId": id })),
                "library/content-unavailable"
            );
        }
    }
    shell
        .call("delete_blob", json!({ "key": format!("bookfile:{book}") }))
        .unwrap();
    assert_eq!(
        shell.refused(
            "book_archive_texts",
            json!({ "bookId": book, "contentVersion": "sha256:00", "names": ["mimetype"] })
        ),
        "library/content-unavailable"
    );
}

#[test]
fn a_damaged_book_is_told_from_a_missing_one() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let good = archive(&[
        ("mimetype", b"application/epub+zip"),
        ("a.txt", &[b'a'; 4096]),
    ]);
    // The deflated entry's bytes no longer inflate.
    let mut damaged = good.clone();
    let at = good.windows(5).position(|part| part == b"a.txt").unwrap() + 5;
    damaged[at..at + 6].fill(0xff);
    replace_file(&shell, &book, &damaged);
    let (_, hash) = revision(
        &shell
            .call("book_archive_open", json!({ "bookId": book }))
            .unwrap(),
    );
    assert_eq!(status(&shell, &format!("book/{book}/{hash}/a.txt")), 422);

    let sha = |bytes: &[u8]| {
        use sha2::Digest;
        format!("{:x}", sha2::Sha256::digest(bytes))
    };
    replace_file(&shell, &book, b"no archive at all");
    let hash = sha(b"no archive at all");
    assert_eq!(status(&shell, &format!("book/{book}/{hash}/a.txt")), 422);
    assert_eq!(
        status(&shell, &format!("palm/{book}/{hash}/records/0-0")),
        422
    );
    for command in ["book_archive_open", "book_records_open"] {
        assert_eq!(
            shell.refused(command, json!({ "bookId": book })),
            "book/parse-failed"
        );
    }
}

#[test]
fn a_palm_database_serves_its_records_text_and_images() {
    use base64::Engine as _;
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    replace_file(&shell, &book, &mobi());
    let opened = shell
        .call("book_records_open", json!({ "bookId": book }))
        .unwrap();
    assert_eq!(opened["lengths"], json!([20, 5, 5, 5, 10, 2]));
    assert_eq!(opened["magics"], json!(["", "", "", "INDX", "GIF8", ""]));
    let head = base64::engine::general_purpose::STANDARD
        .decode(opened["head"].as_str().unwrap())
        .unwrap();
    assert_eq!(&head[16..], b"TEXt");
    let (_, hash) = revision(&opened);
    let get = |rest: &str| shell.get(&format!("palm/{book}/{hash}/{rest}"));
    let framed = |parts: &[&[u8]]| {
        read_aware_store::palm_book::frame(&parts.iter().map(|p| p.to_vec()).collect::<Vec<_>>())
    };

    let records = get("records/3-5");
    assert_eq!(records.body(), &framed(&[b"INDX.", b"GIF89a....", b"OP"]));
    assert_eq!(
        records.headers()["content-type"],
        "application/octet-stream"
    );
    let text = get("text/1-2?c=1&t=0&h=0&n=0");
    assert_eq!(text.body(), &framed(&[b"Hello", b"World"]));
    let picture = get("resource/4");
    assert_eq!(picture.body(), b"GIF89a....");
    assert_eq!(picture.headers()["content-type"], "image/gif");

    for bad in [
        "records/1",
        "records/a-b",
        "records/1-",
        "text/1-2",
        "text/1-2?c=1&t=0&h=0&x=0",
        "text/1-2?c=one",
        "resource/x",
        "resource/-1",
        "other/1",
        "records",
    ] {
        assert_eq!(get(bad).status(), 404, "{bad}");
    }
    // Records the file does not have, and a text it cannot decode.
    for damaged in [
        "records/2-1",
        "records/0-6",
        "resource/6",
        "text/1-2?c=9&t=0&h=0&n=0",
    ] {
        assert_eq!(get(damaged).status(), 422, "{damaged}");
    }
    assert_eq!(
        status(
            &shell,
            &format!("palm/{book}/{}/records/0-0", "0".repeat(64))
        ),
        404
    );
}

/// The reader and its standby hold a few books open; reading one more closes
/// the least recently used, which then opens again.
#[test]
fn only_the_books_in_use_stay_open() {
    let shell = Shell::new();
    let books: Vec<(String, String)> = (0..=OPEN_BOOKS)
        .map(|index| {
            let id = shell.import(&format!("{index}.epub"), &epub(&format!("Book {index}")));
            let opened = shell
                .call("book_archive_open", json!({ "bookId": id }))
                .unwrap();
            (id, revision(&opened).1)
        })
        .collect();
    let held = || -> Vec<String> {
        let archives = tauri::Manager::state::<crate::book_archive::BookArchives>(shell.app());
        let state = archives.0.lock().unwrap();
        state
            .books
            .iter()
            .map(|open| open.book_id.clone())
            .collect()
    };
    let ids: Vec<String> = books.iter().map(|(id, _)| id.clone()).collect();
    assert_eq!(held(), ids[1..]);
    // Using one makes it the last to go.
    let (id, hash) = &books[1];
    assert_eq!(status(&shell, &format!("book/{id}/{hash}/mimetype")), 200);
    let (id, hash) = &books[0];
    assert_eq!(status(&shell, &format!("book/{id}/{hash}/mimetype")), 200);
    assert_eq!(held(), [&ids[3], &ids[1], &ids[0]].map(String::clone));
}

/// Books may be on a drive the reader ejects once done with them.
#[test]
fn a_file_no_longer_read_is_closed_and_opens_again_for_the_page_still_showing() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let opened = shell
        .call("book_archive_open", json!({ "bookId": book }))
        .unwrap();
    let (_, hash) = revision(&opened);
    let page = format!("book/{book}/{hash}/mimetype");
    let is_open = || {
        let archives = tauri::Manager::state::<crate::book_archive::BookArchives>(shell.app());
        let state = archives.0.lock().unwrap();
        state.books.iter().any(|open| open.reader.is_some())
    };
    let closes = || {
        let deadline = std::time::Instant::now() + IDLE * 10;
        while is_open() {
            assert!(std::time::Instant::now() < deadline, "the file stays open");
            std::thread::sleep(IDLE / 10);
        }
    };
    assert!(is_open());
    closes();
    // The page asks for more, while the database is busy with something else.
    let served = shell.db(|_| status(&shell, &page));
    assert_eq!(served, 200);
    assert!(is_open());
    closes();
    // Replaced meanwhile, the address names a file that is gone.
    replace_file(&shell, &book, &epub("Another"));
    assert_eq!(status(&shell, &page), 404);
}

/// A file open on a drive that was pulled out and plugged in again fails
/// every read, while the file itself is fine.
#[test]
fn a_reader_whose_drive_came_back_is_opened_again() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let books = OpenBooks::<u32>::default();
    let opened = std::cell::Cell::new(0);
    let drive_lost_with = std::cell::Cell::new(0);
    let read = || {
        books.read(
            shell.app(),
            &book,
            None,
            |_| {
                opened.set(opened.get() + 1);
                Ok(opened.get())
            },
            |reader, _| {
                if *reader <= drive_lost_with.get() {
                    return Err(CommandError::internal("device not configured"));
                }
                Ok(*reader)
            },
        )
    };
    assert_eq!(read().unwrap(), Some(1));
    assert_eq!(read().unwrap(), Some(1));
    drive_lost_with.set(1);
    assert_eq!(read().unwrap(), Some(2));
    // One that cannot be read when just opened is not tried forever.
    drive_lost_with.set(9);
    assert!(read().is_err());
    assert_eq!(opened.get(), 3);
    assert!(read().is_err());
    assert_eq!(opened.get(), 4);
}
