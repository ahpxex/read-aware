use super::super::{
    apply_connection_pragmas, commit_events_inner, register_sql_functions, run_migrations, Hlc,
};
use super::*;
use serde_json::json;

fn event(id: &str, memory: &str, kind: &str, payload: serde_json::Value, counter: i64) -> EventRow {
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
        aggregate_type: Some("memory".into()),
        aggregate_id: Some(memory.into()),
        actor_id: None,
        origin: Some("agent".into()),
        created_at: None,
    }
}
fn db() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    for (n, id) in ["a", "b"].iter().enumerate() {
        commit_events_inner(
            &mut conn,
            &[event(
                &format!("seed-{id}"),
                id,
                "memory.promoted",
                json!({"memoryId":id,"content":id,"kind":"fact","scope":"user","importance":0.5}),
                n as i64,
            )],
        )
        .unwrap();
    }
    conn
}
/// The whole active set, read page by page as background maintenance does.
fn snapshots_inner(conn: &mut Connection) -> Result<Vec<MemorySnapshot>, CommandError> {
    let mut all = Vec::new();
    let mut after = None;
    loop {
        let page = snapshot_page_inner(
            conn,
            MemorySnapshotPageQuery {
                after,
                ..Default::default()
            },
        )?;
        all.extend(page.items);
        match page.next_after {
            Some(next) => after = Some(next),
            None => return Ok(all),
        }
    }
}
fn conditions(conn: &mut Connection) -> Vec<MemoryCondition> {
    snapshots_inner(conn)
        .unwrap()
        .iter()
        .map(|snapshot| MemoryCondition {
            memory_id: snapshot.memory.id.clone(),
            revision: snapshot.revision.clone(),
        })
        .collect()
}
fn merge() -> Vec<EventRow> {
    vec![
        event(
            "drop",
            "b",
            "memory.superseded",
            json!({"memoryId":"b","bySupersedingId":"a"}),
            10,
        ),
        event(
            "credit",
            "a",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6,"evidenceCount":2}),
            11,
        ),
    ]
}
fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

#[test]
fn memory_maintenance_merge_is_atomic_with_winner_credit_and_sync_outbox() {
    let mut conn = db();
    let expected = conditions(&mut conn);
    let outbox = count(&conn, "event_sync_state");
    conn.execute_batch("CREATE TRIGGER deny_winner BEFORE UPDATE ON memories WHEN NEW.id='a' BEGIN SELECT RAISE(ABORT,'owned failure'); END;").unwrap();
    assert!(commit_inner(&mut conn, &expected, &merge()).is_err());
    assert_eq!(snapshots_inner(&mut conn).unwrap().len(), 2);
    assert_eq!(count(&conn, "domain_events"), 2);
    assert_eq!(count(&conn, "event_sync_state"), outbox);
    conn.execute_batch("DROP TRIGGER deny_winner").unwrap();
    commit_inner(&mut conn, &expected, &merge()).unwrap();
    let rows = snapshots_inner(&mut conn).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].memory.id, "a");
    assert_eq!(rows[0].memory.evidence_count, 2);
    assert_eq!(count(&conn, "domain_events"), 4);
}

#[test]
fn memory_maintenance_receipt_excludes_unread_insertions_and_later_edits() {
    let mut conn = db();
    let expected = conditions(&mut conn);
    commit_events_inner(
        &mut conn,
        &[event(
            "seed-c",
            "c",
            "memory.promoted",
            json!({"memoryId":"c","content":"New fact","kind":"fact","scope":"user"}),
            2,
        )],
    )
    .unwrap();
    let receipt = commit_inner(&mut conn, &expected, &merge()).unwrap();
    assert_eq!(receipt.len(), 1);
    assert_eq!(receipt[0].memory.id, "a");
    let now = snapshots_inner(&mut conn).unwrap();
    assert_eq!(now.len(), 2);
    assert_eq!(receipt[0].revision, now[0].revision);
    commit_events_inner(
        &mut conn,
        &[event(
            "late-edit",
            "a",
            "memory.revised",
            json!({"memoryId":"a","content":"Late correction"}),
            12,
        )],
    )
    .unwrap();
    assert_ne!(
        receipt[0].revision,
        snapshots_inner(&mut conn).unwrap()[0].revision
    );
}

#[test]
fn memory_maintenance_stale_read_set_prevents_decay_merge_and_reinforcement() {
    let mut conn = db();
    let expected = conditions(&mut conn);
    commit_events_inner(
        &mut conn,
        &[event(
            "correct",
            "a",
            "memory.revised",
            json!({"memoryId":"a","content":"User corrected"}),
            2,
        )],
    )
    .unwrap();
    assert_eq!(
        commit_inner(&mut conn, &expected, &merge())
            .unwrap_err()
            .code,
        "memory/conflict"
    );
    assert_eq!(snapshots_inner(&mut conn).unwrap().len(), 2);
    let fresh = conditions(&mut conn);
    commit_events_inner(
        &mut conn,
        &[event(
            "forget",
            "a",
            "memory.forgotten",
            json!({"memoryId":"a","reason":"user"}),
            3,
        )],
    )
    .unwrap();
    assert_eq!(
        commit_inner(&mut conn, &fresh, &merge()).unwrap_err().code,
        "memory/conflict"
    );
    assert_eq!(count(&conn, "domain_events"), 4);
}

#[test]
fn memory_maintenance_rejects_unconditioned_or_arbitrary_mutations() {
    let mut conn = db();
    let expected = conditions(&mut conn);
    for payload in [
        json!({"memoryId":"a","content":"Replace"}),
        json!({"memoryId":"a","importance":1,"evidenceCount":90}),
        json!({"memoryId":"a","scope":"global"}),
    ] {
        assert_eq!(
            commit_inner(
                &mut conn,
                &expected,
                &[event("bad", "a", "memory.revised", payload, 3)]
            )
            .unwrap_err()
            .code,
            "memory/invalid-input"
        );
    }
    assert!(commit_inner(&mut conn, &expected[..1], &merge()).is_err());
    assert_eq!(count(&conn, "domain_events"), 2);
    commit_events_inner(
        &mut conn,
        &[event(
            "pin",
            "b",
            "memory.feedback",
            json!({"memoryId":"b","signal":"pin"}),
            2,
        )],
    )
    .unwrap();
    let fresh = conditions(&mut conn);
    assert_eq!(
        commit_inner(&mut conn, &fresh, &merge()).unwrap_err().code,
        "memory/invalid-input"
    );
    assert_eq!(count(&conn, "domain_events"), 3);
    commit_events_inner(
        &mut conn,
        &[event(
            "max-evidence",
            "a",
            "memory.revised",
            json!({"memoryId":"a","evidenceCount":i64::MAX}),
            4,
        )],
    )
    .unwrap();
    let fresh = conditions(&mut conn);
    assert_eq!(
        commit_inner(
            &mut conn,
            &fresh,
            &[event(
                "overflow",
                "a",
                "memory.revised",
                json!({"memoryId":"a","importance":0.65,"evidenceCount":null}),
                5
            )]
        )
        .unwrap_err()
        .code,
        "memory/invalid-input"
    );
    assert_eq!(count(&conn, "domain_events"), 4);
}

#[test]
fn snapshot_pages_read_any_store_size_in_id_order_and_ranked_queries_stay_one_page() {
    let mut conn = db();
    conn.execute_batch("WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<1001) INSERT INTO memories(id,scope,kind,content,importance,evidence_count,created_at,updated_at) SELECT printf('bulk-%04d',n),'global','fact','Short fact',0.2,1,'now','now' FROM ids;").unwrap();
    // Past the 1000 rows the unfiltered read used to refuse.
    let all = snapshots_inner(&mut conn).unwrap();
    assert_eq!(all.len(), 1003);
    let ids = all.iter().map(|s| s.memory.id.clone()).collect::<Vec<_>>();
    let mut sorted = ids.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(ids, sorted);
    // A page stops at its row limit and resumes after its last id.
    let first = snapshot_page_inner(
        &mut conn,
        MemorySnapshotPageQuery {
            limit: Some(2),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        first
            .items
            .iter()
            .map(|s| s.memory.id.as_str())
            .collect::<Vec<_>>(),
        ["a", "b"]
    );
    assert_eq!(first.next_after.as_deref(), Some("b"));
    let scoped = snapshot_page_inner(
        &mut conn,
        MemorySnapshotPageQuery {
            after: Some("bulk-0999".into()),
            scopes: Some(vec!["global".into()]),
            limit: Some(5),
        },
    )
    .unwrap();
    assert_eq!(
        scoped
            .items
            .iter()
            .map(|s| s.memory.id.as_str())
            .collect::<Vec<_>>(),
        ["bulk-1000", "bulk-1001"]
    );
    assert_eq!(scoped.next_after, None);
    let user = snapshots_query_inner(&mut conn, json!({"scopes":["user"],"limit":20})).unwrap();
    assert_eq!(user.len(), 2);
    let ranked = snapshots_query_inner(&mut conn, json!({"scopes":["global"],"limit":20})).unwrap();
    assert_eq!(ranked.len(), 20);
    // The byte budget ends a page early, never with no row.
    conn.execute(
        "UPDATE memories SET content=?1 WHERE scope='global'",
        ["x".repeat(100 * 1024)],
    )
    .unwrap();
    let heavy = snapshot_page_inner(
        &mut conn,
        MemorySnapshotPageQuery {
            scopes: Some(vec!["global".into()]),
            limit: Some(1000),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!heavy.items.is_empty() && heavy.items.len() < 1000);
    assert_eq!(
        heavy.next_after.as_deref(),
        Some(heavy.items.last().unwrap().memory.id.as_str())
    );
    for bad in [
        MemorySnapshotPageQuery {
            limit: Some(0),
            ..Default::default()
        },
        MemorySnapshotPageQuery {
            limit: Some(1001),
            ..Default::default()
        },
        MemorySnapshotPageQuery {
            scopes: Some(vec![]),
            ..Default::default()
        },
    ] {
        assert_eq!(
            snapshot_page_inner(&mut conn, bad).unwrap_err().code,
            "memory/invalid-input"
        );
    }
}

#[test]
fn a_merge_commits_on_its_own_two_rows_in_a_store_past_the_old_read_budget() {
    let mut conn = db();
    conn.execute_batch("WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<1500) INSERT INTO memories(id,scope,kind,content,importance,evidence_count,created_at,updated_at) SELECT printf('bulk-%04d',n),'global','fact','Short fact',0.2,1,'now','now' FROM ids;").unwrap();
    let touched = conditions(&mut conn)
        .into_iter()
        .filter(|condition| condition.memory_id == "a" || condition.memory_id == "b")
        .collect::<Vec<_>>();
    assert_eq!(touched.len(), 2);
    let receipt = commit_inner(&mut conn, &touched, &merge()).unwrap();
    // The receipt is the surviving part of what was read: the winner alone.
    assert_eq!(receipt.len(), 1);
    assert_eq!(receipt[0].memory.id, "a");
    assert_eq!(receipt[0].memory.evidence_count, 2);
    assert_eq!(snapshots_inner(&mut conn).unwrap().len(), 1501);
}
