// Reminders (v0.7.1 on). Included by the entry files after `common.rs`.

/// The reminders page, as the desktop commits it (`apps/web/src/domain/reminders.ts`).
fn write_reminders(g: &mut Gen, s: &Shelf) {
    let garden = s.garden.as_str();
    g.commit(vec![
        ("reminder.created", "user", json!({"reminderId": "rem-0001", "title": "Evening reading",
            "schedule": {"kind": "weekly", "time": "21:00", "weekdays": [1, 2, 3, 4, 5]},
            "alarm": false, "bookId": garden})),
        ("reminder.created", "user", json!({"reminderId": "rem-0002", "title": "Return the library copy",
            "note": "Due Friday", "schedule": {"kind": "once", "at": "2027-01-08T09:00:00Z"}, "alarm": true})),
        ("reminder.updated", "user", json!({"reminderId": "rem-0001", "title": "Evening reading",
            "schedule": {"kind": "weekly", "time": "21:30", "weekdays": [1, 2, 3, 4, 5, 6]},
            "alarm": false, "bookId": garden})),
        ("reminder.enabledSet", "user", json!({"reminderId": "rem-0002", "enabled": false})),
        ("reminder.created", "plugin:reading-goals", json!({"reminderId": "rem-0003", "title": "Removed later",
            "schedule": {"kind": "once", "at": "2027-02-01T08:00:00Z"}, "alarm": false})),
        ("reminder.removed", "user", json!({"reminderId": "rem-0003"})),
    ]);
}

fn read_reminders(g: &mut Gen, _s: &Shelf, manifest: &mut Map<String, Value>) {
    let reminders: Map<String, Value> =
        reminders_list_inner(&g.conn, jiff::Timestamp::now(), &jiff::tz::TimeZone::UTC)
            .unwrap()
            .into_iter()
            .map(|r| {
                (
                    r.id.clone(),
                    json!({
                        "title": r.title, "note": r.note, "schedule": r.schedule, "alarm": r.alarm,
                        "bookId": r.book_id, "enabled": r.enabled, "origin": r.origin,
                    }),
                )
            })
            .collect();
    manifest.insert("reminders".into(), Value::Object(reminders));
}
