use super::*;
use serde_json::json;

fn at(page: i64) -> Value {
    json!({"currentLocation":page,"totalLocations":1000,"progressPercent":(page as f64 / 10.0).round(),
        "locator":format!("epubcfi(/6/2!/4/2/1:{page})"),"chapterHref":"chapter.xhtml","status":"reading"})
}

fn saved(conn: &Connection) -> Value {
    serde_json::from_str(&scalar::<String>(
        conn,
        "SELECT progress_json FROM books WHERE id='b1'",
    ))
    .unwrap()
}

fn total_ms(conn: &Connection) -> i64 {
    scalar::<i64>(
        conn,
        "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'",
    )
}

#[test]
fn ordering_agrees_with_frontend_fixtures() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("reading_progress_cases.json")).unwrap();
    for case in cases {
        let order = super::super::reading_progress::compare(&case["left"], &case["right"]) as i32;
        assert_eq!(
            order,
            case["order"].as_i64().unwrap() as i32,
            "{}",
            case["name"]
        );
    }
}

#[test]
fn last_observed_position_converges_in_both_orders_and_survives_replay() {
    // The tablet read on to page 300; the computer then turned BACK to 200.
    let far = session_event(
        "tablet",
        2000,
        "b1",
        60000,
        (1000, 2000),
        10,
        Some(observed(at(300), 2000)),
    );
    let near = session_event(
        "computer",
        3000,
        "b1",
        40000,
        (2000, 3000),
        10,
        Some(observed(at(200), 3000)),
    );
    for (local, remote) in [(&far, &near), (&near, &far)] {
        let (mut conn, dir) = conn_with_dir();
        commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
        commit_events_inner(&mut conn, std::slice::from_ref(local)).unwrap();
        super::super::events::apply_remote_events_inner(
            &mut conn,
            &dir,
            std::slice::from_ref(remote),
            None,
        )
        .unwrap();
        assert_eq!(
            saved(&conn)["currentLocation"],
            200,
            "the page read last is where the book reopens"
        );
        assert_eq!(saved(&conn)["cfi"], at(200)["locator"]);
        assert_eq!(
            scalar::<i64>(
                &conn,
                "SELECT progress_observed_at FROM books WHERE id='b1'"
            ),
            3000
        );
        super::super::events::apply_remote_events_inner(
            &mut conn,
            &dir,
            std::slice::from_ref(remote),
            None,
        )
        .unwrap();
        assert_eq!(total_ms(&conn), 100000, "redelivery counts no time twice");
        // A farther page from a third device counts only by its own clock:
        // observed before the computer's turn back, it cannot override it.
        let further = session_event(
            "further",
            1500,
            "b1",
            50000,
            (1100, 1400),
            10,
            Some(observed(at(400), 1200)),
        );
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[further], None).unwrap();
        assert_eq!(saved(&conn)["currentLocation"], 200);
        // Observed after it, any page wins — further or not.
        let later = session_event(
            "later",
            3600,
            "b1",
            10000,
            (3400, 3600),
            10,
            Some(observed(at(250), 3500)),
        );
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[later], None).unwrap();
        assert_eq!(saved(&conn)["currentLocation"], 250);
        let before = saved(&conn);
        let tx = conn.transaction().unwrap();
        replay_into(&tx).unwrap();
        tx.commit().unwrap();
        assert_eq!(
            saved(&conn),
            before,
            "a full replay lands on the same position"
        );
        assert_eq!(total_ms(&conn), 160000);
    }
}

fn resting(cfi: &str) -> Value {
    json!({"modeKey":"sentence-reader:guided-reading","unitId":"sentence","contentVersion":"v1","cfi":cfi})
}

fn with_mode(mut progress: Value, mode: Value) -> Value {
    progress["readingMode"] = mode;
    progress
}

#[test]
fn the_reading_mode_resting_unit_travels_with_the_winning_position() {
    // The phone stepped on to a sentence on page 300; the computer had last
    // rested on a sentence on page 200, observed earlier.
    let phone = session_event(
        "phone",
        3000,
        "b1",
        40000,
        (2000, 3000),
        10,
        Some(observed(
            with_mode(at(300), resting("epubcfi(/6/2!/4/2,/1:300,/1:340)")),
            3000,
        )),
    );
    let computer = session_event(
        "computer",
        2000,
        "b1",
        40000,
        (1000, 2000),
        10,
        Some(observed(
            with_mode(at(200), resting("epubcfi(/6/2!/4/2,/1:200,/1:240)")),
            2000,
        )),
    );
    for (local, remote) in [(&computer, &phone), (&phone, &computer)] {
        let (mut conn, dir) = conn_with_dir();
        commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
        commit_events_inner(&mut conn, std::slice::from_ref(local)).unwrap();
        super::super::events::apply_remote_events_inner(
            &mut conn,
            &dir,
            std::slice::from_ref(remote),
            None,
        )
        .unwrap();
        assert_eq!(saved(&conn)["currentLocation"], 300);
        assert_eq!(
            saved(&conn)["readingMode"]["cfi"],
            "epubcfi(/6/2!/4/2,/1:300,/1:340)",
            "the mode resumes on the unit observed with the winning position"
        );
    }

    let (mut conn, _dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
    commit_events_inner(&mut conn, std::slice::from_ref(&phone)).unwrap();
    // A later observation without a resting unit (mode off) clears it; one
    // from a build that predates the field says nothing about the mode.
    let off = session_event(
        "off",
        4000,
        "b1",
        1000,
        (3500, 4000),
        11,
        Some(observed(with_mode(at(310), Value::Null), 4000)),
    );
    commit_events_inner(&mut conn, &[off]).unwrap();
    assert_eq!(saved(&conn)["readingMode"], Value::Null);
    let legacy = session_event(
        "legacy",
        5000,
        "b1",
        1000,
        (4500, 5000),
        12,
        Some(observed(at(320), 5000)),
    );
    commit_events_inner(&mut conn, &[legacy]).unwrap();
    assert!(saved(&conn).get("readingMode").is_none());
    // A malformed unit is not stored as one.
    let malformed = session_event(
        "malformed",
        6000,
        "b1",
        1000,
        (5500, 6000),
        13,
        Some(observed(
            with_mode(at(330), json!({"cfi":"epubcfi(/6/2!/4/2/1:0)"})),
            6000,
        )),
    );
    commit_events_inner(&mut conn, &[malformed]).unwrap();
    assert_eq!(saved(&conn)["currentLocation"], 330);
    assert!(saved(&conn).get("readingMode").is_none());
    let before = saved(&conn);
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(saved(&conn), before, "a full replay lands on the same unit");
}

#[test]
fn a_step_within_the_page_keeps_the_pending_session_open_until_flushed() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
    let first = with_mode(at(300), resting("epubcfi(/6/2!/4/2,/1:300,/1:340)"));
    let next = with_mode(at(300), resting("epubcfi(/6/2!/4/2,/1:340,/1:380)"));
    reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 3000, &first).unwrap();
    let flush = session_event(
        "flush",
        4000,
        "b1",
        0,
        (3000, 3000),
        10,
        Some(observed(first, 3000)),
    );
    // The step lands while the flush of the previous unit is in flight, on
    // the same page and (coarse clock) at the same instant.
    reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 3000, &next).unwrap();
    reading_session_flush_inner(&mut conn, &[flush]).unwrap();
    let pending = reading_sessions_pending_inner(&conn).unwrap();
    assert_eq!(
        pending.len(),
        1,
        "the newer unit is not retired with the older one"
    );
    assert_eq!(
        pending[0].progress["readingMode"]["cfi"],
        "epubcfi(/6/2!/4/2,/1:340,/1:380)"
    );
}

#[test]
fn pending_session_keeps_the_latest_page_and_a_flush_race_cannot_erase_it() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
    reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 2000, &at(300)).unwrap();
    // Turning back is a page turn like any other: the bucket follows.
    let back =
        reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 3000, &at(200)).unwrap();
    assert_eq!(back.progress["currentLocation"], 200);
    assert_eq!(back.position_at, Some(3000));
    let flush = session_event(
        "flush",
        4000,
        "b1",
        0,
        (2000, 3000),
        10,
        Some(observed(at(200), 3000)),
    );
    // While that flush is in flight the wall clock steps BACK and a turn to
    // 301 lands: the position moves, its clock does not run backwards.
    let stepped =
        reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 1500, &at(301)).unwrap();
    assert_eq!(
        (
            stepped.progress["currentLocation"].as_i64(),
            stepped.position_at
        ),
        (Some(301), Some(3000))
    );
    reading_session_flush_inner(&mut conn, &[flush]).unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        200,
        "the flushed observation is projected"
    );
    let pending = reading_sessions_pending_inner(&conn).unwrap();
    assert_eq!(
        pending.len(),
        1,
        "a different position at the same clock keeps the bucket open"
    );
    assert_eq!(pending[0].progress["currentLocation"], 301);
    let rest = session_event(
        "rest",
        5000,
        "b1",
        0,
        (2000, 3000),
        10,
        Some(observed(at(301), 3000)),
    );
    reading_session_flush_inner(&mut conn, &[rest]).unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        301,
        "equal clocks fall back to the further page"
    );
    assert!(reading_sessions_pending_inner(&conn).unwrap().is_empty());
}

#[test]
fn legacy_events_follow_their_own_clock_and_equal_clocks_break_by_position() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
    for (id, wall, page) in [("a", 2000, 300), ("b", 3000, 301), ("c", 4000, 300)] {
        let mut p = at(page);
        p["bookId"] = json!("b1");
        commit_events_inner(&mut conn, &[ev(id, wall, "book.progressed", p)]).unwrap();
    }
    assert_eq!(
        saved(&conn)["currentLocation"],
        300,
        "the latest stamp wins, not the furthest page"
    );
    let mut p = at(300);
    p["locator"] = json!("epubcfi(/6/2!/4/2/1:302)");
    p["bookId"] = json!("b1");
    commit_events_inner(&mut conn, &[ev("d", 5000, "book.progressed", p)]).unwrap();
    assert_eq!(saved(&conn)["cfi"], "epubcfi(/6/2!/4/2/1:302)");
    // Same wall clock (distinct HLC counters, or the unique HLC index would
    // treat them as redeliveries): the further CFI start wins, an earlier
    // one loses.
    let mut p = at(300);
    p["locator"] = json!("epubcfi(/6/2!/4/2/1:303)");
    p["bookId"] = json!("b1");
    let mut further = ev("e", 5000, "book.progressed", p);
    further.hlc.counter = 1;
    commit_events_inner(&mut conn, &[further]).unwrap();
    assert_eq!(saved(&conn)["cfi"], "epubcfi(/6/2!/4/2/1:303)");
    let mut p = at(300);
    p["bookId"] = json!("b1");
    let mut earlier = ev("f", 5000, "book.progressed", p);
    earlier.hlc.counter = 2;
    commit_events_inner(&mut conn, &[earlier]).unwrap();
    assert_eq!(saved(&conn)["cfi"], "epubcfi(/6/2!/4/2/1:303)");
}

#[test]
fn upgrade_settles_the_last_observed_page_without_double_counting_or_rebuilding_legacy_data() {
    // Events are committed through today's rules, then the database is put
    // back into the v53 shape (`revert_to_v53`).
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("import", 1000, "b1", "Latest"),
            session_event("far", 2000, "b1", 60000, (1000, 2000), 10, Some(at(300))),
            session_event("near", 3000, "b1", 40000, (2000, 3000), 10, Some(at(200))),
        ],
    )
    .unwrap();
    revert_to_v53(&conn);
    // Recreate the v53 furthest-position projection and an unrelated legacy field.
    conn.execute("UPDATE books SET progress_json=?1,progress_percent=30,progress_observed_at=2000,author='Legacy author' WHERE id='b1'",
        params![json!({"currentLocation":300,"totalLocations":1000,"progressPercent":30,"cfi":at(300)["locator"]}).to_string()]).unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        200,
        "the page turned back to comes back"
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT progress_observed_at FROM books WHERE id='b1'"
        ),
        3000
    );
    assert_eq!(
        total_ms(&conn),
        100000,
        "recovery replays positions, not time"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT author FROM books WHERE id='b1'"),
        "Legacy author"
    );
    run_migrations(&mut conn).unwrap();
    assert_eq!(saved(&conn)["currentLocation"], 200);
    // A pre-v27 row carries a position but no clock: any logged observation settles it.
    conn.execute("UPDATE books SET progress_json=?1,progress_percent=90,progress_observed_at=NULL WHERE id='b1'",
        params![at(900).to_string()]).unwrap();
    let tx = conn.transaction().unwrap();
    super::super::apply::recover_logged_progress(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(saved(&conn)["currentLocation"], 200);
}

/// Turn a fully migrated database back into the v53 shape, keeping its rows,
/// so migrations v54+ run again as they would on an old library. Events are
/// committed BEFORE this (the current `apply_event` writes tables later
/// migrations add). Every schema-changing migration >= 54 is reverted here:
/// v55's column, v56's font tables/triggers, v57's column, v58/v59's bookmarks,
/// v60's conversation title, v64/v65's metadata and covers, v67's reminders,
/// v68's memory content key, v73's chat error code.
fn revert_to_v53(conn: &Connection) {
    conn.execute_batch(
        "ALTER TABLE ai_messages DROP COLUMN error_code;
         DROP INDEX ix_dormant_events_reason_hlc;
         DROP TABLE dormant_events;
         ALTER TABLE books DROP COLUMN progress_observed_counter;
         ALTER TABLE reading_sessions_pending DROP COLUMN position_counter;
         DROP TRIGGER trg_blob_remote_release_queue;
         DROP TRIGGER trg_blob_remote_release_revive;
         DROP TRIGGER trg_blob_remote_release_insert;
         DROP TABLE blob_remote_release;
         DROP TRIGGER trg_memories_content_key_insert;
         DROP TRIGGER trg_memories_content_key_update;
         DROP INDEX ix_memories_scope_content_key;
         ALTER TABLE memories DROP COLUMN content_key;
         DROP INDEX ix_reminders_book;
         DROP TABLE reminders;
         DROP TABLE book_covers;
         DROP INDEX ix_book_tags_key;
         DROP TABLE book_tags;
         DROP TABLE book_metadata;
         ALTER TABLE books DROP COLUMN metadata_extracted;
         ALTER TABLE books DROP COLUMN rating;
         ALTER TABLE books DROP COLUMN metadata_status;
         ALTER TABLE books DROP COLUMN source_path;
         DROP TRIGGER trg_user_font_removal_cleanup_delete;
         DROP TRIGGER trg_user_font_removal_cleanup_restore;
         DROP TABLE user_font_removal_cleanup;
         DROP TABLE user_fonts;
         DROP TABLE bookmarks;
         ALTER TABLE ai_conversations DROP COLUMN title;
         ALTER TABLE collections DROP COLUMN last_opened_at;
         DELETE FROM schema_migrations WHERE version >= 54;",
    )
    .unwrap();
}

#[test]
fn upgrade_defers_incomplete_log_replay_and_ignores_old_checkpoints() {
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("import", 1000, "b1", "Latest")]).unwrap();
    let checkpoint = create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    conn.execute(
        "UPDATE projection_checkpoints SET schema_version=53 WHERE id=?1",
        params![checkpoint.id],
    )
    .unwrap();
    assert!(super::super::checkpoints::newest_checkpoint(&conn)
        .unwrap()
        .is_none());
    // Upgrade an actual incomplete v53 schema. Do not erase its checkpoint-derived books.
    revert_to_v53(&conn);
    super::super::checkpoints::set_log_complete(&conn, false).unwrap();
    run_migrations(&mut conn).unwrap();
    assert!(super::super::events::projections_stale_conn(&conn).unwrap());
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 1);
    super::super::checkpoints::set_log_complete(&conn, true).unwrap();
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_some()
    );
}

#[test]
fn book_merge_and_upgrade_recovery_keep_the_last_read_position_with_aliases() {
    let mut conn = migrated_conn();
    let mut keeper = at(300);
    keeper["bookId"] = json!("b1");
    let mut merged = at(301);
    merged["bookId"] = json!("b2");
    commit_events_inner(
        &mut conn,
        &[
            imported("import", 1000, "b1", "Latest"),
            imported("duplicate", 1001, "b2", "Duplicate"),
            ev("keeper", 2000, "book.progressed", keeper),
            ev("merged", 2001, "book.progressed", merged),
            ev(
                "merge",
                3000,
                "book.merged",
                json!({"keepId":"b1","mergedId":"b2"}),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        301,
        "the record read last supplies the keeper's position"
    );
    conn.execute(
        "UPDATE books SET progress_json=?1,progress_percent=30,progress_observed_at=2000 WHERE id='b1'",
        params![at(300).to_string()],
    )
    .unwrap();
    revert_to_v53(&conn);
    run_migrations(&mut conn).unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        301,
        "history of the merged id settles the keeper"
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 1);

    // The other way round: the merged record is FURTHER but was read earlier.
    let mut conn = migrated_conn();
    let mut keeper = at(300);
    keeper["bookId"] = json!("b1");
    let mut merged = at(301);
    merged["bookId"] = json!("b2");
    commit_events_inner(
        &mut conn,
        &[
            imported("import", 1000, "b1", "Latest"),
            imported("duplicate", 1001, "b2", "Duplicate"),
            ev("merged", 2000, "book.progressed", merged),
            ev("keeper", 2001, "book.progressed", keeper),
            ev(
                "merge",
                3000,
                "book.merged",
                json!({"keepId":"b1","mergedId":"b2"}),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        300,
        "an earlier page on the merged record does not move the keeper"
    );
}

/// The `book.sessionRecorded` a bucket closes into, the way the reader's flush
/// drafts it (`draftFor` in platform/reading-session.ts): the bucket's
/// position, stamped with the clock that observed it.
fn flushed(id: &str, bucket: &ReadingSessionBucket, hlc: Hlc) -> EventRow {
    let wire = serde_json::to_value(bucket).unwrap();
    let mut progress = bucket.progress.clone();
    progress["observedAt"] = wire["positionAt"].clone();
    if let Some(counter) = wire.get("positionCounter").filter(|c| !c.is_null()) {
        progress["observedCounter"] = counter.clone();
    }
    let mut event = session_event(
        id,
        hlc.wall_ms,
        &bucket.book_id,
        bucket.ms,
        (bucket.started_at, bucket.last_at),
        bucket.local_hour,
        Some(progress),
    );
    event.payload["localDay"] = json!(bucket.local_day);
    event.hlc = hlc;
    event
}

#[test]
fn a_page_turned_after_syncing_wins_even_when_this_clock_lags_the_peer() {
    // The phone's clock runs ahead of the desktop's. It read on to page 300 at
    // its 10_000; the desktop pulled that, and the reader then turned BACK to
    // 200 on the desktop, whose clock read only 6_000. That turn happened after
    // the desktop saw the phone's page, so it is the last observed position.
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("import", 1_000, "b1", "Latest")]).unwrap();
    let mut phone = session_event(
        "phone",
        10_000,
        "b1",
        60_000,
        (5_000, 10_000),
        10,
        Some(observed(at(300), 10_000)),
    );
    phone.hlc.device_id = "phone".into();
    super::super::events::apply_remote_events_inner(&mut conn, &dir, &[phone], None).unwrap();
    assert_eq!(saved(&conn)["currentLocation"], 300);

    let bucket =
        reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 6_000, &at(200)).unwrap();
    // The web clock had observed the phone's stamp, so the flush sorts after it.
    let flush = flushed(
        "desktop",
        &bucket,
        Hlc {
            wall_ms: 10_000,
            counter: 1,
            device_id: "device-a".into(),
        },
    );
    reading_session_flush_inner(&mut conn, &[flush]).unwrap();
    assert_eq!(
        saved(&conn)["currentLocation"],
        200,
        "the turn made after seeing the phone's page is the last observed one"
    );
    let before = saved(&conn);
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(saved(&conn), before, "a replay agrees");
}

#[test]
fn a_device_whose_clock_fell_back_to_1970_still_records_the_page_it_turns() {
    // A tablet booted without network time reads 1970. Its log already holds
    // the desktop's page 300; the reader turns to 310 on the tablet.
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("import", 1_000, "b1", "Latest")]).unwrap();
    let mut desktop = session_event(
        "desktop",
        1_760_000_000_000,
        "b1",
        60_000,
        (1_759_999_000_000, 1_760_000_000_000),
        10,
        Some(observed(at(300), 1_760_000_000_000)),
    );
    desktop.hlc.device_id = "desktop".into();
    super::super::events::apply_remote_events_inner(&mut conn, &dir, &[desktop], None).unwrap();

    let bucket =
        reading_session_position_inner(&conn, "b1", "1970-01-01", 0, 5_000, &at(310)).unwrap();
    let flush = flushed(
        "tablet",
        &bucket,
        Hlc {
            wall_ms: 1_760_000_000_000,
            counter: 1,
            device_id: "device-a".into(),
        },
    );
    reading_session_flush_inner(&mut conn, &[flush]).unwrap();
    assert_eq!(saved(&conn)["currentLocation"], 310);
}

#[test]
fn the_shelf_row_carries_the_clock_its_position_was_observed_at() {
    // An open reader tells a newer place synced from another device from its
    // own position coming back by this clock, so the row states it as the
    // projection compared it: the peer's reading first, then this device's
    // turn noted after it, counter included.
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("import", 1_000, "b1", "Latest")]).unwrap();
    let book = get_book_inner(&conn, "b1").unwrap().unwrap();
    assert_eq!(
        (book.progress_observed_at, book.progress_observed_counter),
        (None, None),
        "a book never read has no observation"
    );

    let mut phone = session_event(
        "phone",
        10_000,
        "b1",
        60_000,
        (5_000, 10_000),
        10,
        Some(observed(at(300), 10_000)),
    );
    phone.hlc.device_id = "phone".into();
    super::super::events::apply_remote_events_inner(&mut conn, &dir, &[phone], None).unwrap();
    let book = get_book_inner(&conn, "b1").unwrap().unwrap();
    assert_eq!(
        (book.progress_observed_at, book.progress_observed_counter),
        (Some(10_000), None)
    );

    let bucket =
        reading_session_position_inner(&conn, "b1", "2026-09-07", 10, 6_000, &at(200)).unwrap();
    let flush = flushed(
        "desktop",
        &bucket,
        Hlc {
            wall_ms: 10_000,
            counter: 1,
            device_id: "device-a".into(),
        },
    );
    reading_session_flush_inner(&mut conn, &[flush]).unwrap();
    let book = get_book_inner(&conn, "b1").unwrap().unwrap();
    assert_eq!(book.progress["currentLocation"], 200);
    assert_eq!(
        (book.progress_observed_at, book.progress_observed_counter),
        (bucket.position_at, bucket.position_counter)
    );
    let listed = list_books_inner(&conn).unwrap();
    assert_eq!(listed[0].progress_observed_at, bucket.position_at);
}
