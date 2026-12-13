use super::super::{
    apply_connection_pragmas, commit_events_inner, events::verify_inner, register_sql_functions,
    run_migrations, Db, EventRow, Hlc,
};
use super::*;
use serde_json::json;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn event(id: &str, counter: i64, kind: &str, origin: Option<&str>, payload: Value) -> EventRow {
    EventRow {
        id: id.into(),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: "test".into(),
        },
        schema_version: None,
        aggregate_type: None,
        aggregate_id: None,
        actor_id: None,
        origin: origin.map(str::to_owned),
        created_at: None,
        payload,
    }
}

fn ts(value: &str) -> Timestamp {
    value.parse().unwrap()
}

fn zone(name: &str) -> TimeZone {
    TimeZone::get(name).unwrap()
}

fn weekly(time: &str, weekdays: &[i64]) -> Schedule {
    Schedule::parse(&json!({ "kind": "weekly", "time": time, "weekdays": weekdays })).unwrap()
}

#[test]
fn reminders_project_create_update_toggle_remove_and_replay() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            event(
                "c1",
                1,
                "reminder.created",
                Some("agent"),
                json!({
                    "reminderId": "r1",
                    "title": "  Read   tonight ",
                    "schedule": { "kind": "weekly", "time": "21:00", "weekdays": [7, 1, 3, 1] },
                    "alarm": false,
                }),
            ),
            event(
                "c2",
                2,
                "reminder.created",
                None,
                json!({
                    "reminderId": "r2",
                    "title": "Finish chapter",
                    "note": "the long one",
                    "schedule": { "kind": "once", "at": "2030-01-02T03:04:05+08:00" },
                    "alarm": true,
                }),
            ),
            event(
                "u1",
                3,
                "reminder.updated",
                None,
                json!({
                    "reminderId": "r1",
                    "title": "Read every night",
                    "schedule": { "kind": "weekly", "time": "21:30", "weekdays": [1, 2, 3, 4, 5, 6, 7] },
                    "alarm": true,
                }),
            ),
            event(
                "e1",
                4,
                "reminder.enabledSet",
                None,
                json!({ "reminderId": "r2", "enabled": false }),
            ),
        ],
    )
    .unwrap();
    let rows = reminders_list_inner(&conn, ts("2029-12-31T00:00:00Z"), &TimeZone::UTC).unwrap();
    assert_eq!(rows.len(), 2);
    let r1 = &rows[0];
    assert_eq!(r1.title, "Read every night");
    assert!(r1.alarm);
    assert_eq!(
        r1.origin, "agent",
        "the creating actor is kept through updates"
    );
    assert_eq!(
        r1.schedule,
        json!({ "kind": "weekly", "time": "21:30", "weekdays": [1, 2, 3, 4, 5, 6, 7] })
    );
    assert_eq!(r1.next_at.as_deref(), Some("2029-12-31T21:30:00.000Z"));
    let r2 = &rows[1];
    assert_eq!(r2.origin, "user");
    assert_eq!(r2.note.as_deref(), Some("the long one"));
    assert_eq!(
        r2.schedule,
        json!({ "kind": "once", "at": "2030-01-01T19:04:05.000Z" }),
        "a one-off instant is stored in UTC"
    );
    assert!(!r2.enabled);
    assert_eq!(r2.next_at, None, "a disabled reminder rings nowhere");

    commit_events_inner(
        &mut conn,
        &[event(
            "d1",
            5,
            "reminder.removed",
            None,
            json!({ "reminderId": "r1" }),
        )],
    )
    .unwrap();
    assert!(reminder_get_inner(&conn, "r1").unwrap().is_none());
    // A replay rebuilds exactly what the live commits projected.
    let db = Db::new(conn);
    let report = verify_inner(&db).unwrap();
    assert!(report.consistent, "{:?}", report.drift);
}

#[test]
fn weekdays_are_canonical_sorted_and_unique() {
    assert_eq!(
        weekly("07:05", &[7, 1, 3, 1]).to_json(),
        json!({ "kind": "weekly", "time": "07:05", "weekdays": [1, 3, 7] })
    );
}

#[test]
fn malformed_reminders_never_commit() {
    let bad = [
        json!({ "reminderId": "x", "title": " ", "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z" } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "once", "at": "tomorrow" } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "weekly", "time": "24:00", "weekdays": [1] } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "weekly", "time": "9:00", "weekdays": [1] } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "weekly", "time": "09:00", "weekdays": [] } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "weekly", "time": "09:00", "weekdays": [0] } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "daily", "time": "09:00" } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z", "extra": 1 } }),
        json!({ "reminderId": "x", "title": "t", "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z" }, "alarm": "yes" }),
        json!({ "reminderId": "x", "title": "x".repeat(121), "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z" } }),
        json!({ "reminderId": "x", "title": "t", "note": "n".repeat(1001), "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z" } }),
    ];
    let mut conn = conn();
    for (i, payload) in bad.into_iter().enumerate() {
        let error = commit_events_inner(
            &mut conn,
            &[event(
                &format!("b{i}"),
                i as i64,
                "reminder.created",
                None,
                payload,
            )],
        )
        .unwrap_err();
        assert_eq!(error.code, "reminders/invalid-input", "case {i}");
    }
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn reminders_follow_their_book_through_merge_and_removal() {
    let mut conn = conn();
    let import = |id: &str, book: &str, counter: i64| {
        event(
            id,
            counter,
            "book.imported",
            None,
            json!({ "bookId": book, "title": book, "format": "epub", "fileName": "b.epub" }),
        )
    };
    let reminder = |id: &str, counter: i64, reminder: &str, book: &str| {
        event(
            id,
            counter,
            "reminder.created",
            None,
            json!({
                "reminderId": reminder,
                "title": "Read",
                "schedule": { "kind": "once", "at": "2030-01-01T00:00:00Z" },
                "bookId": book,
            }),
        )
    };
    commit_events_inner(
        &mut conn,
        &[
            import("i1", "b1", 0),
            import("i2", "b2", 1),
            reminder("c1", 2, "r1", "b2"),
            event(
                "m1",
                3,
                "book.merged",
                None,
                json!({ "keepId": "b1", "mergedId": "b2" }),
            ),
            // A late reminder from a device that had not seen the merge.
            reminder("c2", 4, "r2", "b2"),
        ],
    )
    .unwrap();
    let book_of =
        |conn: &Connection, id: &str| reminder_get_inner(conn, id).unwrap().unwrap().book_id;
    assert_eq!(book_of(&conn, "r1").as_deref(), Some("b1"));
    assert_eq!(book_of(&conn, "r2").as_deref(), Some("b1"));
    commit_events_inner(
        &mut conn,
        &[event(
            "d1",
            5,
            "book.removed",
            None,
            json!({ "bookId": "b1" }),
        )],
    )
    .unwrap();
    assert_eq!(book_of(&conn, "r1"), None, "the reminder outlives its book");
    let db = Db::new(conn);
    let report = verify_inner(&db).unwrap();
    assert!(report.consistent, "{:?}", report.drift);
}

#[test]
fn a_one_off_rings_once_and_only_in_the_future() {
    let once = Schedule::parse(&json!({ "kind": "once", "at": "2030-01-01T12:00:00Z" })).unwrap();
    let at = ts("2030-01-01T12:00:00Z");
    assert_eq!(
        once.next_after(ts("2030-01-01T11:59:59Z"), &TimeZone::UTC),
        Some(at)
    );
    // Strictly after: the instant itself has already rung.
    assert_eq!(once.next_after(at, &TimeZone::UTC), None);
    assert_eq!(
        once.between(
            ts("2029-01-01T00:00:00Z"),
            ts("2031-01-01T00:00:00Z"),
            &TimeZone::UTC,
            10
        ),
        vec![at]
    );
}

#[test]
fn a_weekly_schedule_rings_at_local_wall_time() {
    let tz = zone("Asia/Shanghai");
    // 2030-01-07 is a Monday.
    let mon_wed = weekly("21:00", &[1, 3]);
    // Before Monday's time: Monday 21:00 local = 13:00 UTC.
    assert_eq!(
        mon_wed.next_after(ts("2030-01-07T12:00:00Z"), &tz),
        Some(ts("2030-01-07T13:00:00Z"))
    );
    // Exactly at it: the next one is Wednesday.
    assert_eq!(
        mon_wed.next_after(ts("2030-01-07T13:00:00Z"), &tz),
        Some(ts("2030-01-09T13:00:00Z"))
    );
    // After Wednesday's: the following Monday.
    assert_eq!(
        mon_wed.next_after(ts("2030-01-09T13:00:01Z"), &tz),
        Some(ts("2030-01-14T13:00:00Z"))
    );
    // A single weekday whose time already passed today rings a week later.
    let monday = weekly("09:00", &[1]);
    assert_eq!(
        monday.next_after(ts("2030-01-07T02:00:00Z"), &tz),
        Some(ts("2030-01-14T01:00:00Z"))
    );
    assert_eq!(
        weekly("21:00", &[1, 2, 3, 4, 5, 6, 7])
            .between(
                ts("2030-01-07T00:00:00Z"),
                ts("2030-01-10T00:00:00Z"),
                &tz,
                10
            )
            .len(),
        3
    );
}

#[test]
fn wall_time_rings_across_dst_changes() {
    let tz = zone("America/New_York");
    // 2030-03-10 (Sunday): 02:00 → 03:00. 02:30 does not exist; it rings at
    // the first instant after the gap, 03:30 EDT = 07:30 UTC.
    assert_eq!(
        weekly("02:30", &[7]).next_after(ts("2030-03-09T12:00:00Z"), &tz),
        Some(ts("2030-03-10T07:30:00Z"))
    );
    // 2030-11-03 (Sunday): 02:00 → 01:00. 01:30 happens twice; it rings once,
    // at the earlier (EDT) instant, 05:30 UTC.
    let fold = weekly("01:30", &[7]);
    assert_eq!(
        fold.between(
            ts("2030-11-02T12:00:00Z"),
            ts("2030-11-04T00:00:00Z"),
            &tz,
            10
        ),
        vec![ts("2030-11-03T05:30:00Z")]
    );
    // The usual wall time on either side of the change.
    assert_eq!(
        weekly("21:00", &[6]).next_after(ts("2030-03-02T00:00:00Z"), &tz),
        Some(ts("2030-03-03T02:00:00Z"))
    );
    assert_eq!(
        weekly("21:00", &[6]).next_after(ts("2030-03-11T00:00:00Z"), &tz),
        Some(ts("2030-03-17T01:00:00Z"))
    );
}

#[test]
fn occurrences_between_merges_reminders_in_time_order() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            event(
                "c1",
                1,
                "reminder.created",
                None,
                json!({ "reminderId": "a", "title": "A", "schedule": { "kind": "weekly", "time": "10:00", "weekdays": [1, 2, 3, 4, 5, 6, 7] } }),
            ),
            event(
                "c2",
                2,
                "reminder.created",
                None,
                json!({ "reminderId": "b", "title": "B", "schedule": { "kind": "once", "at": "2030-01-01T09:00:00Z" } }),
            ),
            event(
                "c3",
                3,
                "reminder.created",
                None,
                json!({ "reminderId": "c", "title": "C", "schedule": { "kind": "once", "at": "2030-01-01T09:30:00Z" } }),
            ),
            event(
                "e1",
                4,
                "reminder.enabledSet",
                None,
                json!({ "reminderId": "c", "enabled": false }),
            ),
        ],
    )
    .unwrap();
    let due = occurrences_between(
        &conn,
        ts("2030-01-01T00:00:00Z"),
        ts("2030-01-02T23:00:00Z"),
        &TimeZone::UTC,
        8,
    )
    .unwrap();
    let got: Vec<(String, String)> = due
        .iter()
        .map(|o| (o.reminder.id.clone(), format_instant(o.at)))
        .collect();
    assert_eq!(
        got,
        vec![
            ("b".into(), "2030-01-01T09:00:00.000Z".into()),
            ("a".into(), "2030-01-01T10:00:00.000Z".into()),
            ("a".into(), "2030-01-02T10:00:00.000Z".into()),
        ]
    );
}
