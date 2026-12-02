use super::super::{
    apply_connection_pragmas, commit_events_inner, events::replay_into, register_sql_functions,
    run_migrations, Hlc,
};
use super::*;
use serde_json::json;

fn event(id: &str, counter: i64, automatic: bool, flavor: &str) -> EventRow {
    let mut payload = json!({"bookId":"b", "narrativity":flavor});
    if automatic {
        payload["onlyIfUnclassified"] = json!(true);
    }
    EventRow {
        id: id.into(),
        event_type: "book.narrativityClassified".into(),
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: "test".into(),
        },
        schema_version: None,
        aggregate_type: Some("book".into()),
        aggregate_id: Some("b".into()),
        actor_id: None,
        origin: Some(
            if automatic {
                "agent"
            } else {
                "plugin:classification"
            }
            .into(),
        ),
        created_at: None,
        payload,
    }
}
fn db() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    let mut seed = event("seed", 0, false, "narrative");
    seed.event_type = "book.imported".into();
    seed.payload = json!({"bookId":"b", "title":"Test", "format":"epub", "fileName":"test.epub"});
    commit_events_inner(&mut conn, &[seed]).unwrap();
    conn
}
fn snapshot(conn: &mut Connection) -> BookClassificationSnapshot {
    book_classification_inspect_inner(conn, "b")
        .unwrap()
        .unwrap()
}
fn count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn legacy_narrative_backfill_preserves_flavor_and_replays_independent_spoiler_policy() {
    let mut conn = db();
    book_classification_commit_inner(&mut conn, &event("legacy", 1, true, "narrative"), None)
        .unwrap();
    let mut fill = event("policy", 2, true, "expository");
    fill.payload["spoilerSensitive"] = json!(false);
    let result = book_classification_commit_inner(&mut conn, &fill, None).unwrap();
    assert!(result.changed);
    assert_eq!(result.snapshot.narrativity.as_deref(), Some("narrative"));
    assert_eq!(result.snapshot.spoiler_sensitive, Some(false));
    let mut late = event("late", 3, true, "expository");
    late.payload["spoilerSensitive"] = json!(true);
    assert!(
        !book_classification_commit_inner(&mut conn, &late, None)
            .unwrap()
            .changed
    );
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(snapshot(&mut conn).spoiler_sensitive, Some(false));
    assert_eq!(
        snapshot(&mut conn).narrativity.as_deref(),
        Some("narrative")
    );
}

#[test]
fn spoiler_policy_participates_in_cas_and_explicit_choices_win_replay() {
    for auto_first in [true, false] {
        let mut conn = db();
        let before = snapshot(&mut conn);
        let mut user = event(
            "user-policy",
            if auto_first { 2 } else { 1 },
            false,
            "narrative",
        );
        user.payload["spoilerSensitive"] = json!(false);
        let result =
            book_classification_commit_inner(&mut conn, &user, Some(&before.revision)).unwrap();
        assert_ne!(result.snapshot.revision, before.revision);
        let mut auto = event(
            "auto-policy",
            if auto_first { 1 } else { 2 },
            true,
            "narrative",
        );
        auto.payload["spoilerSensitive"] = json!(true);
        commit_events_inner(&mut conn, &[auto]).unwrap();
        let tx = conn.transaction().unwrap();
        replay_into(&tx).unwrap();
        tx.commit().unwrap();
        assert_eq!(snapshot(&mut conn).spoiler_sensitive, Some(false));
        user.id = "stale-policy".into();
        assert_eq!(
            book_classification_commit_inner(&mut conn, &user, Some(&before.revision))
                .unwrap_err()
                .code,
            "memory/conflict"
        );
    }
}

#[test]
fn classification_commits_are_conditional_and_late_automation_returns_the_winner() {
    let mut conn = db();
    let old = snapshot(&mut conn);
    assert!(old.narrativity.is_none());
    let result = book_classification_commit_inner(
        &mut conn,
        &event("user", 1, false, "expository"),
        Some(&old.revision),
    )
    .unwrap();
    assert!(result.changed);
    assert_eq!(result.snapshot.narrativity.as_deref(), Some("expository"));
    assert_ne!(old.revision, result.snapshot.revision);
    let late =
        book_classification_commit_inner(&mut conn, &event("auto", 2, true, "narrative"), None)
            .unwrap();
    assert!(!late.changed);
    assert_eq!(late.snapshot.revision, result.snapshot.revision);
    assert_eq!(count(&conn), 2);
    assert_eq!(
        book_classification_commit_inner(
            &mut conn,
            &event("stale", 3, false, "narrative"),
            Some(&old.revision)
        )
        .unwrap_err()
        .code,
        "memory/conflict"
    );
    assert_eq!(count(&conn), 2);
    let origin: String = conn
        .query_row(
            "SELECT origin FROM domain_events WHERE id='user'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(origin, "plugin:classification");
}

#[test]
fn automatic_events_preserve_explicit_choices_in_both_replay_orders() {
    for auto_first in [true, false] {
        let mut conn = db();
        let auto = event("auto", if auto_first { 1 } else { 2 }, true, "narrative");
        let user = event("user", if auto_first { 2 } else { 1 }, false, "expository");
        // Insert out of order too; full replay is the authoritative contract.
        commit_events_inner(&mut conn, &[auto, user]).unwrap();
        let tx = conn.transaction().unwrap();
        replay_into(&tx).unwrap();
        tx.commit().unwrap();
        assert_eq!(
            snapshot(&mut conn).narrativity.as_deref(),
            Some("expository")
        );
    }
}

#[test]
fn classification_aba_rollbacks_and_deletion_do_not_silently_succeed() {
    let mut conn = db();
    let initial =
        book_classification_commit_inner(&mut conn, &event("auto", 1, true, "narrative"), None)
            .unwrap();
    assert!(initial.changed);
    commit_events_inner(
        &mut conn,
        &[
            event("b", 2, false, "expository"),
            event("a", 3, false, "narrative"),
        ],
    )
    .unwrap();
    assert_eq!(
        book_classification_commit_inner(
            &mut conn,
            &event("stale", 4, false, "expository"),
            Some(&initial.snapshot.revision)
        )
        .unwrap_err()
        .code,
        "memory/conflict"
    );
    let revision = snapshot(&mut conn).revision;
    let before = count(&conn);
    let outbox: i64 = conn
        .query_row("SELECT COUNT(*) FROM event_sync_state", [], |row| {
            row.get(0)
        })
        .unwrap();
    conn.execute_batch("CREATE TRIGGER reject_classification BEFORE UPDATE OF narrativity ON books BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    assert!(book_classification_commit_inner(
        &mut conn,
        &event("retry", 5, false, "expository"),
        Some(&revision)
    )
    .is_err());
    assert_eq!(count(&conn), before);
    assert_eq!(snapshot(&mut conn).revision, revision);
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM event_sync_state", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        outbox
    );
    conn.execute_batch("DROP TRIGGER reject_classification;")
        .unwrap();
    book_classification_commit_inner(
        &mut conn,
        &event("retry", 5, false, "expository"),
        Some(&revision),
    )
    .unwrap();
    let mut removed = event("remove", 6, false, "narrative");
    removed.event_type = "book.removed".into();
    removed.payload = json!({"bookId":"b"});
    commit_events_inner(&mut conn, &[removed]).unwrap();
    assert!(book_classification_inspect_inner(&mut conn, "b")
        .unwrap()
        .is_none());
    assert_eq!(
        book_classification_commit_inner(&mut conn, &event("late", 7, true, "narrative"), None)
            .unwrap_err()
            .code,
        "reader/book-not-found"
    );
}

#[test]
fn classification_rejects_malformed_requests_and_corrupt_projections() {
    let mut conn = db();
    let revision = snapshot(&mut conn).revision;
    for mutate in [
        |e: &mut EventRow| {
            e.payload["narrativity"] = json!("poetry");
        },
        |e: &mut EventRow| {
            e.payload["extra"] = json!(true);
        },
        |e: &mut EventRow| {
            e.aggregate_id = Some("other".into());
        },
        |e: &mut EventRow| {
            e.payload["onlyIfUnclassified"] = json!(false);
        },
    ] {
        let mut e = event("bad", 1, false, "narrative");
        mutate(&mut e);
        assert_eq!(
            book_classification_commit_inner(&mut conn, &e, Some(&revision))
                .unwrap_err()
                .code,
            "memory/invalid-input"
        );
    }
    let mut unauthorized = event("auto", 1, true, "narrative");
    unauthorized.origin = Some("plugin:bad".into());
    assert_eq!(
        book_classification_commit_inner(&mut conn, &unauthorized, None)
            .unwrap_err()
            .code,
        "memory/invalid-input"
    );
    assert_eq!(
        book_classification_commit_inner(
            &mut conn,
            &event("bad-token", 1, false, "narrative"),
            Some(&"é".repeat(35))
        )
        .unwrap_err()
        .code,
        "memory/invalid-input"
    );
    assert_eq!(count(&conn), 1);
    conn.execute(
        "UPDATE books SET narrativity='private-invalid' WHERE id='b'",
        [],
    )
    .unwrap();
    assert_eq!(
        book_classification_inspect_inner(&mut conn, "b")
            .unwrap_err()
            .code,
        "db/error"
    );
}

fn protection(id: &str, counter: i64, enabled: bool) -> EventRow {
    let mut e = event(id, counter, false, "narrative");
    e.event_type = "book.spoilerProtectionSet".into();
    e.origin = Some("agent".into());
    e.payload = json!({"bookId":"b", "spoilerSensitive":enabled});
    e
}
fn rebuild(conn: &mut Connection) {
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
}

#[test]
fn spoiler_protection_sets_only_the_flag_and_needs_no_revision() {
    let mut conn = db();
    let before = snapshot(&mut conn);
    let off =
        book_classification_commit_inner(&mut conn, &protection("off", 1, false), None).unwrap();
    assert!(off.changed);
    assert_eq!(off.snapshot.spoiler_sensitive, Some(false));
    assert_eq!(
        off.snapshot.narrativity, None,
        "an unclassified book stays unclassified"
    );
    assert_ne!(off.snapshot.revision, before.revision);
    // Saying it again is not a new event.
    let again =
        book_classification_commit_inner(&mut conn, &protection("again", 2, false), None).unwrap();
    assert!(!again.changed);
    assert_eq!(count(&conn), 2);
    // A conditional classification read before the change no longer applies.
    let stale = event("stale", 3, false, "expository");
    assert_eq!(
        book_classification_commit_inner(&mut conn, &stale, Some(&before.revision))
            .unwrap_err()
            .code,
        "memory/conflict"
    );
    // A classification without a spoiler choice keeps the reader's.
    let current = snapshot(&mut conn).revision;
    let classified = book_classification_commit_inner(
        &mut conn,
        &event("user", 4, false, "expository"),
        Some(&current),
    )
    .unwrap();
    assert_eq!(classified.snapshot.spoiler_sensitive, Some(false));
    let on = book_classification_commit_inner(&mut conn, &protection("on", 5, true), None).unwrap();
    assert_eq!(on.snapshot.spoiler_sensitive, Some(true));
    assert_eq!(on.snapshot.narrativity.as_deref(), Some("expository"));
    rebuild(&mut conn);
    let rebuilt = snapshot(&mut conn);
    assert_eq!(rebuilt.spoiler_sensitive, Some(true));
    assert_eq!(rebuilt.narrativity.as_deref(), Some("expository"));
}

#[test]
fn spoiler_protection_survives_a_late_automatic_verdict_in_either_order() {
    for protection_first in [true, false] {
        let mut conn = db();
        let mut auto = event(
            "auto",
            if protection_first { 2 } else { 1 },
            true,
            "narrative",
        );
        auto.payload["spoilerSensitive"] = json!(true);
        let choice = protection("choice", if protection_first { 1 } else { 2 }, false);
        if protection_first {
            book_classification_commit_inner(&mut conn, &choice, None).unwrap();
            let late = book_classification_commit_inner(&mut conn, &auto, None).unwrap();
            assert!(late.changed, "the verdict still fills the narrativity");
        } else {
            book_classification_commit_inner(&mut conn, &auto, None).unwrap();
            book_classification_commit_inner(&mut conn, &choice, None).unwrap();
        }
        let live = snapshot(&mut conn);
        assert_eq!(live.spoiler_sensitive, Some(false));
        assert_eq!(live.narrativity.as_deref(), Some("narrative"));
        rebuild(&mut conn);
        let rebuilt = snapshot(&mut conn);
        assert_eq!(rebuilt.spoiler_sensitive, Some(false));
        assert_eq!(rebuilt.narrativity.as_deref(), Some("narrative"));
    }
}

#[test]
fn spoiler_protection_rejects_malformed_choices() {
    let mut conn = db();
    for mutate in [
        |e: &mut EventRow| {
            e.payload["spoilerSensitive"] = json!("no");
        },
        |e: &mut EventRow| {
            e.payload["narrativity"] = json!("narrative");
        },
        |e: &mut EventRow| {
            e.aggregate_id = Some("other".into());
        },
        |e: &mut EventRow| {
            e.origin = None;
        },
    ] {
        let mut e = protection("bad", 1, false);
        mutate(&mut e);
        assert_eq!(
            book_classification_commit_inner(&mut conn, &e, None)
                .unwrap_err()
                .code,
            "memory/invalid-input"
        );
    }
    let revision = snapshot(&mut conn).revision;
    assert_eq!(
        book_classification_commit_inner(&mut conn, &protection("cas", 1, false), Some(&revision))
            .unwrap_err()
            .code,
        "memory/invalid-input"
    );
    let mut missing = protection("missing", 1, false);
    missing.payload["bookId"] = json!("nope");
    missing.aggregate_id = Some("nope".into());
    assert_eq!(
        book_classification_commit_inner(&mut conn, &missing, None)
            .unwrap_err()
            .code,
        "reader/book-not-found"
    );
    assert_eq!(count(&conn), 1);
}

#[test]
fn a_choice_an_older_build_logged_is_projected_after_the_upgrade() {
    use super::super::events::{insert_event_row, projections_stale_conn, EventSource};
    use super::super::run_migrations_up_to;
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations_up_to(&mut conn, 65).unwrap();
    let mut seed = event("seed", 0, false, "narrative");
    seed.event_type = "book.imported".into();
    seed.payload = json!({"bookId":"b", "title":"Test", "format":"epub", "fileName":"test.epub"});
    commit_events_inner(&mut conn, &[seed]).unwrap();
    {
        let tx = conn.transaction().unwrap();
        assert!(
            insert_event_row(&tx, &protection("remote", 1, false), EventSource::Remote).unwrap()
        );
        tx.commit().unwrap();
    }
    run_migrations(&mut conn).unwrap();
    assert!(
        projections_stale_conn(&conn).unwrap(),
        "the upgrade asks for a replay"
    );
    rebuild(&mut conn);
    assert_eq!(snapshot(&mut conn).spoiler_sensitive, Some(false));
}
