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

/// The plan rules, one change to a plan that commits at a time.
#[test]
fn a_plan_commits_only_the_steps_maintenance_may_take() {
    let mut conn = db();
    commit_events_inner(
        &mut conn,
        &[
            event(
                "seed-book",
                "book-fact",
                "memory.promoted",
                json!({"memoryId":"book-fact","content":"In this book","kind":"fact","scope":"book:dune","importance":0.5}),
                2,
            ),
            event(
                "proof",
                "book-fact",
                "memory.revised",
                json!({"memoryId":"book-fact","evidenceCount":3}),
                3,
            ),
        ],
    )
    .unwrap();
    let step = |id: &str, kind: &str, payload: serde_json::Value| {
        let memory = payload["memoryId"].as_str().unwrap_or("a").to_string();
        event(id, &memory, kind, payload, 20)
    };
    let decay = json!({"memoryId":"a","reason":"decay"});
    let accepted = [
        step("s", "memory.forgotten", decay.clone()),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.4}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.0}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6,"evidenceCount":2}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.65,"evidenceCount":2}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"book-fact","scope":"user"}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"book-fact","scope":"global"}),
        ),
    ];
    let mut refused = vec![
        step(
            "s",
            "memory.forgotten",
            json!({"memoryId":"a","reason":"user"}),
        ),
        step("s", "memory.forgotten", json!({"memoryId":"a"})),
        step(
            "s",
            "memory.forgotten",
            json!({"memoryId":"a","reason":"decay","note":1}),
        ),
        step("s", "memory.promoted", decay.clone()),
        step(
            "s",
            "memory.feedback",
            json!({"memoryId":"a","signal":"pin"}),
        ),
        // Never up without evidence, never past the scale, never something else.
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.5}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":-0.1}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":"0.4"}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.4,"content":"x"}),
        ),
        step("s", "memory.revised", json!({"memoryId":"a"})),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.7,"evidenceCount":2}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6,"evidenceCount":3}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6,"evidenceCount":1}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":1.1,"evidenceCount":2}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","importance":0.6,"evidenceCount":2,"content":"x"}),
        ),
        // Out of a book only, to where every book reads it, on its evidence.
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"a","scope":"global"}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"book-fact","scope":"book:other"}),
        ),
        step(
            "s",
            "memory.revised",
            json!({"memoryId":"book-fact","scope":"user","importance":0.4}),
        ),
        step(
            "s",
            "memory.superseded",
            json!({"memoryId":"b","bySupersedingId":"a"}),
        ),
        step(
            "s",
            "memory.superseded",
            json!({"memoryId":"a","bySupersedingId":"a"}),
        ),
        step(
            "s",
            "memory.superseded",
            json!({"memoryId":"a","bySupersedingId":"nobody"}),
        ),
        step("s", "memory.superseded", json!({"memoryId":"a"})),
        step(
            "s",
            "memory.forgotten",
            json!({"memoryId":"nobody","reason":"decay"}),
        ),
        step(
            "s",
            "memory.forgotten",
            json!({"reason":"decay","memoryId":1}),
        ),
        step("", "memory.forgotten", decay.clone()),
        step("seed-a", "memory.forgotten", decay.clone()),
    ];
    let forge = |change: fn(&mut EventRow)| {
        let mut event = step("s", "memory.forgotten", decay.clone());
        change(&mut event);
        event
    };
    refused.extend([
        forge(|e| e.origin = Some("user".into())),
        forge(|e| e.origin = None),
        forge(|e| e.aggregate_type = Some("book".into())),
        forge(|e| e.aggregate_id = Some("b".into())),
        forge(|e| e.payload = json!("a")),
    ]);

    let expected = conditions(&mut conn);
    let before = count(&conn, "domain_events");
    for event in &refused {
        let error = commit_inner(&mut conn, &expected, std::slice::from_ref(event)).unwrap_err();
        assert_eq!(error.code, "memory/invalid-input", "{event:?}");
    }
    assert_eq!(count(&conn, "domain_events"), before);
    for event in &accepted {
        let mut copy = copy_of(&conn);
        commit_inner(&mut copy, &expected, std::slice::from_ref(event))
            .unwrap_or_else(|error| panic!("{event:?}: {error:?}"));
    }

    // Two of evidence are not enough to leave the book.
    let mut copy = db();
    commit_events_inner(
        &mut copy,
        &[
            event("seed-book", "book-fact", "memory.promoted", json!({"memoryId":"book-fact","content":"In this book","kind":"fact","scope":"book:dune","importance":0.95}), 2),
            event("proof", "book-fact", "memory.revised", json!({"memoryId":"book-fact","evidenceCount":2}), 3),
        ],
    )
    .unwrap();
    let expected = conditions(&mut copy);
    let promote = step(
        "s",
        "memory.revised",
        json!({"memoryId":"book-fact","scope":"user"}),
    );
    assert_eq!(
        commit_inner(&mut copy, &expected, &[promote])
            .unwrap_err()
            .code,
        "memory/invalid-input"
    );
    // Credit stops at the top of the scale.
    let credit = step(
        "s",
        "memory.revised",
        json!({"memoryId":"book-fact","importance":1.0,"evidenceCount":3}),
    );
    let receipt = commit_inner(&mut copy, &expected, &[credit]).unwrap();
    let credited = receipt.iter().find(|s| s.memory.id == "book-fact").unwrap();
    assert_eq!(
        (credited.memory.importance, credited.memory.evidence_count),
        (1.0, 3)
    );
}

#[test]
fn a_merge_credits_the_winner_right_after_it_and_a_pinned_memory_stays() {
    let mut conn = db();
    let expected = conditions(&mut conn);
    let refuse = |conn: &mut Connection, conditions: &[MemoryCondition], events: &[EventRow]| {
        let error = commit_inner(conn, conditions, events).unwrap_err();
        assert_eq!(error.code, "memory/invalid-input", "{events:?}");
    };
    let credit = |change: fn(&mut EventRow)| {
        let mut events = merge();
        change(&mut events[1]);
        events
    };
    refuse(&mut conn, &expected, &merge()[..1]);
    refuse(
        &mut conn,
        &expected,
        &credit(|e| e.event_type = "memory.forgotten".into()),
    );
    refuse(
        &mut conn,
        &expected,
        &credit(|e| e.payload["memoryId"] = json!("b")),
    );
    refuse(
        &mut conn,
        &expected,
        &credit(|e| e.payload = json!({"memoryId":"a","importance":0.4})),
    );
    refuse(&mut conn, &expected, &credit(|e| e.id = "drop".into()));
    // A memory cannot win over itself, nor pass the credit to a third one.
    let mut own = merge();
    own[0].payload["bySupersedingId"] = json!("b");
    own[1].payload["memoryId"] = json!("b");
    own[1].aggregate_id = Some("b".into());
    refuse(&mut conn, &expected, &own);
    let mut copy = copy_of(&conn);
    commit_events_inner(
        &mut copy,
        &[event(
            "seed-c",
            "c",
            "memory.promoted",
            json!({"memoryId":"c","content":"c","kind":"fact","scope":"user","importance":0.5}),
            6,
        )],
    )
    .unwrap();
    let three = conditions(&mut copy);
    let mut elsewhere = merge();
    elsewhere[1].payload["memoryId"] = json!("c");
    elsewhere[1].aggregate_id = Some("c".into());
    refuse(&mut copy, &three, &elsewhere);
    commit_inner(&mut copy, &three, &merge()).unwrap();
    // Empty plans, repeated conditions, and more steps than its rows allow.
    refuse(&mut conn, &[], &merge());
    refuse(&mut conn, &expected, &[]);
    let twice = [expected[0].clone(), expected[0].clone()];
    refuse(&mut conn, &twice, &merge());
    let lower = |n: i64| {
        event(
            &format!("step-{n}"),
            "a",
            "memory.revised",
            json!({"memoryId":"a","importance":0.5 - n as f64 / 100.0}),
            20 + n,
        )
    };
    let many: Vec<EventRow> = (1..=5).map(lower).collect();
    refuse(&mut conn, &expected[..1], &many);
    let mut copy = copy_of(&conn);
    commit_inner(&mut copy, &expected[..1], &many[..4]).unwrap();

    commit_events_inner(
        &mut conn,
        &[event(
            "pin",
            "a",
            "memory.feedback",
            json!({"memoryId":"a","signal":"pin"}),
            5,
        )],
    )
    .unwrap();
    let pinned = conditions(&mut conn);
    refuse(&mut conn, &pinned, &[lower(1)]);
    refuse(
        &mut conn,
        &pinned,
        &[event(
            "forget",
            "a",
            "memory.forgotten",
            json!({"memoryId":"a","reason":"decay"}),
            20,
        )],
    );
    // It may still win a merge.
    let mut credit = merge();
    let pinned_importance = {
        let rows = snapshots_inner(&mut conn).unwrap();
        rows.iter()
            .find(|s| s.memory.id == "a")
            .unwrap()
            .memory
            .importance
    };
    credit[1].payload["importance"] = json!((pinned_importance + 0.15).min(1.0));
    commit_inner(&mut conn, &pinned, &credit).unwrap();
}

/// The same store, so one plan's effect does not reach the next.
fn copy_of(conn: &Connection) -> Connection {
    let mut copy = Connection::open_in_memory().unwrap();
    rusqlite::backup::Backup::new(conn, &mut copy)
        .unwrap()
        .run_to_completion(1000, std::time::Duration::ZERO, None)
        .unwrap();
    apply_connection_pragmas(&copy).unwrap();
    register_sql_functions(&copy).unwrap();
    copy
}

#[test]
fn a_snapshot_page_reaches_its_limits_and_not_past_them() {
    let mut conn = db();
    let mut page = |after: Option<String>, scopes: Option<Vec<String>>, limit: Option<usize>| {
        snapshot_page_inner(
            &mut conn,
            MemorySnapshotPageQuery {
                after,
                scopes,
                limit,
            },
        )
        .map(|page| (page.items.len(), page.next_after))
        .map_err(|error| error.code)
    };
    let scopes = |n: usize| {
        let mut scopes = vec!["user".to_owned()];
        scopes.extend((1..n).map(|i| format!("book:{i}")));
        Some(scopes)
    };
    // Exactly as many rows as the page holds: nothing to come back for.
    assert_eq!(page(None, None, Some(2)), Ok((2, None)));
    assert_eq!(page(None, None, Some(1000)), Ok((2, None)));
    assert_eq!(page(None, scopes(64), None), Ok((2, None)));
    assert_eq!(page(Some("z".repeat(1024)), None, None), Ok((0, None)));
    let refused = Err("memory/invalid-input".to_owned());
    assert_eq!(page(None, scopes(65), None), refused);
    assert_eq!(page(Some("z".repeat(1025)), None, None), refused);
    assert_eq!(page(Some(String::new()), None, None), refused);

    // Rows of exactly the byte budget share a page; one byte more and the last
    // waits for the next. A row alone may not be that long, so there are 41.
    conn.execute(
        "WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<39)
         INSERT INTO memories(id,scope,kind,content,importance,evidence_count,created_at,updated_at)
         SELECT printf('c-%02d',n),'global','fact',?1,0.2,1,'now','now' FROM ids",
        ["x".repeat(100 * 1024)],
    )
    .unwrap();
    let pad = |conn: &Connection, bytes: usize| {
        for (id, bytes) in [("a", bytes / 2), ("b", bytes - bytes / 2)] {
            conn.execute(
                "UPDATE memories SET content=?2 WHERE id=?1",
                rusqlite::params![id, "x".repeat(bytes)],
            )
            .unwrap();
        }
    };
    pad(&conn, 0);
    let used: usize = snapshots_inner(&mut conn)
        .unwrap()
        .iter()
        .map(|snapshot| serde_json::to_vec(snapshot).unwrap().len())
        .sum();
    let room = 4 * 1024 * 1024 - used;
    for (bytes, items, next) in [(room, 41, None), (room + 1, 40, Some("c-38"))] {
        pad(&conn, bytes);
        let page = snapshot_page_inner(&mut conn, MemorySnapshotPageQuery::default()).unwrap();
        assert_eq!(
            (page.items.len(), page.next_after.as_deref()),
            (items, next)
        );
    }
}
