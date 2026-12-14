use super::*;
use serde_json::json;

fn db() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    super::super::apply_connection_pragmas(&conn).unwrap();
    super::super::register_sql_functions(&conn).unwrap();
    super::super::run_migrations(&mut conn).unwrap();
    let tx = conn.transaction().unwrap();
    for i in 0..1005 {
        tx.execute("INSERT INTO memories (id,scope,kind,content,importance,evidence_count,pinned,status,created_at,updated_at)
            VALUES (?1,'user','fact',?2,0.5,1,0,'active','2026-09-12','2026-09-12')",
            params![format!("m{i:04}"), format!("Reading evidence {i}")]).unwrap();
    }
    tx.commit().unwrap();
    conn
}

#[test]
fn native_pages_traverse_all_matches_without_duplicates_and_share_order() {
    let mut conn = db();
    conn.execute("UPDATE memories SET pinned=1 WHERE id='m1004'", [])
        .unwrap();
    let mut query = json!({"scopes":["user"], "limit":100});
    let mut ids = Vec::new();
    loop {
        let page = memory_page_inner(&mut conn, &query).unwrap();
        assert_eq!(page.total, 1005);
        assert!(page.items.len() <= 100);
        ids.extend(page.items.into_iter().map(|m| m.id));
        let Some(offset) = page.next_offset else {
            break;
        };
        query["offset"] = json!(offset);
        query["expectedRevision"] = json!(page.revision);
    }
    assert_eq!(ids.len(), 1005);
    assert_eq!(ids[0], "m1004");
    assert_eq!(ids[1], "m0000");
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 1005);
}

#[test]
fn changes_outside_the_page_invalidate_but_unrelated_scopes_do_not() {
    let mut conn = db();
    let first = memory_page_inner(&mut conn, &json!({"scopes":["user"],"limit":20})).unwrap();
    let next =
        json!({"scopes":["user","user"],"limit":20,"offset":20,"expectedRevision":first.revision});
    conn.execute("INSERT INTO memories (id,scope,kind,content,importance,evidence_count,pinned,status,created_at,updated_at) SELECT 'unrelated','global',kind,content,importance,evidence_count,pinned,status,created_at,updated_at FROM memories WHERE id='m0000'", []).unwrap();
    assert!(memory_page_inner(&mut conn, &next).is_ok());
    // A raw external/projection write need not advance an event clock or updated_at.
    conn.execute("UPDATE memories SET content='Changed' WHERE id='m1004'", [])
        .unwrap();
    assert_eq!(
        memory_page_inner(&mut conn, &next).unwrap_err().code,
        "memory/conflict"
    );
    let fresh = memory_page_inner(&mut conn, &json!({"scopes":["user"]})).unwrap();
    conn.execute(
        "UPDATE memories SET status='forgotten' WHERE id='m1004'",
        [],
    )
    .unwrap();
    assert_eq!(
        memory_page_inner(
            &mut conn,
            &json!({"scopes":["user"],"offset":20,"expectedRevision":fresh.revision})
        )
        .unwrap_err()
        .code,
        "memory/conflict"
    );
}

#[test]
fn search_preserves_case_cjk_whole_phrase_and_discriminative_token_matching() {
    let mut conn = db();
    conn.execute(
        "UPDATE memories SET content='ÉCOLE 窗户 東京 preference' WHERE id='m0000'",
        [],
    )
    .unwrap();
    for query in [
        "école",
        "窗户",
        "東京",
        "zz preference",
        "missing—窗户",
        "\u{feff}ÉCOLE\u{feff}",
    ] {
        let page = memory_page_inner(&mut conn, &json!({"scopes":["user"],"query":query})).unwrap();
        assert_eq!(page.total, 1, "{query}");
        assert_eq!(page.items[0].id, "m0000");
    }
    assert_eq!(
        memory_page_inner(&mut conn, &json!({"scopes":["user"],"query":"xx zz"}))
            .unwrap()
            .total,
        0
    );
    conn.execute(
        "UPDATE memories SET status='superseded' WHERE id='m0000'",
        [],
    )
    .unwrap();
    assert_eq!(
        memory_page_inner(&mut conn, &json!({"scopes":["user"],"query":"窗户"}))
            .unwrap()
            .total,
        0
    );
}

#[test]
fn invalid_requests_old_revisions_and_database_failures_are_not_empty_pages() {
    let mut conn = db();
    for query in [
        json!({"scopes":[]}),
        json!({"scopes":["book: "]}),
        json!({"scopes":["user"],"limit":101}),
        json!({"scopes":["user"],"offset":1}),
        json!({"scopes":["user"],"offset":-1}),
        json!({"scopes":["user"],"query":null}),
        json!({"scopes":["user"],"extra":true}),
    ] {
        assert_eq!(
            memory_page_inner(&mut conn, &query).unwrap_err().code,
            "memory/invalid-query"
        );
    }
    assert_eq!(memory_page_inner(&mut conn, &json!({"scopes":["user"],"offset":20,"expectedRevision":format!("mpg1:{}", "a".repeat(64))})).unwrap_err().code, "memory/conflict");
    let first = memory_page_inner(&mut conn, &json!({"scopes":["user"]})).unwrap();
    assert!(memory_page_inner(
        &mut conn,
        &json!({"scopes":["user"],"offset":1005,"expectedRevision":first.revision})
    )
    .unwrap()
    .items
    .is_empty());
    assert_eq!(
        memory_page_inner(
            &mut conn,
            &json!({"scopes":["user"],"offset":1006,"expectedRevision":first.revision})
        )
        .unwrap_err()
        .code,
        "memory/invalid-query"
    );
    conn.execute("DROP TABLE memories", []).unwrap();
    assert_eq!(
        memory_page_inner(&mut conn, &json!({"scopes":["user"]}))
            .unwrap_err()
            .code,
        "db/error"
    );
}

#[test]
fn byte_shortened_pages_keep_contiguous_offsets_and_full_result_revision() {
    let mut conn = db();
    conn.execute("DELETE FROM memories WHERE id >= 'm0020'", [])
        .unwrap();
    // UTF-8 byte accounting, not character counting; each item is about 90 KiB.
    conn.execute("UPDATE memories SET content=?1", ["字".repeat(30000)])
        .unwrap();
    let first = memory_page_inner(&mut conn, &json!({"scopes":["user"],"limit":100})).unwrap();
    assert_eq!(first.total, 20);
    assert!(!first.items.is_empty() && first.items.len() < 20);
    let offset = first.next_offset.unwrap();
    assert_eq!(offset, first.items.len());
    let second = memory_page_inner(
        &mut conn,
        &json!({"scopes":["user"],"limit":100,"offset":offset,"expectedRevision":first.revision}),
    )
    .unwrap();
    assert_eq!(second.revision, first.revision);
    assert_eq!(second.items[0].id, format!("m{offset:04}"));
    assert_eq!(offset + second.items.len(), 20);
    assert_eq!(second.next_offset, None);
    conn.execute(
        "UPDATE memories SET content=?1 WHERE id='m0019'",
        ["x".repeat(128 * 1024 + 1)],
    )
    .unwrap();
    assert_eq!(
        memory_page_inner(&mut conn, &json!({"scopes":["user"]}))
            .unwrap_err()
            .code,
        "memory/input-budget-exceeded"
    );
}

#[test]
fn a_scope_past_the_old_scan_budget_still_pages_and_recalls() {
    let mut conn = db();
    // 10050 rows of about 1 KiB: past both the 10000-row and the 8 MiB scan
    // budgets this read used to give up at.
    conn.execute_batch(
        "WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<9045)
         INSERT INTO memories (id,scope,kind,content,importance,evidence_count,pinned,status,created_at,updated_at)
         SELECT printf('b%05d', n),'user','fact',printf('Bulk evidence %d ', n)||hex(zeroblob(500)),0.1,1,0,'active','2026-09-12','2026-09-12' FROM ids;",
    )
    .unwrap();
    conn.execute(
        "UPDATE memories SET importance=0.9, content='Recall the lighthouse keeper' WHERE id='b09045'",
        [],
    )
    .unwrap();
    let top = memory_page_inner(&mut conn, &json!({"scopes":["user"],"limit":8})).unwrap();
    assert_eq!(top.total, 10050);
    assert_eq!(top.items.len(), 8);
    assert_eq!(top.items[0].id, "b09045");
    let found = memory_page_inner(
        &mut conn,
        &json!({"scopes":["user"],"query":"lighthouse keeper","limit":8}),
    )
    .unwrap();
    assert_eq!(found.total, 1);
    assert_eq!(found.items[0].id, "b09045");
    // The last page is still reachable and proves the same whole result.
    let last = memory_page_inner(
        &mut conn,
        &json!({"scopes":["user"],"limit":100,"offset":10000,"expectedRevision":top.revision}),
    )
    .unwrap();
    assert_eq!(last.revision, top.revision);
    assert_eq!(last.items.len(), 50);
    assert_eq!(last.next_offset, None);
}

#[test]
fn memory_search_gives_the_shared_cases_results() {
    // The same cases pin the TypeScript in-memory match (query-match.ts).
    let shared: Value = serde_json::from_str(include_str!(
        "../../../../packages/agent/src/memory/memory-query-cases.json"
    ))
    .unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    super::super::apply_connection_pragmas(&conn).unwrap();
    super::super::register_sql_functions(&conn).unwrap();
    super::super::run_migrations(&mut conn).unwrap();
    for memory in shared["memories"].as_array().unwrap() {
        conn.execute("INSERT INTO memories (id,scope,kind,content,importance,evidence_count,pinned,status,created_at,updated_at)
            VALUES (?1,'user','fact',?2,0.5,1,0,'active','2026-11-17','2026-11-17')",
            params![memory["id"].as_str().unwrap(), memory["content"].as_str().unwrap()]).unwrap();
    }
    for case in shared["cases"].as_array().unwrap() {
        let query = case["query"].as_str().unwrap();
        let page = memory_page_inner(
            &mut conn,
            &json!({"scopes":["user"], "query": query, "limit": 100}),
        )
        .unwrap();
        let mut found: Vec<String> = page.items.into_iter().map(|m| m.id).collect();
        found.sort();
        let mut expected: Vec<String> = case["matches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| id.as_str().unwrap().to_string())
            .collect();
        expected.sort();
        assert_eq!(found, expected, "query {query:?}");
    }
    // Content edits and deletions keep the index in step.
    conn.execute(
        "UPDATE memories SET content='Prefers Go now' WHERE id='rust'",
        [],
    )
    .unwrap();
    conn.execute("DELETE FROM memories WHERE id='habits'", [])
        .unwrap();
    let ids = |conn: &mut Connection, query: &str| -> Vec<String> {
        memory_page_inner(
            conn,
            &json!({"scopes":["user"], "query": query, "limit": 100}),
        )
        .unwrap()
        .items
        .into_iter()
        .map(|m| m.id)
        .collect()
    };
    assert!(ids(&mut conn, "programming").is_empty());
    assert_eq!(ids(&mut conn, "prefers"), vec!["rust".to_string()]);
    assert!(ids(&mut conn, "habit").is_empty());
}
