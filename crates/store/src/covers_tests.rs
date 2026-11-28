//! Covers by source: the reader's own cover, the shown cover, and the blobs
//! each choice leaves behind.
use super::*;
use crate::storage::{
    apply_connection_pragmas, commit_events_inner, events::verify_inner, get_book_inner,
    register_sql_functions, release_book_files_inner, run_migrations, run_migrations_up_to, Db,
    EventRow, Hlc,
};
use serde_json::{json, Value};

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn event(counter: i64, kind: &str, payload: Value) -> EventRow {
    EventRow {
        id: format!("e{counter}"),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: "other-device".into(),
        },
        schema_version: None,
        aggregate_type: None,
        aggregate_id: None,
        actor_id: None,
        origin: None,
        created_at: None,
        payload,
    }
}

fn import(counter: i64, book: &str) -> EventRow {
    event(
        counter,
        "book.imported",
        json!({ "bookId": book, "title": book, "format": "epub", "fileName": "b.epub" }),
    )
}

fn file_cover(counter: i64, book: &str) -> EventRow {
    event(
        counter,
        "book.coverExtracted",
        json!({ "bookId": book, "status": "ready", "coverBlobKey": cover_blob_key(book) }),
    )
}

fn png(width: u32, height: u32, shade: u8) -> CoverImage {
    let mut out = Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(width, height, image::Rgba([shade, 30, 30, 255]))
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    CoverImage {
        bytes: out.into_inner(),
        mime: "image/png".into(),
    }
}

fn shown(conn: &Connection, book: &str) -> Option<(String, String, bool)> {
    get_book_inner(conn, book)
        .unwrap()
        .unwrap()
        .shown_cover
        .map(|cover| (cover.source, cover.key, cover.local))
}

fn live(conn: &Connection, key: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM blob_objects WHERE key = ?1 AND deleted_at IS NULL AND storage_uri IS NOT NULL)",
        [key],
        |row| row.get(0),
    )
    .unwrap()
}

fn assert_replays(conn: Connection) {
    let report = verify_inner(&Db::new(conn)).unwrap();
    assert!(report.consistent, "{:?}", report.drift);
}

#[test]
fn the_readers_cover_shows_over_the_files_and_resetting_returns_to_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b"), file_cover(1, "b")]).unwrap();
    store_cover(
        &conn,
        dir.path(),
        "b",
        &normalize_cover(&png(300, 450, 10)).unwrap(),
    )
    .unwrap();
    assert_eq!(
        shown(&conn, "b"),
        Some(("file".into(), "cover:b".into(), true))
    );

    let events =
        choose_cover_inner(&mut conn, dir.path(), "b", Some(&png(200, 300, 90)), None).unwrap();
    assert_eq!(events.len(), 1);
    let first = events[0].payload["coverBlobKey"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(is_image_cover_key("b", &first));
    assert_eq!(
        shown(&conn, "b"),
        Some(("user".into(), first.clone(), true))
    );
    // The file's own verdict is untouched: enrichment and restore still see it.
    let book = get_book_inner(&conn, "b").unwrap().unwrap();
    assert_eq!(
        (book.cover_status.as_str(), book.cover_blob_key.as_deref()),
        ("ready", Some("cover:b"))
    );

    // Another image replaces the first, whose bytes are released here.
    let events =
        choose_cover_inner(&mut conn, dir.path(), "b", Some(&png(200, 300, 160)), None).unwrap();
    let second = events[0].payload["coverBlobKey"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(first, second);
    assert!(live(&conn, &second));
    assert!(!live(&conn, &first));

    choose_cover_inner(&mut conn, dir.path(), "b", None, None).unwrap();
    assert_eq!(
        shown(&conn, "b"),
        Some(("file".into(), "cover:b".into(), true))
    );
    assert!(!live(&conn, &second));
    assert!(live(&conn, "cover:b"), "the file's cover is never swept");
    assert_replays(conn);
}

#[test]
fn a_book_without_a_file_cover_shows_the_readers_and_nothing_once_reset() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "b"),
            event(
                1,
                "book.coverExtracted",
                json!({ "bookId": "b", "status": "none" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(shown(&conn, "b"), None);
    choose_cover_inner(&mut conn, dir.path(), "b", Some(&png(200, 300, 90)), None).unwrap();
    assert_eq!(
        shown(&conn, "b").map(|(source, ..)| source).as_deref(),
        Some("user")
    );
    choose_cover_inner(&mut conn, dir.path(), "b", None, None).unwrap();
    assert_eq!(shown(&conn, "b"), None);
}

#[test]
fn bytes_that_are_no_image_are_refused_before_anything_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b")]).unwrap();
    let junk = CoverImage {
        bytes: b"not an image".to_vec(),
        mime: "image/png".into(),
    };
    let error = choose_cover_inner(&mut conn, dir.path(), "b", Some(&junk), None).unwrap_err();
    assert_eq!(error.code, crate::error::CODE_LIBRARY_INVALID_COVER);
    let error =
        choose_cover_inner(&mut conn, dir.path(), "gone", Some(&png(10, 10, 1)), None).unwrap_err();
    assert_eq!(error.code, "library/book-not-found");
    let events: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM domain_events WHERE type = 'book.coverChosen'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(events, 0);
}

#[test]
fn a_choice_from_another_device_waits_in_the_backlog_until_its_bytes_arrive_even_after_a_local_delete(
) {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    let key = image_cover_key("b", &"a".repeat(64));
    commit_events_inner(
        &mut conn,
        &[
            import(0, "b"),
            event(
                1,
                "book.coverChosen",
                json!({ "bookId": "b", "coverBlobKey": key }),
            ),
        ],
    )
    .unwrap();
    let backlog = |conn: &Connection| -> Vec<String> {
        cover_backlog_inner(conn)
            .unwrap()
            .into_iter()
            .map(|entry| entry.cover_blob_key)
            .collect()
    };
    assert_eq!(backlog(&conn), vec![key.clone()]);
    assert_eq!(shown(&conn, "b"), Some(("user".into(), key.clone(), false)));

    // Delivered, then released here (a reset elsewhere), then chosen again:
    // the tombstoned key is still asked for and paints once fetched.
    crate::storage::put_blob_inner(
        &conn,
        dir.path(),
        &key,
        Some("image/png"),
        &png(20, 30, 5).bytes,
    )
    .unwrap();
    assert!(backlog(&conn).is_empty());
    commit_events_inner(
        &mut conn,
        &[event(
            2,
            "book.coverChosen",
            json!({ "bookId": "b", "coverBlobKey": null }),
        )],
    )
    .unwrap();
    assert_eq!(sweep_image_covers(&conn, dir.path(), None).unwrap(), 1);
    commit_events_inner(
        &mut conn,
        &[event(
            3,
            "book.coverChosen",
            json!({ "bookId": "b", "coverBlobKey": key }),
        )],
    )
    .unwrap();
    assert_eq!(backlog(&conn), vec![key.clone()]);
    crate::storage::put_blob_inner(
        &conn,
        dir.path(),
        &key,
        Some("image/png"),
        &png(20, 30, 5).bytes,
    )
    .unwrap();
    assert_eq!(shown(&conn, "b"), Some(("user".into(), key, true)));
}

#[test]
fn a_chosen_key_must_be_one_of_the_books_own_images() {
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b"), import(1, "c")]).unwrap();
    for key in [
        "cover:b",
        "bookfile:b",
        &image_cover_key("c", &"a".repeat(64)),
    ] {
        let error = commit_events_inner(
            &mut conn,
            &[event(
                2,
                "book.coverChosen",
                json!({ "bookId": "b", "coverBlobKey": key }),
            )],
        )
        .unwrap_err();
        assert!(
            error.message.contains("not a cover of b"),
            "{key}: {}",
            error.message
        );
    }
}

#[test]
fn merging_keeps_the_keepers_choice_and_inherits_the_merged_records() {
    let mut conn = conn();
    let mine = image_cover_key("keep", &"a".repeat(64));
    let theirs = image_cover_key("dup", &"b".repeat(64));
    commit_events_inner(
        &mut conn,
        &[
            import(0, "keep"),
            import(1, "dup"),
            event(
                2,
                "book.coverChosen",
                json!({ "bookId": "dup", "coverBlobKey": theirs }),
            ),
            event(
                3,
                "book.merged",
                json!({ "keepId": "keep", "mergedId": "dup" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        shown(&conn, "keep").map(|(_, key, _)| key),
        Some(theirs.clone())
    );
    commit_events_inner(
        &mut conn,
        &[
            import(4, "dup2"),
            event(
                5,
                "book.coverChosen",
                json!({ "bookId": "keep", "coverBlobKey": mine }),
            ),
            event(
                6,
                "book.merged",
                json!({ "keepId": "keep", "mergedId": "dup2" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(shown(&conn, "keep").map(|(_, key, _)| key), Some(mine));
    assert_replays(conn);
}

#[test]
fn removing_a_book_releases_its_images_with_its_file_and_cover() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b"), file_cover(1, "b")]).unwrap();
    store_cover(
        &conn,
        dir.path(),
        "b",
        &normalize_cover(&png(300, 450, 10)).unwrap(),
    )
    .unwrap();
    let events =
        choose_cover_inner(&mut conn, dir.path(), "b", Some(&png(200, 300, 90)), None).unwrap();
    let chosen = events[0].payload["coverBlobKey"]
        .as_str()
        .unwrap()
        .to_owned();
    commit_events_inner(
        &mut conn,
        &[event(9, "book.removed", json!({ "bookId": "b" }))],
    )
    .unwrap();
    // A removed book's images are the removal cleanup's, not the sweep's.
    assert_eq!(sweep_image_covers(&conn, dir.path(), None).unwrap(), 0);
    release_book_files_inner(&mut conn, dir.path(), &["b".into()]).unwrap();
    assert!(!live(&conn, &chosen));
    assert!(!live(&conn, "cover:b"));
}

#[test]
fn a_v64_library_shows_the_same_covers_after_the_upgrade() {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations_up_to(&mut conn, 64).unwrap();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "ready"),
            file_cover(1, "ready"),
            import(2, "none"),
            event(
                3,
                "book.coverExtracted",
                json!({ "bookId": "none", "status": "none" }),
            ),
            import(4, "unchecked"),
        ],
    )
    .unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(
        shown(&conn, "ready"),
        Some(("file".into(), "cover:ready".into(), false))
    );
    assert_eq!(shown(&conn, "none"), None);
    assert_eq!(shown(&conn, "unchecked"), None);
    let backlog: Vec<String> = cover_backlog_inner(&conn)
        .unwrap()
        .into_iter()
        .map(|entry| entry.book_id)
        .collect();
    assert_eq!(backlog, vec!["ready".to_owned()]);
    let rebuilt = crate::storage::events::rebuild_projections_inner(&mut conn).unwrap();
    assert!(rebuilt.events_replayed >= 5, "{rebuilt:?}");
    assert_eq!(
        shown(&conn, "ready"),
        Some(("file".into(), "cover:ready".into(), false))
    );
    assert_replays(conn);
}

#[test]
fn events_an_older_build_logged_without_applying_are_projected_after_the_upgrade() {
    use crate::storage::events::{insert_event_row, projections_stale_conn, EventSource};
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    // 0.6.12's schema: it projects the import, and only logs what it does not know.
    run_migrations_up_to(&mut conn, 63).unwrap();
    commit_events_inner(&mut conn, &[import(0, "b")]).unwrap();
    let key = image_cover_key("b", &"c".repeat(64));
    {
        let tx = conn.transaction().unwrap();
        for unknown in [
            event(
                1,
                "book.tagsChanged",
                json!({ "bookId": "b", "add": ["SF"] }),
            ),
            event(
                2,
                "book.coverChosen",
                json!({ "bookId": "b", "coverBlobKey": key }),
            ),
        ] {
            assert!(insert_event_row(&tx, &unknown, EventSource::Remote).unwrap());
        }
        tx.commit().unwrap();
    }
    run_migrations(&mut conn).unwrap();
    assert!(
        projections_stale_conn(&conn).unwrap(),
        "the upgrade asks for a replay"
    );
    crate::storage::events::rebuild_projections_inner(&mut conn).unwrap();
    let book = get_book_inner(&conn, "b").unwrap().unwrap();
    assert_eq!(book.tags, vec!["SF"]);
    assert_eq!(book.shown_cover.map(|cover| cover.key), Some(key));
}

#[test]
fn a_choice_travels_to_another_device_as_its_events_and_one_blob_per_image() {
    use crate::storage::apply_remote_events_inner;
    let (dir_a, dir_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (mut a, mut b) = (conn(), conn());
    let shared = [import(0, "book"), file_cover(1, "book")];
    commit_events_inner(&mut a, &shared).unwrap();
    apply_remote_events_inner(&mut b, dir_b.path(), &shared, None).unwrap();
    for (conn, dir) in [(&a, dir_a.path()), (&b, dir_b.path())] {
        store_cover(
            conn,
            dir,
            "book",
            &normalize_cover(&png(300, 450, 10)).unwrap(),
        )
        .unwrap();
    }
    // What the relay holds: device A's pushed blobs, by key.
    let mut relay: std::collections::HashMap<String, Vec<u8>> = Default::default();
    let sync = |a: &Connection,
                b: &mut Connection,
                events: Vec<EventRow>,
                relay: &mut std::collections::HashMap<String, Vec<u8>>| {
        let pending: Vec<String> = {
            let mut statement = a
                .prepare("SELECT blob_key FROM blob_sync_state WHERE push_state = 'pending' AND blob_key LIKE 'cover:book:%'")
                .unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        };
        for key in pending {
            let (path, _) = crate::storage::get_blob_record_inner(a, dir_a.path(), &key)
                .unwrap()
                .unwrap();
            relay.insert(key.clone(), std::fs::read(path).unwrap());
            a.execute(
                "UPDATE blob_sync_state SET push_state = 'synced' WHERE blob_key = ?1",
                [&key],
            )
            .unwrap();
        }
        apply_remote_events_inner(b, dir_b.path(), &events, None).unwrap();
        for entry in cover_backlog_inner(b).unwrap() {
            let bytes = relay
                .get(&entry.cover_blob_key)
                .expect("the relay has every chosen image");
            crate::storage::put_blob_inner(b, dir_b.path(), &entry.cover_blob_key, None, bytes)
                .unwrap();
        }
        sweep_image_covers(b, dir_b.path(), None).unwrap();
    };

    let set =
        choose_cover_inner(&mut a, dir_a.path(), "book", Some(&png(200, 300, 90)), None).unwrap();
    let first = set[0].payload["coverBlobKey"].as_str().unwrap().to_owned();
    sync(&a, &mut b, set, &mut relay);
    assert_eq!(
        shown(&b, "book"),
        Some(("user".into(), first.clone(), true))
    );

    let change = choose_cover_inner(
        &mut a,
        dir_a.path(),
        "book",
        Some(&png(200, 300, 160)),
        None,
    )
    .unwrap();
    let second = change[0].payload["coverBlobKey"]
        .as_str()
        .unwrap()
        .to_owned();
    sync(&a, &mut b, change, &mut relay);
    assert_eq!(
        shown(&b, "book"),
        Some(("user".into(), second.clone(), true))
    );
    assert!(
        !live(&b, &first),
        "the replaced image is released on the other device too"
    );

    // Back to the first image: its key is named again and fetched again.
    let back =
        choose_cover_inner(&mut a, dir_a.path(), "book", Some(&png(200, 300, 90)), None).unwrap();
    assert_eq!(
        back[0].payload["coverBlobKey"].as_str(),
        Some(first.as_str())
    );
    sync(&a, &mut b, back, &mut relay);
    assert_eq!(
        shown(&b, "book"),
        Some(("user".into(), first.clone(), true))
    );

    let reset = choose_cover_inner(&mut a, dir_a.path(), "book", None, None).unwrap();
    sync(&a, &mut b, reset, &mut relay);
    assert_eq!(
        shown(&b, "book"),
        Some(("file".into(), "cover:book".into(), true))
    );
    assert!(!live(&b, &first));
    assert_replays(b);
}

#[test]
fn a_providers_cover_fills_in_below_the_files_and_the_readers() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    let provider = CoverSource::Provider("open-library".into());
    commit_events_inner(
        &mut conn,
        &[
            import(0, "none"),
            event(
                1,
                "book.coverExtracted",
                json!({ "bookId": "none", "status": "none" }),
            ),
            import(2, "file"),
            file_cover(3, "file"),
        ],
    )
    .unwrap();
    store_cover(
        &conn,
        dir.path(),
        "file",
        &normalize_cover(&png(300, 450, 10)).unwrap(),
    )
    .unwrap();

    let found = record_cover_inner(
        &mut conn,
        dir.path(),
        "none",
        &provider,
        Some(&png(300, 450, 70)),
        None,
    )
    .unwrap();
    assert_eq!(found[0].event_type, "book.coverProvided");
    assert_eq!(found[0].payload["providerId"], json!("open-library"));
    assert_eq!(
        shown(&conn, "none").map(|(source, ..)| source).as_deref(),
        Some("plugin:open-library")
    );
    // Asking again with the same image writes nothing.
    assert!(record_cover_inner(
        &mut conn,
        dir.path(),
        "none",
        &provider,
        Some(&png(300, 450, 70)),
        None
    )
    .unwrap()
    .is_empty());

    // The file's own cover stays in front of a provider's; the reader's in front of both.
    record_cover_inner(
        &mut conn,
        dir.path(),
        "file",
        &provider,
        Some(&png(300, 450, 80)),
        None,
    )
    .unwrap();
    assert_eq!(
        shown(&conn, "file").map(|(source, ..)| source).as_deref(),
        Some("file")
    );
    choose_cover_inner(
        &mut conn,
        dir.path(),
        "none",
        Some(&png(300, 450, 90)),
        None,
    )
    .unwrap();
    assert_eq!(
        shown(&conn, "none").map(|(source, ..)| source).as_deref(),
        Some("user")
    );
    choose_cover_inner(&mut conn, dir.path(), "none", None, None).unwrap();
    assert_eq!(
        shown(&conn, "none").map(|(source, ..)| source).as_deref(),
        Some("plugin:open-library")
    );

    // Finding nothing clears the provider's earlier cover, and releases it.
    let key = shown(&conn, "none").unwrap().1;
    record_cover_inner(&mut conn, dir.path(), "none", &provider, None, None).unwrap();
    assert_eq!(shown(&conn, "none"), None);
    assert!(!live(&conn, &key));
    // Nothing found, nothing before: no event.
    assert!(
        record_cover_inner(&mut conn, dir.path(), "none", &provider, None, None)
            .unwrap()
            .is_empty()
    );
    assert_replays(conn);
}

#[test]
fn a_provider_may_not_hand_over_svg_a_placeholder_or_bytes_that_are_no_image() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b")]).unwrap();
    let provider = CoverSource::Provider("p".into());
    let svg = CoverImage {
        bytes: br#"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"/>"#.to_vec(),
        mime: "image/svg+xml".into(),
    };
    for image in [
        svg,
        png(40, 60, 3),
        CoverImage {
            bytes: b"404 Not Found".to_vec(),
            mime: "image/jpeg".into(),
        },
    ] {
        let error = record_cover_inner(&mut conn, dir.path(), "b", &provider, Some(&image), None)
            .unwrap_err();
        assert_eq!(error.code, crate::error::CODE_LIBRARY_INVALID_COVER);
    }
    let error = record_cover_inner(
        &mut conn,
        dir.path(),
        "b",
        &CoverSource::Provider("not a plugin id".into()),
        Some(&png(300, 450, 1)),
        None,
    )
    .unwrap_err();
    assert_eq!(error.code, "plugin/invalid-argument");
    assert_eq!(shown(&conn, "b"), None);
}

#[test]
fn a_cover_chosen_for_a_book_another_device_merged_away_lands_on_the_keeper() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    let chosen = image_cover_key("x", &"d".repeat(64));
    let provided = image_cover_key("x", &"e".repeat(64));
    commit_events_inner(
        &mut conn,
        &[
            import(0, "x"),
            import(1, "y"),
            event(2, "book.merged", json!({ "keepId": "y", "mergedId": "x" })),
            // Written on a device that had not seen the merge yet.
            event(
                3,
                "book.coverChosen",
                json!({ "bookId": "x", "coverBlobKey": chosen }),
            ),
            event(
                4,
                "book.coverProvided",
                json!({ "bookId": "x", "providerId": "p", "coverBlobKey": provided }),
            ),
            event(
                5,
                "book.tagsChanged",
                json!({ "bookId": "x", "add": ["late"] }),
            ),
        ],
    )
    .unwrap();
    let keeper = get_book_inner(&conn, "y").unwrap().unwrap();
    assert_eq!(
        keeper.tags,
        vec!["late"],
        "a late tag follows the merge the same way"
    );
    assert_eq!(
        keeper.shown_cover.map(|cover| cover.key),
        Some(chosen.clone())
    );

    // The keeper's images include the merged book's: a replaced one is released.
    crate::storage::put_blob_inner(
        &conn,
        dir.path(),
        &chosen,
        Some("image/png"),
        &png(200, 300, 4).bytes,
    )
    .unwrap();
    choose_cover_inner(&mut conn, dir.path(), "y", Some(&png(200, 300, 99)), None).unwrap();
    assert!(!live(&conn, &chosen));
    assert_replays(conn);
}

#[test]
fn a_pulled_batch_keeps_only_the_cover_it_ends_on_and_revives_a_released_image_named_again() {
    use crate::storage::apply_remote_events_inner;
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    let first = image_cover_key("b", &"1".repeat(64));
    let second = image_cover_key("b", &"2".repeat(64));
    let registered = |conn: &Connection, key: &str| -> bool {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM blob_objects WHERE key = ?1 AND deleted_at IS NULL)",
            [key],
            |row| row.get(0),
        )
        .unwrap()
    };
    apply_remote_events_inner(
        &mut conn,
        dir.path(),
        &[
            import(0, "b"),
            event(
                1,
                "book.coverChosen",
                json!({ "bookId": "b", "coverBlobKey": first }),
            ),
            event(
                2,
                "book.coverChosen",
                json!({ "bookId": "b", "coverBlobKey": second }),
            ),
        ],
        None,
    )
    .unwrap();
    // Nothing on record asks for the first image: not fetched, not backed up.
    assert!(!registered(&conn, &first));
    assert!(registered(&conn, &second));

    // Named again later: the released key is on record once more.
    apply_remote_events_inner(
        &mut conn,
        dir.path(),
        &[event(
            3,
            "book.coverChosen",
            json!({ "bookId": "b", "coverBlobKey": first }),
        )],
        None,
    )
    .unwrap();
    assert!(registered(&conn, &first));
    assert!(!registered(&conn, &second));
    let backlog: Vec<String> = cover_backlog_inner(&conn)
        .unwrap()
        .into_iter()
        .map(|entry| entry.cover_blob_key)
        .collect();
    assert_eq!(backlog, vec![first]);
}
