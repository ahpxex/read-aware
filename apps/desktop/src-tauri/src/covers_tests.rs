use super::MAX_PICKED_COVER_BYTES;
use super::MAX_PROVIDED_COVER_BYTES;
use crate::test_shell::{epub, image, Carrier, Shell, CARRIERS};
use image::ImageFormat;
use serde_json::{json, Value};

const INVALID: &str = "library/invalid-cover";

/// A bitmap that is `size` bytes long and needs its last one: the header says
/// where the pixels start, and what lies before them is padding.
fn bitmap(size: usize) -> Vec<u8> {
    let small = image(ImageFormat::Bmp);
    let offset = u32::from_le_bytes(small[10..14].try_into().unwrap()) as usize;
    let mut bytes = small[..offset].to_vec();
    bytes[10..14].copy_from_slice(&((offset + size - small.len()) as u32).to_le_bytes());
    bytes.resize(offset + size - small.len(), 0);
    bytes.extend(&small[offset..]);
    bytes
}

/// What the shelf shows for the book: its media type and bytes.
fn shown(shell: &Shell, book: &str) -> Option<(String, Vec<u8>)> {
    let response = shell.get(&format!("cover/{book}?v=1"));
    match response.status().as_u16() {
        200 => {
            let mime = response.headers()["content-type"].to_str().unwrap();
            Some((mime.to_owned(), response.body().clone()))
        }
        404 => None,
        status => panic!("a cover answered {status}"),
    }
}

fn event_types(change: &Value) -> Vec<&str> {
    change["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event["type"].as_str().unwrap())
        .collect()
}

#[test]
fn the_reader_picks_a_cover_and_goes_back_to_the_books_own() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let own = shown(&shell, &book).expect("the EPUB's own cover");
    assert_eq!(own.0, "image/png");

    let picked = image(ImageFormat::Jpeg);
    let path = shell.user_file("picked.bin", &picked);
    let change = shell
        .call(
            "library_choose_cover",
            json!({ "bookId": book, "path": path }),
        )
        .unwrap();
    // Typed by its bytes, whatever the file was called.
    assert_eq!(event_types(&change), ["book.coverChosen"]);
    assert_eq!(
        shown(&shell, &book),
        Some(("image/jpeg".to_owned(), picked))
    );
    assert!(path.is_file(), "the user's file stays where it was");

    let reset = json!({ "bookId": book });
    let change = shell.call("library_reset_cover", reset.clone()).unwrap();
    assert_eq!(event_types(&change), ["book.coverChosen"]);
    assert_eq!(shown(&shell, &book), Some(own));
    // Nothing left to go back from.
    let change = shell.call("library_reset_cover", reset).unwrap();
    assert!(event_types(&change).is_empty());
}

#[test]
fn a_picked_file_that_is_no_usable_image_changes_nothing() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let own = shown(&shell, &book);
    let events = || {
        shell.db(|conn| {
            conn.query_row("SELECT COUNT(*) FROM domain_events", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap()
        })
    };
    let before = events();
    let choose = |path: &std::path::Path| {
        shell.refused(
            "library_choose_cover",
            json!({ "bookId": book, "path": path }),
        )
    };
    let text = shell.user_file("notes.txt", b"not an image at all");
    assert_eq!(choose(&text), INVALID);
    // Starts like a PNG and is none.
    let broken = shell.user_file("broken.png", b"\x89PNG\r\n\x1a\nbroken");
    assert_eq!(choose(&broken), INVALID);
    // Over the limit, refused by its size alone: a sparse file.
    let huge = shell.user_file("huge.png", b"\x89PNG\r\n\x1a\n");
    std::fs::File::options()
        .write(true)
        .open(&huge)
        .unwrap()
        .set_len(MAX_PICKED_COVER_BYTES + 1)
        .unwrap();
    assert_eq!(choose(&huge), INVALID);
    assert_eq!(choose(&shell.user_dir().join("gone.png")), "fs/not-found");
    let real = shell.user_file("real.png", &image(ImageFormat::Png));
    assert_eq!(
        shell.refused(
            "library_choose_cover",
            json!({ "bookId": "no-such-book", "path": real })
        ),
        "library/book-not-found"
    );
    assert_eq!(events(), before);
    assert_eq!(shown(&shell, &book), own);
    // The largest file allowed is read to its last byte.
    let largest = shell.user_file("largest.bmp", &bitmap(MAX_PICKED_COVER_BYTES as usize));
    shell
        .call(
            "library_choose_cover",
            json!({ "bookId": book, "path": largest }),
        )
        .unwrap();
    assert_ne!(shown(&shell, &book), own);
}

#[test]
fn a_plugin_chooses_a_cover_only_from_a_sealed_resource() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let resource = shell.call("resource_create", json!({})).unwrap()["id"].clone();
    let choose = json!({ "bookId": book, "resourceId": resource, "origin": "plugin:covers" });
    let bytes = image(ImageFormat::Jpeg);
    shell
        .send(
            Carrier::Desktop,
            "resource_append",
            &[
                ("x-resource-id", resource.as_str().unwrap()),
                ("x-resource-offset", "0"),
            ],
            &bytes,
        )
        .unwrap();
    assert_eq!(
        shell.refused("library_choose_cover_resource", choose.clone()),
        "ui/invalid-target"
    );
    shell
        .call("resource_commit", json!({ "id": resource }))
        .unwrap();
    let change = shell.call("library_choose_cover_resource", choose).unwrap();
    assert_eq!(change["events"][0]["origin"], "plugin:covers");
    assert_eq!(shown(&shell, &book).unwrap().1, bytes);
}

#[test]
fn a_providers_cover_shows_until_it_finds_none() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let book = shell.import("bare.txt", b"A book without a cover of its own.");
        assert_eq!(shown(&shell, &book), None);
        let provide = |provider: &str, bytes: &[u8]| {
            shell.send(
                carrier,
                "library_provide_cover",
                &[("x-book-id", book.as_str()), ("x-provider-id", provider)],
                bytes,
            )
        };
        let bytes = image(ImageFormat::Jpeg);
        let change = provide("open-library", &bytes).unwrap();
        // The host names the origin; a provider cannot claim another.
        assert_eq!(change["events"][0]["origin"], "plugin:open-library");
        assert_eq!(shown(&shell, &book).unwrap().1, bytes);
        for refused in [
            &b"<svg xmlns='http://www.w3.org/2000/svg'/>"[..],
            b"an error page",
        ] {
            assert_eq!(provide("open-library", refused).unwrap_err().code, INVALID);
        }
        assert_eq!(
            provide("../escape", &bytes).unwrap_err().code,
            "plugin/invalid-argument"
        );
        assert_eq!(shown(&shell, &book).unwrap().1, bytes);
        provide("open-library", b"").unwrap();
        assert_eq!(shown(&shell, &book), None, "{carrier:?}");
    }
    let shell = Shell::new();
    let send = |headers: &[(&str, &str)], bytes: &[u8]| {
        shell
            .send(Carrier::Desktop, "library_provide_cover", headers, bytes)
            .unwrap_err()
    };
    assert!(send(&[("x-provider-id", "p")], b"")
        .message
        .contains("x-book-id"));
    assert!(send(&[("x-book-id", "b")], b"")
        .message
        .contains("x-provider-id"));
    let book = shell.import("bare.txt", b"A book without a cover of its own.");
    shell
        .send(
            Carrier::Desktop,
            "library_provide_cover",
            &[("x-book-id", &book), ("x-provider-id", "p")],
            &bitmap(MAX_PROVIDED_COVER_BYTES as usize),
        )
        .unwrap();
    assert!(shown(&shell, &book).is_some());
    let over = vec![0; MAX_PROVIDED_COVER_BYTES as usize + 1];
    let failure = send(&[("x-book-id", "b"), ("x-provider-id", "p")], &over);
    assert_eq!(failure.code, INVALID);
    assert!(failure.message.contains("the limit is"), "{failure:?}");
}

#[test]
fn the_engines_cover_is_stored_only_when_it_is_an_image() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let book = shell.import("bare.txt", b"No cover here.");
        let headers = [("x-book-id", book.as_str()), ("x-blob-mime", "image/png")];
        let bytes = image(ImageFormat::Png);
        let stored = shell
            .send(carrier, "library_put_cover", &headers, &bytes)
            .unwrap();
        assert_eq!(stored["coverBlobKey"], format!("cover:{book}"));
        let kept = shell
            .bytes("get_blob", json!({ "key": stored["coverBlobKey"] }))
            .unwrap();
        assert_eq!(kept, bytes);
        // The caller then records that there is no cover.
        let none = shell
            .send(carrier, "library_put_cover", &headers, b"nothing usable")
            .unwrap();
        assert_eq!(none, Value::Null);
        let missing = shell.send(carrier, "library_put_cover", &[], &bytes);
        assert!(missing.unwrap_err().message.contains("x-book-id"));
    }
}

#[test]
fn a_cover_missing_on_this_device_is_taken_from_the_book_again() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let own = shown(&shell, &book);
    let restore = || {
        shell
            .call("library_restore_local_cover", json!({ "bookId": book }))
            .unwrap()
    };
    assert_eq!(restore(), "unavailable", "the cover is here already");
    shell
        .call("delete_blob", json!({ "key": format!("cover:{book}") }))
        .unwrap();
    assert_eq!(shown(&shell, &book), None);
    let backlog = shell.call("library_cover_backlog", json!({})).unwrap();
    assert_eq!(backlog.as_array().unwrap().len(), 1, "{backlog}");
    assert_eq!(restore(), "restored");
    assert_eq!(shown(&shell, &book), own);

    // Without the book's file there is nothing to take it from.
    for key in ["cover", "bookfile"] {
        shell
            .call("delete_blob", json!({ "key": format!("{key}:{book}") }))
            .unwrap();
    }
    assert_eq!(restore(), "unavailable");
}

/// Covers and fonts come from untrusted files as a book's resources do: a
/// response is what it says it is, and inert if anything opens it as a
/// document. An SVG cover is one, and may carry scripts.
#[test]
fn every_resource_is_served_as_inert_typed_bytes() {
    let shell = Shell::new();
    let book = shell.import("shelf.epub", &epub("Shelf"));
    let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    let path = shell.user_file("cover.svg", svg);
    shell
        .call(
            "library_choose_cover",
            json!({ "bookId": book, "path": path }),
        )
        .unwrap();
    let font = include_bytes!("../../../../crates/store/tests/upgrade/books/garamond.woff2");
    let staged = shell
        .call(
            "font_import_stage",
            json!({ "path": shell.user_file("garamond.woff2", font) }),
        )
        .unwrap();
    let opened = shell
        .call("book_archive_open", json!({ "bookId": book }))
        .unwrap();
    let revision = opened["contentVersion"].as_str().unwrap()["sha256:".len()..].to_owned();
    for (path, mime) in [
        (format!("cover/{book}"), "image/svg+xml"),
        (
            format!("font/{}", staged["fontId"].as_str().unwrap()),
            "font/woff2",
        ),
        (
            format!("book/{book}/{revision}/OPS/images/cover%20art.png"),
            "image/png",
        ),
    ] {
        let response = shell.get(&path);
        assert_eq!(response.status(), 200, "{path}");
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .map(|value| value.to_str().unwrap())
        };
        assert_eq!(header("content-type"), Some(mime), "{path}");
        assert_eq!(header("access-control-allow-origin"), Some("*"), "{path}");
        assert_eq!(header("x-content-type-options"), Some("nosniff"), "{path}");
        assert_eq!(
            header("content-security-policy"),
            Some(read_aware_store::book_archive::RESOURCE_CONTENT_POLICY),
            "{path}"
        );
        // The URL names the content.
        assert_eq!(
            header("cache-control"),
            Some("public, max-age=31536000, immutable"),
            "{path}"
        );
    }
}

#[test]
fn an_address_that_names_nothing_is_not_found_and_not_cached() {
    let shell = Shell::new();
    let bare = shell.import("bare.txt", b"No cover here.");
    let unknown = "0".repeat(64);
    for path in [
        "",
        "cover/",
        "cover/no-such-book",
        "cover/a%2Fb",
        "cover/../secret.key",
        "font/",
        "font/abc",
        &format!("font/{unknown}"),
        &format!("font/{}", "g".repeat(64)),
        "read-aware.db",
        "other/thing",
        &format!("cover/{bare}"),
    ] {
        let response = shell.get(path);
        assert_eq!(response.status(), 404, "{path}");
        assert!(response.body().is_empty(), "{path}");
        assert!(!response.headers().contains_key("cache-control"), "{path}");
    }
}
