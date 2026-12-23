//! What the commands add to the stored text (`read_aware_store::book_text`
//! tests the text itself): when the library's context proofs are retired, and
//! searches that can be called off.
use super::*;
use crate::test_shell::Shell;
use serde_json::{json, Value};

/// How often a source of agent context changed.
fn clock(shell: &Shell) -> i64 {
    shell.db(|conn| {
        conn.query_row(
            "SELECT COALESCE(MAX(counter), 0) FROM context_bundle_source_clock",
            [],
            |row| row.get(0),
        )
        .unwrap()
    })
}

fn begin(shell: &Shell, version: &str) -> String {
    let begun = shell
        .call(
            "book_text_begin",
            json!({
                "bookId": "book", "contentVersion": version, "sectionCount": 1,
                "required": [0], "reset": false,
            }),
        )
        .unwrap();
    begun["run"]["generation"].as_str().unwrap().to_owned()
}

/// One section and the chapter cut from it, published.
fn publish(shell: &Shell, generation: &str, text: &str) {
    let chars = text.encode_utf16().count();
    shell
        .call(
            "book_text_put_pieces",
            json!({
                "bookId": "book", "generation": generation, "folds": [],
                "items": [{
                    "sectionIndex": 0, "part": 0, "text": text,
                    "done": {
                        "parts": 1, "chars": chars, "hasText": true,
                        "cuts": { "starts": [], "anchors": [] }, "layout": { "blocks": [0] },
                    },
                }],
            }),
        )
        .unwrap();
    shell
        .call(
            "book_text_put_chapters",
            json!({
                "bookId": "book", "generation": generation,
                "items": [{
                    "chapterIndex": 0, "part": 0, "text": text,
                    "done": {
                        "parts": 1, "chars": chars, "title": "One", "hrefs": ["one.xhtml"],
                        "sources": [{ "sectionIndex": 0, "start": 0, "end": 1, "at": 0 }],
                        "blocks": 1, "unit": "paragraph",
                        "layout": { "paragraphs": [0], "sentences": [0] },
                    },
                }],
            }),
        )
        .unwrap();
    shell
        .call(
            "book_text_finalize",
            json!({
                "bookId": "book", "generation": generation, "chapterCount": 1, "outline": null,
            }),
        )
        .unwrap();
}

fn search(shell: &Shell, generation: &str, id: Value) -> Result<Value, String> {
    shell
        .call(
            "book_text_search",
            json!({
                "bookId": "book", "generation": generation, "queries": ["capital"],
                "limit": 10, "through": null, "searchId": id,
            }),
        )
        .map_err(|failure| failure.code)
}

#[test]
fn published_text_that_is_replaced_or_removed_retires_what_was_read_from_it() {
    let shell = Shell::new();
    let state = || {
        shell
            .call("book_text_state", json!({ "bookId": "book" }))
            .unwrap()
    };
    assert_eq!(state(), Value::Null);
    let first = begin(&shell, "v1");
    assert_eq!(clock(&shell), 0, "nothing was readable yet");
    publish(&shell, &first, "On capital");
    assert_eq!(state()["finalized"], true);
    assert_eq!(clock(&shell), 1);

    // The same content again is the text already there.
    assert_eq!(begin(&shell, "v1"), first);
    assert_eq!(clock(&shell), 1);
    let hits = search(&shell, &first, Value::Null).unwrap();
    assert_eq!(hits[0]["chapterTitle"], "One");

    // Other content replaces it: at once, not when the rebuild completes.
    let second = begin(&shell, "v2");
    assert_ne!(second, first);
    assert_eq!(clock(&shell), 2);
    assert_eq!(
        search(&shell, &first, Value::Null).unwrap_err(),
        "reader/stale-location"
    );
    // An unfinished rebuild started over never was readable.
    begin(&shell, "v3");
    assert_eq!(clock(&shell), 2);

    shell
        .call("book_text_remove", json!({ "bookId": "book" }))
        .unwrap();
    assert_eq!(clock(&shell), 3);
    assert_eq!(
        search(&shell, &second, Value::Null).unwrap_err(),
        "reader/stale-location"
    );
    assert_eq!(state(), Value::Null);
}

#[test]
fn a_search_is_forgotten_when_it_ends_and_one_that_is_over_can_still_be_called_off() {
    let shell = Shell::new();
    let generation = begin(&shell, "v1");
    publish(&shell, &generation, "On capital");
    let running = || {
        let searches = shell.app().state::<Searches>();
        let running = searches.0.lock().unwrap();
        running.len()
    };
    assert_eq!(
        search(&shell, &generation, json!("one")).unwrap()[0]["chapterIndex"],
        0
    );
    assert_eq!(running(), 0);
    search(&shell, "another generation", json!("two")).unwrap_err();
    assert_eq!(running(), 0, "a failed search is over too");
    shell
        .call("book_text_cancel_search", json!({ "searchId": "one" }))
        .unwrap();

    // Calling one off reaches the search of that id and no other.
    let flags = ["mine", "other"].map(|id| {
        let flag = Arc::new(AtomicBool::new(false));
        let searches = shell.app().state::<Searches>();
        searches.0.lock().unwrap().insert(id.into(), flag.clone());
        flag
    });
    shell
        .call("book_text_cancel_search", json!({ "searchId": "mine" }))
        .unwrap();
    assert_eq!(
        flags.map(|flag| flag.load(Ordering::Relaxed)),
        [true, false]
    );
}

/// The shelf's own search: which version of each book is current comes from
/// the library, and of a plugin's book from the caller.
#[test]
fn the_shelf_is_searched_in_one_call_by_what_each_book_now_holds() {
    let shell = Shell::new();
    let generation = begin(&shell, "sha256:abc");
    publish(&shell, &generation, "On capital");
    shell.db(|conn| {
        conn.execute_batch(
            "INSERT INTO books(id,title,author,format,file_name,file_size,created_at,updated_at)
               VALUES ('book','T','A','epub','t.epub',1,'2026-01-01','2026-01-01'),
                      ('unread','T','A','epub','u.epub',1,'2026-01-02','2026-01-02');
             INSERT INTO blob_objects(key,kind,byte_size,sha256,storage_uri,sync_required,created_at)
               VALUES ('bookfile:book','book_source',1,'abc','blobs/a',1,'now'),
                      ('bookfile:unread','book_source',1,'def','blobs/b',1,'now');",
        )
        .unwrap()
    });
    let search = |ids: Value, versions: Value| {
        shell
            .call(
                "book_text_search_shelf",
                json!({
                    "bookIds": ids, "virtualVersions": versions,
                    "queries": ["capital"], "limit": 10, "searchId": "shelf",
                }),
            )
            .unwrap()
    };
    let found = search(Value::Null, json!({}));
    assert_eq!(found["hits"][0]["bookId"], "book");
    assert_eq!(found["hits"][0]["match"], "exact");
    assert_eq!(
        (&found["searched"], &found["withoutText"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(search(json!(["unread"]), json!({}))["hits"], json!([]));

    // Another file under the same book: the text is of the one before.
    shell.db(|conn| {
        conn.execute(
            "UPDATE blob_objects SET sha256='new' WHERE key='bookfile:book'",
            [],
        )
        .unwrap()
    });
    assert_eq!(search(Value::Null, json!({}))["withoutText"], 2);
    // A plugin's book has no file; the caller knows what it holds.
    shell.db(|conn| {
        conn.execute("DELETE FROM blob_objects WHERE key='bookfile:book'", [])
            .unwrap()
    });
    let found = search(json!(["book"]), json!({ "book": "sha256:abc" }));
    assert_eq!(found["searched"], 1);
    assert_eq!(shell.app().state::<Searches>().0.lock().unwrap().len(), 0);
}
