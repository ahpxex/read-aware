use super::*;
use crate::storage::{
    apply_connection_pragmas, commit_events_inner, register_sql_functions, run_migrations,
    EventRow, Hlc,
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicI64, Ordering};

/// HLC counters: events stamped at the same wall time must still be distinct.
static COUNTER: AtomicI64 = AtomicI64::new(0);

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn ts(value: &str) -> Timestamp {
    value.parse().unwrap()
}

/// Commit one reminder event stamped at `at` (its HLC wall time is the row's
/// `updatedAt`).
fn commit(conn: &mut Connection, id: &str, kind: &str, at: &str, payload: Value) {
    let wall_ms = ts(at).as_millisecond();
    commit_events_inner(
        conn,
        &[EventRow {
            id: id.into(),
            event_type: kind.into(),
            hlc: Hlc {
                wall_ms,
                counter: COUNTER.fetch_add(1, Ordering::Relaxed),
                device_id: "test".into(),
            },
            schema_version: None,
            aggregate_type: None,
            aggregate_id: None,
            actor_id: None,
            origin: None,
            created_at: None,
            payload,
        }],
    )
    .unwrap();
}

fn daily(conn: &mut Connection, id: &str, time: &str, at: &str) {
    commit(
        conn,
        &format!("c-{id}"),
        "reminder.created",
        at,
        json!({
            "reminderId": id,
            "title": format!("Reminder {id}"),
            "schedule": { "kind": "weekly", "time": time, "weekdays": [1, 2, 3, 4, 5, 6, 7] },
        }),
    );
}

#[test]
fn the_first_sweep_only_marks_where_this_device_starts() {
    let mut conn = conn();
    daily(&mut conn, "a", "09:00", "2030-01-01T00:00:00Z");
    let mut state = DeliveryState::default();
    let sweep = sweep(
        &conn,
        &mut state,
        ts("2030-01-05T12:00:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(sweep.due.is_empty() && sweep.missed.is_empty());
    assert!(sweep.changed);
    assert_eq!(state.swept_at.as_deref(), Some("2030-01-05T12:00:00.000Z"));
    assert_eq!(sweep.next_at, Some(ts("2030-01-06T09:00:00Z")));
}

#[test]
fn on_time_rings_late_is_missed_and_a_quiet_sweep_writes_nothing() {
    let mut conn = conn();
    daily(&mut conn, "a", "09:00", "2030-01-01T00:00:00Z");
    let mut state = DeliveryState {
        swept_at: Some("2030-01-02T08:00:00.000Z".into()),
        ..Default::default()
    };
    // A quiet sweep before 09:00 changes nothing.
    let quiet = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T08:30:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(!quiet.changed && quiet.due.is_empty());
    assert_eq!(state.swept_at.as_deref(), Some("2030-01-02T08:00:00.000Z"));
    // Two minutes late still rings.
    let on_time = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T09:02:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert_eq!(on_time.due.len(), 1);
    assert_eq!(on_time.due[0].1, ts("2030-01-02T09:00:00Z"));
    assert!(on_time.changed);
    // Asleep over the next two: both are missed, none ring.
    let woke = sweep(
        &conn,
        &mut state,
        ts("2030-01-04T12:00:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(woke.due.is_empty());
    let missed: Vec<&str> = woke.missed.iter().map(|m| m.at.as_str()).collect();
    assert_eq!(
        missed,
        ["2030-01-03T09:00:00.000Z", "2030-01-04T09:00:00.000Z"]
    );
    assert_eq!(state.missed.len(), 2);
    // Swept past them: they never come back.
    let again = sweep(
        &conn,
        &mut state,
        ts("2030-01-04T12:01:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(again.missed.is_empty() && !again.changed);
}

#[test]
fn a_reminder_never_rings_for_a_moment_before_it_was_set() {
    let mut conn = conn();
    // Created at 10:00 with a 09:00 time: today's 09:00 is not its occurrence.
    daily(&mut conn, "a", "09:00", "2030-01-02T10:00:00Z");
    let mut state = DeliveryState {
        swept_at: Some("2030-01-02T08:00:00.000Z".into()),
        ..Default::default()
    };
    let sweep = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T10:01:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(sweep.due.is_empty() && sweep.missed.is_empty() && !sweep.changed);
    assert_eq!(sweep.next_at, Some(ts("2030-01-03T09:00:00Z")));
}

#[test]
fn a_device_that_takes_no_reminders_passes_them_over_once() {
    let mut conn = conn();
    daily(&mut conn, "a", "09:00", "2030-01-01T00:00:00Z");
    let mut state = DeliveryState {
        swept_at: Some("2030-01-02T08:00:00.000Z".into()),
        ..Default::default()
    };
    let first = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T09:01:00Z"),
        &TimeZone::UTC,
        false,
    )
    .unwrap();
    assert!(first.due.is_empty() && first.missed.is_empty());
    assert!(first.changed, "the passed-over occurrence moves the record");
    let second = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T09:02:00Z"),
        &TimeZone::UTC,
        false,
    )
    .unwrap();
    assert!(!second.changed, "and nothing else does");
}

#[test]
fn snoozes_ring_once_on_this_device() {
    let mut conn = conn();
    commit(
        &mut conn,
        "c",
        "reminder.created",
        "2030-01-01T00:00:00Z",
        json!({ "reminderId": "a", "title": "Wake", "alarm": true, "schedule": { "kind": "once", "at": "2030-01-02T07:00:00Z" } }),
    );
    let mut state = DeliveryState {
        swept_at: Some("2030-01-02T06:00:00.000Z".into()),
        ..Default::default()
    };
    let rang = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T07:00:30Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert_eq!(rang.due.len(), 1);
    assert!(rang.due[0].0.alarm);
    snooze(&mut state, "a", ts("2030-01-02T07:10:00Z"));
    let quiet = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T07:05:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert_eq!(quiet.next_at, Some(ts("2030-01-02T07:10:00Z")));
    assert!(quiet.due.is_empty());
    let again = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T07:10:01Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert_eq!(again.due.len(), 1);
    assert!(state.snoozes.is_empty());
    let after = sweep(
        &conn,
        &mut state,
        ts("2030-01-02T07:20:00Z"),
        &TimeZone::UTC,
        true,
    )
    .unwrap();
    assert!(after.due.is_empty() && after.next_at.is_none());
}

#[test]
fn the_state_round_trips_through_app_kv() {
    let conn = conn();
    assert_eq!(
        DeliveryState::read(&conn).unwrap(),
        DeliveryState::default()
    );
    let state = DeliveryState {
        swept_at: Some("2030-01-02T06:00:00.000Z".into()),
        missed: vec![DeliveredOccurrence {
            reminder_id: "a".into(),
            title: "A".into(),
            book_id: None,
            at: "2030-01-01T06:00:00.000Z".into(),
        }],
        snoozes: vec![],
        os_plan: Some("abc".into()),
        reading: crate::reading_notifications::ReadingState {
            swept_at: Some("2030-01-02T06:00:00.000Z".into()),
            settings: Some("daily=true".into()),
            settings_at: Some("2030-01-01T06:00:00.000Z".into()),
            sent_on: Some("2030-01-01".into()),
            os_plan: Some("def".into()),
            planned: vec![crate::reading_notifications::Planned {
                date: "2030-01-03".into(),
                at: "2030-01-03T21:00:00.000Z".into(),
            }],
        },
    };
    state.write(&conn).unwrap();
    assert_eq!(DeliveryState::read(&conn).unwrap(), state);
    conn.execute("UPDATE app_kv SET value_json = 'nonsense'", [])
        .unwrap();
    assert_eq!(
        DeliveryState::read(&conn).unwrap(),
        DeliveryState::default()
    );
}

/// The record a mobile pass re-reads after planning: an earlier plan held,
/// with a reading notice the OS has shown since.
fn planned_state() -> DeliveryState {
    DeliveryState {
        os_plan: Some("old-reminders".into()),
        // A snooze that landed while the OS was being re-planned.
        snoozes: vec![Snooze {
            reminder_id: "r1".into(),
            at: "2030-01-02T07:10:00.000Z".into(),
        }],
        reading: crate::reading_notifications::ReadingState {
            os_plan: Some("old-reading".into()),
            planned: vec![crate::reading_notifications::Planned {
                date: "2030-01-01".into(),
                at: "2030-01-01T21:00:00.000Z".into(),
            }],
            ..Default::default()
        },
        ..Default::default()
    }
}

#[test]
fn a_plan_the_os_refused_leaves_the_record_unwritten() {
    let current = planned_state();
    // Both plans refused (or one refused and the other not re-planned): no
    // write, so no commit wakes the worker to retry at once.
    assert_eq!(
        after_os_plans(&current, None, None, ts("2030-01-02T08:00:00Z")),
        None
    );
    // Taking what is already recorded changes nothing either.
    let notices: Vec<Notice> = Vec::new();
    let unchanged = DeliveryState {
        reading: crate::reading_notifications::ReadingState {
            os_plan: Some("same".into()),
            ..Default::default()
        },
        os_plan: Some("same".into()),
        ..Default::default()
    };
    assert_eq!(
        after_os_plans(
            &unchanged,
            Some("same".into()),
            Some(("same".into(), &notices)),
            ts("2030-01-02T08:00:00Z")
        ),
        None
    );
}

#[test]
fn a_plan_the_os_took_records_its_fingerprint_and_nothing_else() {
    let current = planned_state();
    let now = ts("2030-01-02T08:00:00Z");
    let next = after_os_plans(&current, Some("new-reminders".into()), None, now)
        .expect("an accepted plan is written");
    assert_eq!(
        next,
        DeliveryState {
            os_plan: Some("new-reminders".into()),
            ..current.clone()
        }
    );

    // The reading plan, taken on its own: its notices replace the held plan,
    // and the one the OS showed meanwhile counts as that day's notice.
    let notice = crate::reading_notifications::Notice {
        kind: crate::reading_notifications::Kind::Daily,
        date: "2030-01-02".parse().unwrap(),
        at: ts("2030-01-02T21:00:00Z"),
        title: "Read tonight".into(),
        body: String::new(),
        open: crate::reading_notifications::Open::Stats,
    };
    let notices = vec![notice];
    let next = after_os_plans(&current, None, Some(("new-reading".into(), &notices)), now)
        .expect("an accepted plan is written");
    assert_eq!(next.os_plan, current.os_plan);
    assert_eq!(next.snoozes, current.snoozes);
    assert_eq!(next.reading.os_plan.as_deref(), Some("new-reading"));
    assert_eq!(next.reading.sent_on.as_deref(), Some("2030-01-01"));
    assert_eq!(
        next.reading.planned,
        vec![crate::reading_notifications::Planned {
            date: "2030-01-02".into(),
            at: "2030-01-02T21:00:00.000Z".into(),
        }]
    );
}

#[test]
fn the_os_plan_is_stable_soonest_first_and_bounded() {
    let mut conn = conn();
    // The book one reminder opens (a reminder links only a book that exists).
    commit(
        &mut conn,
        "i",
        "book.imported",
        "2030-01-01T00:00:00Z",
        json!({ "bookId": "b1", "title": "B", "format": "epub", "fileName": "b.epub" }),
    );
    daily(&mut conn, "daily", "21:00", "2030-01-01T00:00:00Z");
    commit(
        &mut conn,
        "w",
        "reminder.created",
        "2030-01-01T00:00:00Z",
        json!({ "reminderId": "weekly", "title": "W", "note": "n", "schedule": { "kind": "weekly", "time": "08:30", "weekdays": [1, 5] } }),
    );
    commit(
        &mut conn,
        "o",
        "reminder.created",
        "2030-01-01T00:00:00Z",
        json!({ "reminderId": "once", "title": "O", "bookId": "b1", "schedule": { "kind": "once", "at": "2030-01-07T10:00:00Z" } }),
    );
    commit(
        &mut conn,
        "p",
        "reminder.created",
        "2030-01-01T00:00:00Z",
        json!({ "reminderId": "past", "title": "P", "schedule": { "kind": "once", "at": "2030-01-01T10:00:00Z" } }),
    );
    let state = DeliveryState::default();
    // 2030-01-07 is a Monday; now is Monday 09:00 UTC.
    let now = ts("2030-01-07T09:00:00Z");
    let plan = os_plan(&conn, &state, now, &TimeZone::UTC, 64).unwrap();
    let summary: Vec<(&str, Trigger)> = plan
        .iter()
        .map(|r| (r.reminder_id.as_str(), r.trigger.clone()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("once", Trigger::At(ts("2030-01-07T10:00:00Z"))),
            (
                "daily",
                Trigger::Repeating {
                    weekday: None,
                    hour: 21,
                    minute: 0
                }
            ),
            (
                "weekly",
                Trigger::Repeating {
                    weekday: Some(5),
                    hour: 8,
                    minute: 30
                }
            ),
            (
                "weekly",
                Trigger::Repeating {
                    weekday: Some(1),
                    hour: 8,
                    minute: 30
                }
            ),
        ],
        "soonest first; Monday's 08:30 already passed, so it is the latest"
    );
    assert_eq!(plan[0].book_id.as_deref(), Some("b1"));
    assert_ne!(plan[2].id, plan[3].id);
    assert_eq!(plan[1].id, request_id("daily", "daily"));
    // The same plan twice hashes the same; a change of zone does not.
    let tz = TimeZone::get("Asia/Shanghai").unwrap();
    assert_eq!(
        plan_fingerprint(&plan, &TimeZone::UTC, ""),
        plan_fingerprint(
            &os_plan(&conn, &state, now, &TimeZone::UTC, 64).unwrap(),
            &TimeZone::UTC,
            ""
        )
    );
    assert_ne!(
        plan_fingerprint(&plan, &TimeZone::UTC, ""),
        plan_fingerprint(&plan, &tz, "")
    );
    assert_eq!(
        os_plan(&conn, &state, now, &TimeZone::UTC, 2)
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn iso_weekdays_map_to_sunday_first_numbering() {
    assert_eq!(sunday_first_weekday(7), 1, "Sunday");
    assert_eq!(sunday_first_weekday(1), 2, "Monday");
    assert_eq!(sunday_first_weekday(6), 7, "Saturday");
}

#[test]
fn plugin_notification_ids_never_meet_reminder_ids() {
    for n in 0..2000 {
        let reminder = request_id(&format!("reminder-{n}"), "once");
        let plugin = plugin_notification_id("com.example.plugin", &format!("nonce-{n}"));
        assert!((1..0x4000_0000).contains(&reminder), "{reminder}");
        assert!((0x4000_0000..=i32::MAX).contains(&plugin), "{plugin}");
    }
}

fn os_request(id: i32, trigger: Trigger) -> OsRequest {
    OsRequest {
        id,
        reminder_id: format!("r{id}"),
        title: "Read".into(),
        body: None,
        book_id: Some("b".into()),
        alarm: true,
        trigger,
    }
}

fn labels(snooze_minutes: u32) -> AlarmLabels {
    AlarmLabels {
        stop: "Stop".into(),
        snooze: "Snooze".into(),
        snooze_minutes,
        channel: "Alarms".into(),
        reminder_channel: "Reminders".into(),
    }
}

#[test]
fn native_alarm_plan_carries_instants_in_ms_and_sunday_first_weekdays() {
    let once = os_request(1, Trigger::At(ts("2027-01-15T08:00:00Z")));
    let weekly = OsRequest {
        alarm: false,
        ..os_request(
            2,
            Trigger::Repeating {
                weekday: Some(7),
                hour: 7,
                minute: 30,
            },
        )
    };
    let daily = os_request(
        3,
        Trigger::Repeating {
            weekday: None,
            hour: 21,
            minute: 0,
        },
    );
    let plan: Value = serde_json::from_str(&native_alarm_plan(
        &[&once, &weekly, &daily],
        &labels(10),
        "readaware://reminder",
    ))
    .unwrap();
    assert_eq!(plan["openLink"], "readaware://reminder");
    assert_eq!(plan["labels"]["stop"], "Stop");
    assert_eq!(plan["labels"]["snoozeMinutes"], 10);
    assert_eq!(plan["labels"]["reminderChannel"], "Reminders");
    assert_eq!(
        plan["alarms"][0]["at"],
        ts("2027-01-15T08:00:00Z").as_millisecond()
    );
    assert!(plan["alarms"][0].get("hour").is_none());
    assert_eq!(plan["alarms"][0]["reminderId"], "r1");
    // ISO Sunday (7) is the schedulers' 1.
    assert_eq!(plan["alarms"][1]["weekday"], 1);
    assert_eq!(plan["alarms"][1]["hour"], 7);
    assert_eq!(plan["alarms"][1]["minute"], 30);
    assert!(plan["alarms"][2].get("weekday").is_none());
    assert_eq!(plan["alarms"][2]["bookId"], "b");
    assert!(plan["alarms"][2].get("body").is_none());
    // Each entry says whether it rings as an alarm.
    assert_eq!(plan["alarms"][0]["alarm"], true);
    assert_eq!(plan["alarms"][1]["alarm"], false);
}

#[test]
fn native_alarm_plan_clamps_the_snooze_and_can_be_empty() {
    let plan: Value =
        serde_json::from_str(&native_alarm_plan(&[], &labels(0), "x://reminder")).unwrap();
    assert_eq!(plan["alarms"], json!([]));
    assert_eq!(plan["labels"]["snoozeMinutes"], 1);
    let plan: Value =
        serde_json::from_str(&native_alarm_plan(&[], &labels(600), "x://reminder")).unwrap();
    assert_eq!(plan["labels"]["snoozeMinutes"], 60);
}

#[test]
fn a_native_alarm_answer_is_its_fallback_or_its_failure() {
    assert_eq!(
        native_alarm_answer(r#"{"fallback":[3,4]}"#).unwrap(),
        vec![3, 4]
    );
    assert!(native_alarm_answer("{}").unwrap().is_empty());
    assert_eq!(
        native_alarm_answer(r#"{"error":"refused"}"#)
            .unwrap_err()
            .code,
        "reminders/schedule-failed"
    );
    assert!(native_alarm_answer("not json").is_err());
}

#[test]
fn reminder_and_plugin_request_ids_never_mix() {
    assert!(is_reminder_request_id(request_id("r1", "once")));
    assert!(!is_reminder_request_id(plugin_notification_id("p", "n")));
    assert!(!is_reminder_request_id(0));
    assert!(!is_reminder_request_id(-5));
}
