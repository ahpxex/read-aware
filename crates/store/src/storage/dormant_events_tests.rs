//! Events the log keeps but this build does not apply yet: a payload a newer
//! build wrote, and stamps from a clock far in the future.
use super::*;
use rusqlite::OptionalExtension;
use serde_json::json;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn title(conn: &Connection, book: &str) -> Option<String> {
    conn.query_row("SELECT title FROM books WHERE id=?1", [book], |r| r.get(0))
        .optional()
        .unwrap()
}

/// A classification with a narrativity value only a newer build knows.
fn newer_classification(id: &str, wall: i64, device: &str, book: &str) -> EventRow {
    ev_on(
        device,
        id,
        wall,
        "book.narrativityClassified",
        json!({ "bookId": book, "narrativity": "poetry" }),
    )
}

#[test]
fn a_pulled_page_lands_around_an_event_this_build_cannot_apply() {
    let (mut conn, dir) = conn_with_dir();
    let page = [
        ev_on(
            "desktop",
            "i1",
            1_000,
            "book.imported",
            imported("x", 1_000, "b1", "Dune").payload,
        ),
        newer_classification("c1", 1_001, "desktop", "b1"),
        edited("t1", 1_002, "desktop", "b1", "Dune Messiah"),
    ];
    let report = super::super::events::apply_remote_events_inner(&mut conn, &dir, &page, None)
        .expect("one unreadable event must not refuse the page");
    assert_eq!(report.appended, 3, "the log keeps every fact");
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune Messiah"));
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events WHERE id='c1'"),
        1
    );
    assert_eq!(
        scalar::<Option<String>>(&conn, "SELECT narrativity FROM books WHERE id='b1'"),
        None,
        "nothing half-applied"
    );

    // A straggler that sorts behind the page forces a replay, which walks
    // past the same event instead of failing.
    let straggler = ev_on(
        "phone",
        "s1",
        999,
        "collection.created",
        json!({ "collectionId": "c", "name": "Sci-fi" }),
    );
    let merge =
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[straggler], None)
            .expect("a replay over the event succeeds");
    assert!(merge.replayed);
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune Messiah"));
}

#[test]
fn a_far_future_stamp_does_not_drag_the_clock() {
    let (mut conn, dir) = conn_with_dir();
    let now = now_ms();
    let peer = edited("p1", now - 60_000, "phone", "b1", "Dune");
    let mut import = imported("i1", now - 120_000, "b1", "Dune");
    import.hlc.device_id = "phone".into();
    // A third device whose clock says ten years from now.
    let future = edited(
        "f1",
        now + 10 * 365 * 86_400_000,
        "tablet",
        "b1",
        "From the future",
    );
    super::super::events::apply_remote_events_inner(&mut conn, &dir, &[import, peer, future], None)
        .unwrap();
    let (wall, _) = log_frontier(&conn).unwrap().unwrap();
    assert!(
        wall < now + super::super::dormant::MAX_CLOCK_DRIFT_MS,
        "the frontier this device mints after stays near real time (got {wall})"
    );
    assert_eq!(
        title(&conn, "b1").as_deref(),
        Some("Dune"),
        "the far-future edit waits for its time"
    );
}

fn dormant_reason(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT reason FROM dormant_events WHERE event_id=?1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .unwrap()
}

/// Pins this thread's wall clock for the dormancy rules, restored on drop.
struct WallClock;
impl WallClock {
    fn at(now: i64) -> Self {
        super::super::dormant::set_wall_now_for_test(Some(now));
        WallClock
    }
}
impl Drop for WallClock {
    fn drop(&mut self) {
        super::super::dormant::set_wall_now_for_test(None);
    }
}

const DAY: i64 = 86_400_000;
const T0: i64 = 1_760_000_000_000;

#[test]
fn an_event_an_older_build_deferred_takes_effect_in_log_order_after_the_update() {
    let (mut conn, dir) = conn_with_dir();
    let import = ev_on(
        "desktop",
        "i1",
        1_000,
        "book.imported",
        imported("x", 1_000, "b1", "Dune").payload,
    );
    let classified = ev_on(
        "desktop",
        "c1",
        1_002,
        "book.narrativityClassified",
        json!({ "bookId": "b1", "narrativity": "narrative" }),
    );
    super::super::events::apply_remote_events_inner(&mut conn, &dir, &[import], None).unwrap();
    // What an older build left behind: the event in the log, its verdict
    // recorded, the projection without it — and a checkpoint cut after it.
    {
        let tx = conn.transaction().unwrap();
        insert_event_row(&tx, &classified, EventSource::Remote).unwrap();
        super::super::dormant::record(
            &tx,
            &classified,
            "unsupported",
            "event book.narrativityClassified: invalid narrativity",
        )
        .unwrap();
        tx.commit().unwrap();
    }
    commit_events_inner(
        &mut conn,
        &[edited("t1", 1_003, "device-a", "b1", "Dune Messiah")],
    )
    .unwrap();
    create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    assert_eq!(
        scalar::<Option<String>>(&conn, "SELECT narrativity FROM books WHERE id='b1'"),
        None
    );

    // The updated build reconsiders it at boot or the next pull.
    let report = super::super::events::finalize_staged_events_inner(&mut conn, &dir)
        .unwrap()
        .expect("a replay ran");
    assert_eq!(report.events_dormant, 0);
    assert_eq!(
        scalar::<Option<String>>(&conn, "SELECT narrativity FROM books WHERE id='b1'").as_deref(),
        Some("narrative")
    );
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune Messiah"));
    assert_eq!(dormant_reason(&conn, "c1"), None);
    assert!(!super::super::events::projections_stale_conn(&conn).unwrap());
    // Nothing left to settle: the next pull start is a no-op.
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
}

#[test]
fn an_event_this_build_still_cannot_apply_stays_dormant_without_replaying_every_pull() {
    let (mut conn, dir) = conn_with_dir();
    let page = [
        ev_on(
            "desktop",
            "i1",
            1_000,
            "book.imported",
            imported("x", 1_000, "b1", "Dune").payload,
        ),
        newer_classification("c1", 1_001, "desktop", "b1"),
        ev_on(
            "desktop",
            "u1",
            1_002,
            "book.teleported",
            json!({ "bookId": "b1" }),
        ),
    ];
    let report =
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &page, None).unwrap();
    assert_eq!(report.dormant, 2);
    assert_eq!(dormant_reason(&conn, "c1").as_deref(), Some("unsupported"));
    assert_eq!(dormant_reason(&conn, "u1").as_deref(), Some("unsupported"));
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
    // Local writes still follow the newest event the projections reflect.
    let tx = conn.transaction().unwrap();
    let stamps = next_local_stamps(&tx, 1).unwrap();
    assert!(stamps[0].wall_ms >= 1_000);
}

#[test]
fn a_far_future_edit_waits_for_its_time_then_sorts_where_its_stamp_says() {
    let _clock = WallClock::at(T0);
    let (mut conn, dir) = conn_with_dir();
    let mut import = imported("i1", T0 - 60_000, "b1", "Dune");
    import.hlc.device_id = "phone".into();
    let future = edited("f1", T0 + 10 * DAY, "tablet", "b1", "From the future");
    let report =
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[import, future], None)
            .unwrap();
    assert_eq!(report.dormant, 1);
    assert_eq!(dormant_reason(&conn, "f1").as_deref(), Some("ahead"));
    // A local edit made now is applied, and the clock it was minted from
    // stayed at real time.
    let tx = conn.transaction().unwrap();
    let stamp = next_local_stamps(&tx, 1).unwrap().remove(0);
    drop(tx);
    assert!(stamp.wall_ms < T0 + DAY);
    commit_events_inner(&mut conn, &[edited("mine", T0, "device-a", "b1", "Mine")]).unwrap();
    assert_eq!(title(&conn, "b1").as_deref(), Some("Mine"));
    // Nine days on it is still too early; ten days on, its time has come.
    drop(_clock);
    let _clock = WallClock::at(T0 + 9 * DAY - 1);
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
    drop(_clock);
    let _clock = WallClock::at(T0 + 9 * DAY + 1);
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_some()
    );
    assert_eq!(title(&conn, "b1").as_deref(), Some("From the future"));
    assert_eq!(dormant_reason(&conn, "f1"), None);
}

#[test]
fn a_device_whose_clock_reads_1970_still_applies_what_its_peers_wrote() {
    let _clock = WallClock::at(0);
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("i1", T0, "b1", "Dune")]).unwrap();
    // Its own clock says 1970, the log says T0: the peer's edit three hours
    // later is honest time, not a stamp from the future.
    let peer = edited("p1", T0 + 3 * 3_600_000, "phone", "b1", "Dune Messiah");
    let report =
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[peer], None).unwrap();
    assert_eq!(report.dormant, 0);
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune Messiah"));
    // And reconsidering at boot hides nothing on the strength of this clock.
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune Messiah"));
}

#[test]
fn a_device_that_wrote_with_its_clock_years_ahead_rejoins_real_time_once_it_is_fixed() {
    let (mut conn, dir) = conn_with_dir();
    let years = 20 * 365 * DAY;
    {
        // The date was set twenty years ahead while the reader renamed a book.
        let _clock = WallClock::at(T0 + years);
        let mut import = imported("i1", T0 - 60_000, "b1", "Dune");
        import.hlc.device_id = "phone".into();
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[import], None).unwrap();
        commit_events_inner(
            &mut conn,
            &[edited(
                "mine",
                T0 + years,
                "device-a",
                "b1",
                "Renamed in 2045",
            )],
        )
        .unwrap();
        assert_eq!(title(&conn, "b1").as_deref(), Some("Renamed in 2045"));
    }
    // Back on real time, its own far-future write waits like everyone else's
    // copy of it does, and its clock returns to the present.
    let _clock = WallClock::at(T0);
    super::super::events::finalize_staged_events_inner(&mut conn, &dir)
        .unwrap()
        .expect("the projections are settled again");
    assert_eq!(dormant_reason(&conn, "mine").as_deref(), Some("ahead"));
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune"));
    let (wall, _) = log_frontier(&conn).unwrap().unwrap();
    assert!(wall < T0 + DAY, "the clock frontier is back near real time");
}

#[test]
fn a_single_device_log_never_hides_its_own_writes_on_its_clock_alone() {
    // With no other device's events to compare with, a clock that jumped back
    // cannot tell whether the log or the clock is wrong; nothing is hidden.
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("i1", T0 + 365 * DAY, "b1", "Dune")]).unwrap();
    let _clock = WallClock::at(T0);
    assert!(
        super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .is_none()
    );
    assert_eq!(title(&conn, "b1").as_deref(), Some("Dune"));
}

#[test]
fn a_storage_failure_still_fails_the_merge_and_logs_nothing() {
    let (mut conn, dir) = conn_with_dir();
    conn.execute_batch("ALTER TABLE collections RENAME TO collections_unavailable")
        .unwrap();
    let created = ev_on(
        "phone",
        "k1",
        1_000,
        "collection.created",
        json!({ "collectionId": "c", "name": "Sci-fi" }),
    );
    assert!(
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &[created], None).is_err()
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        0
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM dormant_events"),
        0
    );
}
