//! The one-time move of a library kept before SQLite: rows land as the old
//! app stored them, and moving them again after a failure changes nothing.
use crate::test_shell::{image, Shell};
use base64::Engine;
use serde_json::{json, Value};

#[test]
fn a_library_from_before_sqlite_lands_as_it_was_and_again_after_a_failure() {
    let shell = Shell::new();
    let cover = base64::engine::general_purpose::STANDARD.encode(image(image::ImageFormat::Png));
    let progress = json!({ "cfi": "epubcfi(/6/4)", "percent": 40.0 });
    let book = |id: &str, cover: Value| {
        json!({
            "id": id, "title": "Dune", "author": "Frank Herbert", "format": "epub",
            "fileName": "dune.epub", "fileSize": 12, "coverUrl": cover,
            "createdAt": "2024-01-01T00:00:00.000Z", "updatedAt": "2024-02-01T00:00:00.000Z",
            "lastOpenedAt": "2024-02-01T00:00:00.000Z", "progressPercent": 40.0,
            "readingStatus": "reading", "progress": progress, "starred": true,
            "collectionId": "c",
        })
    };
    let collection = |name: &str, created: &str| json!({ "collection": { "id": "c", "name": name, "createdAt": created } });
    let note = json!({ "annotation": {
        "id": "a", "bookId": "with", "type": "note", "cfiRange": "epubcfi(/6/4!/2)",
        "range": { "start": 3 }, "chapterHref": "one.xhtml", "text": "Fear", "content": "A note",
        "color": "yellow", "createdAt": "2024-01-03T00:00:00.000Z",
        "updatedAt": "2024-01-04T00:00:00.000Z",
    } });
    let call = |command: &str, args: Value| shell.call(command, args).unwrap();
    let mut before = None;
    for _ in 0..2 {
        call(
            "library_put_collection",
            collection("Sand", "2024-01-01T00:00:00.000Z"),
        );
        let cover = json!(format!("data:image/png;base64,{cover}"));
        call("library_put_book", json!({ "book": book("with", cover) }));
        let damaged = json!("data:image/png;base64,AAAA");
        call(
            "library_put_book",
            json!({ "book": book("without", damaged) }),
        );
        call("annotation_put", note.clone());

        let stored = call("library_get_book", json!({ "id": "with" }));
        assert_eq!(stored["coverStatus"], "ready");
        assert_eq!(stored["progress"], progress);
        assert_eq!(stored["starred"], true);
        assert_eq!(stored["collectionId"], "c");
        assert_eq!(stored["annotationCount"], 1);
        assert_eq!(shell.get("cover/with").status(), 200);
        // One without a usable cover is left for the engine to look at.
        let other = call("library_get_book", json!({ "id": "without" }));
        assert_eq!(other["coverStatus"], "unchecked");
        assert_eq!(other["coverBlobKey"], Value::Null);
        assert_eq!(shell.get("cover/without").status(), 404);
        let annotations = call("annotations_list", json!({ "bookId": "with" }));
        assert_eq!(annotations.as_array().unwrap().len(), 1);
        assert_eq!(annotations[0]["range"], json!({ "start": 3 }));

        let now = (stored, other, annotations);
        assert_eq!(before.get_or_insert_with(|| now.clone()), &now);
    }
    // A collection keeps when it was made, whatever a later copy says.
    call(
        "library_put_collection",
        collection("Desert", "2025-01-01T00:00:00.000Z"),
    );
    let collections = call("library_list_collections", json!({}));
    assert_eq!(collections[0]["name"], "Desert");
    assert_eq!(collections[0]["createdAt"], "2024-01-01T00:00:00.000Z");
    let counts = call("library_counts", json!({}));
    assert_eq!(counts["books"], 2);
    assert_eq!(counts["collections"], json!({ "c": 2 }));
}

#[test]
fn startup_resumes_only_unfinished_work_of_the_agent() {
    let shell = Shell::new();
    shell.db(|conn| {
        for (owner, status) in [
            ("agent:global:t", "queued"),
            ("agent:book:b", "running"),
            ("agent:book:b", "queued"),
            ("agent:book:done", "completed"),
            ("agent:book:paused", "paused"),
            ("plugin:tts", "running"),
        ] {
            conn.execute(
                "INSERT INTO durable_jobs (id, owner, revision, plan_json, state_json, created_at, updated_at)
                 VALUES (?1, ?2, '1', '{}', ?3, 'now', 'now')",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    owner,
                    json!({ "status": status }).to_string()
                ],
            )
            .unwrap();
        }
    });
    assert_eq!(
        shell.call("durable_agent_job_owners", json!({})).unwrap(),
        json!(["agent:book:b", "agent:global:t"])
    );
}

#[test]
fn a_picked_file_is_measured_and_only_its_head_is_read() {
    let shell = Shell::new();
    let bytes: Vec<u8> = (0..1024 * 1024 + 7).map(|at| at as u8).collect();
    let path = shell.user_file("no extension", &bytes);
    let head = |length: usize| {
        shell
            .bytes("read_book_head", json!({ "path": path, "length": length }))
            .unwrap()
    };
    assert_eq!(
        shell
            .call("book_file_size", json!({ "path": path }))
            .unwrap(),
        bytes.len()
    );
    assert_eq!(head(4), &bytes[..4]);
    assert_eq!(head(0), b"");
    assert_eq!(head(usize::MAX), &bytes[..1024 * 1024]);
    let missing = shell.user_dir().join("missing.epub");
    for (command, args) in [
        ("book_file_size", json!({ "path": missing })),
        ("read_book_head", json!({ "path": missing, "length": 4 })),
    ] {
        assert_eq!(shell.refused(command, args), "fs/not-found", "{command}");
    }
}
