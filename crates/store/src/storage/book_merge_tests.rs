use super::super::{
    apply_connection_pragmas,
    blobs::{get_blob_inner, put_blob_inner},
    commit_events_inner,
    library_cleanup::release_book_files_inner,
    register_sql_functions, run_migrations, Hlc,
};
use super::*;
use serde_json::json;
use sha2::{Digest, Sha256};

fn event(id: &str, kind: &str, book: &str, payload: serde_json::Value, counter: i64) -> EventRow {
    EventRow {
        id: id.into(),
        event_type: kind.into(),
        payload,
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: "test".into(),
        },
        schema_version: None,
        aggregate_type: Some("book".into()),
        aggregate_id: Some(book.into()),
        actor_id: None,
        origin: Some("plugin:merge".into()),
        created_at: None,
    }
}
fn db(dir: &Path) -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    let sha = format!("{:x}", Sha256::digest(b"same book"));
    for (counter, id) in ["a", "b", "c"].iter().enumerate() {
        commit_events_inner(&mut conn, &[event(&format!("import-{id}"), "book.imported", id,
            json!({"bookId":id,"title":id,"format":"epub","fileName":"book.epub","sourceBlobKey":format!("bookfile:{id}"),"sourceSha256":sha,"fileSize":9}), counter as i64)]).unwrap();
    }
    put_blob_inner(&conn, dir, "bookfile:b", None, b"same book").unwrap();
    conn
}
fn merges(preview: &MergePreview) -> Vec<EventRow> {
    preview
        .merged
        .iter()
        .enumerate()
        .map(|(i, member)| {
            event(
                &format!("merge-{}", member.id),
                "book.merged",
                &preview.keep.id,
                json!({"keepId":preview.keep.id,"mergedId":member.id}),
                100 + i as i64,
            )
        })
        .collect()
}
fn count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn same_content_preview_uses_deterministic_keeper_and_commit_preserves_local_original_and_aliases()
{
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    let page = duplicate_page(&conn, 0, 20).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.groups[0].count, 3);
    let preview = merge_preview(&conn, "b").unwrap().unwrap();
    assert_eq!(preview.keep.id, "a");
    let receipt = merge_commit(
        &mut conn,
        dir.path(),
        "b",
        &preview.revision,
        &merges(&preview),
    )
    .unwrap();
    assert_eq!(receipt.redirects.len(), 2);
    assert_eq!(receipt.keep_id, "a");
    assert_eq!(
        conn.query_row("SELECT count(*) FROM books", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        get_blob_inner(&conn, dir.path(), "bookfile:a").unwrap(),
        b"same book"
    );
    assert!(merge_preview(&conn, "a").unwrap().is_none());
    assert!(merge_commit(
        &mut conn,
        dir.path(),
        "a",
        &preview.revision,
        &merges(&preview)
    )
    .is_err());
}

#[test]
fn stale_previews_forged_membership_and_partial_event_failure_do_not_merge_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    let old = merge_preview(&conn, "a").unwrap().unwrap();
    let before = count(&conn);
    conn.execute("UPDATE books SET title='changed' WHERE id='b'", [])
        .unwrap();
    assert!(merge_commit(&mut conn, dir.path(), "a", &old.revision, &merges(&old)).is_err());
    let current = merge_preview(&conn, "a").unwrap().unwrap();
    let mut forged = merges(&current);
    forged[1].payload["mergedId"] = json!("unrelated");
    assert!(merge_commit(&mut conn, dir.path(), "a", &current.revision, &forged).is_err());
    conn.execute_batch("CREATE TRIGGER reject_second_merge BEFORE INSERT ON domain_events WHEN new.id='merge-c' BEGIN SELECT RAISE(ABORT,'reject'); END;").unwrap();
    assert!(merge_commit(
        &mut conn,
        dir.path(),
        "a",
        &current.revision,
        &merges(&current)
    )
    .is_err());
    assert_eq!(count(&conn), before);
    assert_eq!(
        conn.query_row("SELECT count(*) FROM books", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        3
    );
    assert_eq!(
        get_blob_inner(&conn, dir.path(), "bookfile:b").unwrap(),
        b"same book"
    );
}

#[test]
fn a_merge_commits_only_exactly_what_its_preview_showed() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    let preview = merge_preview(&conn, "a").unwrap().unwrap();
    let before = count(&conn);
    type Change = fn(&mut EventRow);
    let forged: [(&str, Change); 11] = [
        ("no id", |e| e.id.clear()),
        ("another event", |e| e.event_type = "book.removed".into()),
        ("another keeper", |e| e.payload["keepId"] = json!("b")),
        ("no keeper", |e| {
            e.payload.as_object_mut().unwrap().remove("keepId");
        }),
        ("another copy", |e| e.payload["mergedId"] = json!("b")),
        ("a copy that is no text", |e| {
            e.payload["mergedId"] = json!(1)
        }),
        ("something more", |e| e.payload["note"] = json!("x")),
        ("no payload", |e| e.payload = json!(["a", "c"])),
        ("another aggregate type", |e| {
            e.aggregate_type = Some("collection".into())
        }),
        ("no aggregate", |e| e.aggregate_id = None),
        ("the copy as the aggregate", |e| {
            e.aggregate_id = Some("c".into())
        }),
    ];
    for (why, forge) in forged {
        let mut events = merges(&preview);
        forge(&mut events[1]);
        let error =
            merge_commit(&mut conn, dir.path(), "a", &preview.revision, &events).unwrap_err();
        assert_eq!(error.code, "ui/invalid-target", "{why}");
    }
    // Fewer or more events than copies, or in another order.
    let whole = merges(&preview);
    let mut more = whole.clone();
    more.push(event(
        "extra",
        "book.starred",
        "a",
        json!({"bookId":"a"}),
        300,
    ));
    let mut swapped = whole.clone();
    swapped.reverse();
    for (events, code) in [
        (&whole[..1], "ui/superseded"),
        (&more[..], "ui/superseded"),
        (&[][..], "ui/superseded"),
        (&swapped[..], "ui/invalid-target"),
    ] {
        let error = merge_commit(&mut conn, dir.path(), "a", &preview.revision, events);
        assert_eq!(error.unwrap_err().code, code);
    }
    let error = merge_commit(&mut conn, dir.path(), "a", "bmg1-other", &whole).unwrap_err();
    assert_eq!(error.code, "ui/superseded");
    // An event the log already holds commits nothing of the rest.
    let mut known = whole.clone();
    known[0].id = "import-a".into();
    let error = merge_commit(&mut conn, dir.path(), "a", &preview.revision, &known).unwrap_err();
    assert_eq!(error.code, "ui/superseded");
    assert_eq!(count(&conn), before);
    assert!(get_blob_inner(&conn, dir.path(), "bookfile:a")
        .unwrap()
        .is_empty());

    merge_commit(&mut conn, dir.path(), "a", &preview.revision, &whole).unwrap();
    assert_eq!(count(&conn), before + 2);
}

#[test]
fn a_keeper_with_its_own_file_keeps_it_and_one_without_any_copy_still_merges() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    put_blob_inner(&conn, dir.path(), "bookfile:a", Some("mine"), b"same book").unwrap();
    let preview = merge_preview(&conn, "a").unwrap().unwrap();
    merge_commit(
        &mut conn,
        dir.path(),
        "a",
        &preview.revision,
        &merges(&preview),
    )
    .unwrap();
    let mime: Option<String> = conn
        .query_row(
            "SELECT mime_type FROM blob_objects WHERE key='bookfile:a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(mime.as_deref(), Some("mine"));

    // Copies whose files are all on other devices.
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    let revision = merge_preview(&conn, "a").unwrap().unwrap().revision;
    std::fs::remove_dir_all(dir.path().join("blobs")).unwrap();
    conn.execute(
        "UPDATE blob_objects SET storage_uri=NULL WHERE key='bookfile:b'",
        [],
    )
    .unwrap();
    let receipt = merge_commit(&mut conn, dir.path(), "a", &revision, &merges(&preview)).unwrap();
    assert_eq!(receipt.redirects.len(), 2);
    assert!(get_blob_inner(&conn, dir.path(), "bookfile:a")
        .unwrap()
        .is_empty());
}

#[test]
fn inherited_cover_and_alias_assets_are_pinned_until_the_keeper_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db(dir.path());
    put_blob_inner(
        &conn,
        dir.path(),
        "cover:b",
        Some("image/png"),
        b"cover bytes",
    )
    .unwrap();
    commit_events_inner(
        &mut conn,
        &[event(
            "cover",
            "book.coverExtracted",
            "b",
            json!({"bookId":"b","status":"ready","coverBlobKey":"cover:b"}),
            50,
        )],
    )
    .unwrap();
    let preview = merge_preview(&conn, "a").unwrap().unwrap();
    merge_commit(
        &mut conn,
        dir.path(),
        "a",
        &preview.revision,
        &merges(&preview),
    )
    .unwrap();
    assert_eq!(
        conn.query_row("SELECT cover_blob_key FROM books WHERE id='a'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        "cover:b"
    );
    assert!(release_book_files_inner(&mut conn, dir.path(), &["b".into()]).is_err());
    assert_eq!(
        get_blob_inner(&conn, dir.path(), "cover:b").unwrap(),
        b"cover bytes"
    );
    commit_events_inner(
        &mut conn,
        &[event(
            "remove",
            "book.removed",
            "a",
            json!({"bookId":"a"}),
            200,
        )],
    )
    .unwrap();
    release_book_files_inner(&mut conn, dir.path(), &["a".into(), "b".into(), "c".into()]).unwrap();
    assert!(get_blob_inner(&conn, dir.path(), "cover:b")
        .unwrap()
        .is_empty());
}
