//! storage 的单元测试（`mod tests` 的独立文件形态 —— 仍是单元测试作用域，
//! 可访问父模块私有项；集成测试才放 crate 根的 tests/ 目录）。
use super::*;
#[path = "backup_restore_facts_tests.rs"]
mod backup_restore_facts_tests;
#[path = "book_context_tests.rs"]
mod book_context_tests;
#[path = "chat_replay_tests.rs"]
mod chat_replay_tests;
#[path = "chat_tests.rs"]
mod chat_tests;
#[path = "context_bundle_history_tests.rs"]
mod context_bundle_history_tests;
#[path = "context_bundle_publication_tests.rs"]
mod context_bundle_publication_tests;
#[path = "context_bundle_tests.rs"]
mod context_bundle_tests;
#[path = "conversation_insights_tests.rs"]
mod conversation_insights_tests;
#[path = "dormant_events_tests.rs"]
mod dormant_events_tests;
#[path = "profile_entities_tests.rs"]
mod profile_entities_tests;
#[path = "reading_progress_tests.rs"]
mod reading_progress_tests;
#[path = "reading_snapshot_tests.rs"]
mod reading_snapshot_tests;
#[path = "sync_model_tests.rs"]
mod sync_model_tests;

#[test]
fn durable_kv_single_key_reads_exact_committed_bytes_and_propagates_read_failure() {
    let mut conn = migrated_conn();
    conn.execute("INSERT INTO app_kv(key,value_json,updated_at) VALUES('owner:key','\"own\"','now'),('other:key','\"private\"','now')", []).unwrap();
    assert_eq!(
        get_kv_inner(&conn, "owner:key").unwrap().as_deref(),
        Some("\"own\"")
    );
    assert_eq!(get_kv_inner(&conn, "owner:../other:key").unwrap(), None);
    {
        let tx = conn.transaction().unwrap();
        tx.execute(
            "UPDATE app_kv SET value_json='\"rolled-back\"' WHERE key='owner:key'",
            [],
        )
        .unwrap();
    }
    assert_eq!(
        get_kv_inner(&conn, "owner:key").unwrap().as_deref(),
        Some("\"own\"")
    );
    conn.execute_batch("ALTER TABLE app_kv RENAME TO unavailable_kv")
        .unwrap();
    assert!(get_kv_inner(&conn, "owner:key").is_err());
}

fn test_conn() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    apply_connection_pragmas(&conn).expect("pragmas");
    register_sql_functions(&conn).expect("sql functions");
    conn
}

fn migrated_conn() -> Connection {
    let mut conn = test_conn();
    run_migrations(&mut conn).expect("migrate");
    conn
}

/// A throwaway data dir for paths that touch checkpoint/blob files. Leaked on
/// purpose (tests are short-lived processes); each call is unique.
fn scratch() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("read-aware-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

// The merge entry points grew a data dir (checkpoint files) and per-event
// relay seqs. The pre-existing suite exercises the log/projection semantics
// alone, so these shadows keep it readable; checkpoint tests call the real
// signatures.
fn apply_remote_events_inner(
    conn: &mut Connection,
    events: &[EventRow],
) -> Result<MergeReport, CommandError> {
    super::events::apply_remote_events_inner(conn, &scratch(), events, None)
}
fn stage_remote_events_inner(
    conn: &mut Connection,
    events: &[EventRow],
) -> Result<usize, CommandError> {
    super::events::stage_remote_events_inner(conn, &scratch(), events, None)
}
fn finalize_staged_events_inner(
    conn: &mut Connection,
) -> Result<Option<RebuildReport>, CommandError> {
    super::events::finalize_staged_events_inner(conn, &scratch())
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        params![name],
        |row| row.get(0),
    )
    .unwrap()
}

fn event(id: &str, wall: i64, counter: i64) -> EventRow {
    EventRow {
        id: id.to_string(),
        event_type: "book.imported".to_string(),
        hlc: Hlc {
            wall_ms: wall,
            counter,
            device_id: "device-a".to_string(),
        },
        schema_version: None,
        aggregate_type: Some("book".to_string()),
        aggregate_id: Some(format!("agg-{id}")),
        actor_id: None,
        origin: None,
        created_at: None,
        payload: serde_json::json!({ "bookId": format!("agg-{id}") }),
    }
}

#[test]
fn fresh_migrate_reaches_latest_and_retires_interim_tables() {
    let conn = migrated_conn();
    let version: i64 = conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
            r.get(0)
        })
        .unwrap();
    // Tracks MIGRATIONS rather than a literal, so appending a migration can't
    // silently rot this test the way a hard-coded version did.
    let latest = MIGRATIONS.iter().map(|(v, _, _)| *v).max().unwrap();
    assert_eq!(version, latest);
    for table in [
        "domain_events",
        "event_sync_state",
        "blob_objects",
        "blob_sync_state",
        "annotations_fts",
        "books",
        "annotations",
        "memories",
        "ai_conversations",
        "ai_messages",
        "app_kv",
        "local_device",
        "reading_time_totals",
        "reading_time_daily",
        "reading_time_hourly",
        "plugin_documents",
        "sync_profile",
        "sync_cursors",
    ] {
        assert!(table_exists(&conn, table), "missing table {table}");
    }
    // The bare v1 `events` table is retired by v3; `blobs` survives until
    // `externalize_inline_blobs` runs (it needs the filesystem root).
    assert!(!table_exists(&conn, "events"));
    assert!(table_exists(&conn, "blobs"));
}

#[test]
fn v3_carries_old_events_forward() {
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 2).expect("stage v2");
    conn.execute(
        "INSERT INTO events (id, type, hlc_wall, hlc_counter, hlc_device, payload)
             VALUES ('old-1', 'book.imported', 1700000000000, 0, 'dev', '{\"bookId\":\"b1\"}')",
        [],
    )
    .unwrap();
    run_migrations(&mut conn).expect("migrate to v3");
    let (event_type, created_at): (String, String) = conn
        .query_row(
            "SELECT type, created_at FROM domain_events WHERE id = 'old-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(event_type, "book.imported");
    assert!(created_at.starts_with("2023-11-14T"), "got {created_at}");
    assert!(!table_exists(&conn, "events"));
}

#[test]
fn ai_chat_replace_orders_by_seq_and_clear_leaves_tombstone() {
    let conn = migrated_conn();
    let insert_message = |id: &str, seq: i64, content: &str| {
        conn.execute(
            "INSERT INTO ai_messages
                (id, conversation_id, role, seq, content, created_at, attachments_json, parts_json)
             VALUES (?1, 'book-1', 'assistant', ?2, ?3, '2026-07-06T00:00:00Z', NULL, NULL)",
            params![id, seq, content],
        )
        .unwrap();
    };
    conn.execute(
        "INSERT INTO ai_conversations (id, created_at, updated_at)
         VALUES ('book-1', '2026-07-06T00:00:00Z', '2026-07-06T00:00:00Z')",
        [],
    )
    .unwrap();
    insert_message("m2", 1, "second");
    insert_message("m1", 0, "first");

    let mut stmt = conn
        .prepare("SELECT * FROM ai_messages WHERE conversation_id = 'book-1' ORDER BY seq")
        .unwrap();
    let contents: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>("content"))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(contents, vec!["first".to_string(), "second".to_string()]);

    // 同一 (conversation, seq) 不再唯一(v22):两台设备各自给同一本书的
    // 线程编号,合并后必然同 seq 不同 id——按 (seq, created_at, id) 交错。
    conn.execute(
        "INSERT INTO ai_messages
            (id, conversation_id, role, seq, content, created_at)
         VALUES ('m3', 'book-1', 'user', 0, 'peer', '2026-07-06T00:30:00Z')",
        [],
    )
    .unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT content FROM ai_messages WHERE conversation_id = 'book-1'
             ORDER BY seq, created_at, id",
        )
        .unwrap();
    let interleaved: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(interleaved, vec!["first", "peer", "second"]);

    // 清空：消息删除，会话行留墓碑
    conn.execute(
        "DELETE FROM ai_messages WHERE conversation_id = 'book-1'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE ai_conversations SET cleared_at = '2026-07-06T01:00:00Z' WHERE id = 'book-1'",
        [],
    )
    .unwrap();
    let (count, cleared): (i64, Option<String>) = conn
        .query_row(
            "SELECT (SELECT COUNT(*) FROM ai_messages WHERE conversation_id = 'book-1'),
                    cleared_at
             FROM ai_conversations WHERE id = 'book-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(count, 0);
    assert!(cleared.is_some());
}

#[test]
fn ai_message_error_column_roundtrips() {
    let conn = migrated_conn();
    conn.execute(
        "INSERT INTO ai_conversations (id, created_at, updated_at)
         VALUES ('book-1', '2026-07-10T00:00:00Z', '2026-07-10T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO ai_messages
            (id, conversation_id, role, seq, content, created_at, error)
         VALUES ('m1', 'book-1', 'assistant', 0, '', '2026-07-10T00:00:00Z', 'network reset')",
        [],
    )
    .unwrap();
    let error: Option<String> = conn
        .query_row("SELECT error FROM ai_messages WHERE id = 'm1'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(error.as_deref(), Some("network reset"));
    // 旧行（无 error）读出 NULL
    conn.execute(
        "INSERT INTO ai_messages
            (id, conversation_id, role, seq, content, created_at)
         VALUES ('m2', 'book-1', 'user', 1, 'q', '2026-07-10T00:00:00Z')",
        [],
    )
    .unwrap();
    let none: Option<String> = conn
        .query_row("SELECT error FROM ai_messages WHERE id = 'm2'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(none.is_none());
}

#[test]
fn memory_upsert_roundtrips_and_updates() {
    let conn = migrated_conn();
    let insert = |importance: f64, evidence: i64| {
        conn.execute(
            "INSERT INTO memories
                    (id, scope, kind, content, importance, evidence_count, pinned, status,
                     created_at, updated_at)
                 VALUES ('m1','user','preference','喜欢陀思妥耶夫斯基',?1,?2,0,'active',
                         '2026-07-01T00:00:00Z','2026-07-01T00:00:00Z')
                 ON CONFLICT(id) DO UPDATE SET
                    importance=excluded.importance, evidence_count=excluded.evidence_count",
            params![importance, evidence],
        )
        .unwrap();
    };
    insert(0.35, 1);
    insert(0.5, 2); // reinforce 语义：同 id 覆盖

    let memory = conn
        .query_row("SELECT * FROM memories WHERE id = 'm1'", [], row_to_memory)
        .unwrap();
    assert_eq!(memory.scope, "user");
    assert_eq!(memory.evidence_count, 2);
    assert!(!memory.pinned);
    assert_eq!(memory.status, "active");
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memories", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn externalize_moves_inline_blobs_to_files_and_drops_table() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = test_conn();
    run_migrations(&mut conn).expect("migrate");
    conn.execute(
        "INSERT INTO blobs (key, data) VALUES ('bookfile:b1', X'DEADBEEF')",
        [],
    )
    .unwrap();

    externalize_inline_blobs(&conn, dir.path()).expect("externalize");

    assert!(!table_exists(&conn, "blobs"));
    let bytes = get_blob_inner(&conn, dir.path(), "bookfile:b1").unwrap();
    assert_eq!(bytes, vec![0xDE, 0xAD, 0xBE, 0xEF]);
    let (kind, size, sha, uri): (String, i64, String, String) = conn
        .query_row(
            "SELECT kind, byte_size, sha256, storage_uri FROM blob_objects
                 WHERE key = 'bookfile:b1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(kind, "book_source");
    assert_eq!(size, 4);
    assert_eq!(
        sha,
        "5f78c33274e43fa9de5659265c1d917e25c03722dcb0b8d27db8d5feaa813953"
    );
    assert_eq!(uri, "blobs/bookfile%3Ab1");
    assert!(dir.path().join(&uri).is_file());
    // Externalized user blobs enter the push outbox.
    let pending: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM blob_sync_state WHERE blob_key = 'bookfile:b1'
                 AND push_state = 'pending'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(pending, 1);
    // Second run is a no-op (table gone).
    externalize_inline_blobs(&conn, dir.path()).expect("idempotent");
}

#[test]
fn blob_put_get_delete_roundtrip() {
    let dir = tempfile::tempdir().expect("tempdir");
    let conn = migrated_conn();
    let payload = b"hello book".to_vec();

    let result = put_blob_inner(
        &conn,
        dir.path(),
        "bookfile:b2",
        Some("application/epub+zip"),
        &payload,
    )
    .expect("put");
    assert_eq!(result.byte_size, 10);
    assert_eq!(
        get_blob_inner(&conn, dir.path(), "bookfile:b2").unwrap(),
        payload
    );

    delete_blob_inner(&conn, dir.path(), "bookfile:b2").expect("delete");
    assert!(get_blob_inner(&conn, dir.path(), "bookfile:b2")
        .unwrap()
        .is_empty());
    // Tombstone survives; bytes and outbox row are gone.
    let (deleted_at, uri): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT deleted_at, storage_uri FROM blob_objects WHERE key = 'bookfile:b2'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(deleted_at.is_some());
    assert!(uri.is_none());
    let outbox: i64 = conn
        .query_row("SELECT COUNT(*) FROM blob_sync_state", [], |row| row.get(0))
        .unwrap();
    assert_eq!(outbox, 0);
    // Re-putting the same key clears the tombstone (a re-import revives it).
    put_blob_inner(&conn, dir.path(), "bookfile:b2", None, &payload).expect("re-put");
    assert_eq!(
        get_blob_inner(&conn, dir.path(), "bookfile:b2").unwrap(),
        payload
    );
}

#[test]
fn blob_range_reads_only_the_requested_bytes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let conn = migrated_conn();
    let payload = b"0123456789abcdef";
    put_blob_inner(
        &conn,
        dir.path(),
        "bookfile:range",
        Some("application/pdf"),
        payload,
    )
    .expect("put");

    let (_, info) = get_blob_record_inner(&conn, dir.path(), "bookfile:range")
        .expect("info")
        .expect("record");
    assert_eq!(info.byte_size, payload.len() as u64);
    assert_eq!(info.mime_type.as_deref(), Some("application/pdf"));
    assert_eq!(
        info.sha256.as_deref(),
        Some("9f9f5111f7b27a781f1f1ddde5ebc2dd2b796bfc7365c9c28b548e564176929f")
    );
    assert_eq!(
        get_blob_range_inner(&conn, dir.path(), "bookfile:range", 4, 6, None).unwrap(),
        b"456789"
    );
    assert_eq!(
        get_blob_range_inner(&conn, dir.path(), "bookfile:range", 14, 20, None).unwrap(),
        b"ef"
    );
    assert!(
        get_blob_range_inner(&conn, dir.path(), "bookfile:range", 99, 4, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_blob_range_of_a_named_content_is_never_of_another() {
    let dir = tempfile::tempdir().expect("tempdir");
    let conn = migrated_conn();
    let put = |bytes: &[u8]| {
        put_blob_inner(&conn, dir.path(), "cover:b1", Some("image/png"), bytes)
            .expect("put")
            .sha256
    };
    let read =
        |sha: &str| get_blob_range_inner(&conn, dir.path(), "cover:b1", 2, 3, Some(sha)).unwrap();
    let first = put(b"0123456789");
    assert_eq!(read(&first), b"234");
    // Another cover of the same size.
    let second = put(b"abcdefghij");
    assert_eq!(read(&first), b"");
    assert_eq!(read(&second), b"cde");
    // The first one chosen again.
    put(b"0123456789");
    assert_eq!(read(&first), b"234");
    assert_eq!(read(&second), b"");
}

#[test]
fn blob_file_import_uses_native_copy_and_registers_hash() {
    let data_dir = tempfile::tempdir().expect("data dir");
    let source_dir = tempfile::tempdir().expect("source dir");
    let source_path = source_dir.path().join("large.epub");
    let payload = vec![0xA5; 3 * 1024 * 1024 + 17];
    std::fs::write(&source_path, &payload).expect("write source");
    let conn = migrated_conn();

    // The import path: hash the source once, then copy without re-reading.
    let (sha256, hashed_size) = crate::import::hash_file(&source_path).expect("hash");
    let place = new_blob_place(&conn, data_dir.path(), "bookfile:streamed").expect("place");
    let byte_size =
        copy_blob_file(data_dir.path(), &place, "bookfile:streamed", &source_path).expect("copy");
    let result = register_blob_inner(
        &conn,
        "bookfile:streamed",
        Some("application/epub+zip"),
        byte_size,
        sha256,
        &place,
    )
    .expect("register");

    assert_eq!(hashed_size, payload.len() as i64);
    assert_eq!(result.byte_size, payload.len() as i64);
    assert_eq!(result.sha256, format!("{:x}", Sha256::digest(&payload)));
    assert_eq!(
        get_blob_inner(&conn, data_dir.path(), "bookfile:streamed").unwrap(),
        payload
    );
    assert!(!data_dir
        .path()
        .join("blobs/bookfile%3Astreamed.tmp")
        .exists());
}

#[test]
fn blob_info_establishes_missing_legacy_content_revision() {
    let dir = tempfile::tempdir().unwrap();
    let conn = migrated_conn();
    let payload = b"0123456789abcdef";
    put_blob_inner(&conn, dir.path(), "bookfile:legacy-revision", None, payload).unwrap();
    conn.execute(
        "UPDATE blob_objects SET sha256 = NULL WHERE key = ?1",
        ["bookfile:legacy-revision"],
    )
    .unwrap();
    let (_, info) = get_blob_record_inner(&conn, dir.path(), "bookfile:legacy-revision")
        .unwrap()
        .unwrap();
    assert_eq!(
        info.sha256.as_deref(),
        Some("9f9f5111f7b27a781f1f1ddde5ebc2dd2b796bfc7365c9c28b548e564176929f")
    );
    let persisted: String = conn
        .query_row(
            "SELECT sha256 FROM blob_objects WHERE key = ?1",
            ["bookfile:legacy-revision"],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(Some(persisted), info.sha256);
}

#[test]
fn append_events_fills_envelope_and_outbox_once() {
    let mut conn = migrated_conn();
    append_events_inner(&mut conn, &[event("e1", 1_700_000_000_000, 0)]).expect("append");
    // Duplicate delivery (same id) is ignored and does not re-enter the outbox.
    append_events_inner(&mut conn, &[event("e1", 1_700_000_000_000, 0)]).expect("re-append");

    let (schema_version, actor, created_at, aggregate_id): (i64, String, String, String) = conn
        .query_row(
            "SELECT schema_version, actor_id, created_at, aggregate_id
                 FROM domain_events WHERE id = 'e1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(schema_version, 1);
    assert_eq!(actor, "local");
    assert!(created_at.starts_with("2023-11-14T"), "got {created_at}");
    assert_eq!(aggregate_id, "agg-e1");

    let events: i64 = conn
        .query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap();
    let outbox: i64 = conn
        .query_row("SELECT COUNT(*) FROM event_sync_state", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(events, 1);
    assert_eq!(outbox, 1);
}

#[test]
fn a_local_event_at_a_used_stamp_fails_the_batch_instead_of_vanishing() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_700_000_000_000, "b1", "One")]).unwrap();
    // Redelivering the same event stays the idempotent no-op it always was.
    let again =
        commit_events_inner(&mut conn, &[imported("e1", 1_700_000_000_000, "b1", "One")]).unwrap();
    assert_eq!(again.appended, 0);
    // A different event at that stamp (another process on this device minted
    // it) used to be dropped while the commit reported success.
    let clash = commit_events_inner(
        &mut conn,
        &[
            imported("e0", 1_699_999_999_000, "b0", "Zero"),
            imported("e2", 1_700_000_000_000, "b2", "Two"),
        ],
    )
    .unwrap_err();
    assert_eq!(clash.code, crate::error::CODE_EVENT_HLC_CONFLICT);
    // The whole batch rolled back: no log row, projection or outbox entry.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 1);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM event_sync_state"),
        1
    );
}

#[test]
fn a_pulled_event_at_a_used_stamp_is_skipped_without_failing_the_pull() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_700_000_000_000, "b1", "One")]).unwrap();
    let report = apply_remote_events_inner(
        &mut conn,
        &[
            imported("r1", 1_700_000_000_000, "b2", "Two"),
            imported("r2", 1_700_000_000_500, "b3", "Three"),
        ],
    )
    .unwrap();
    assert_eq!(report.appended, 1);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events WHERE id='r1'"),
        0
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events WHERE id='r2'"),
        1
    );
}

#[test]
fn ensure_local_device_is_stable() {
    let conn = migrated_conn();
    let first = ensure_local_device(&conn).expect("first");
    let second = ensure_local_device(&conn).expect("second");
    assert_eq!(first, second);
    assert!(!first.is_empty());
}

#[test]
fn fts_segment_bigrams_cjk_and_keeps_words() {
    assert_eq!(fts_segment("养成好习惯"), "养成 成好 好习 习惯");
    assert_eq!(fts_segment("read 好书 now"), "read 好书 now");
    assert_eq!(fts_segment("书"), "书");
    assert_eq!(fts_segment("読み方"), "読み み方"); // kana + han mix is one run
    assert_eq!(fts_segment("a,b"), "a b");
    assert_eq!(fts_segment("!!"), "");
}

#[test]
fn fts_match_expr_phrases_and_prefixes() {
    assert_eq!(fts_match_expr("习惯").as_deref(), Some("\"习惯\""));
    assert_eq!(fts_match_expr("养成好").as_deref(), Some("\"养成 成好\""));
    assert_eq!(fts_match_expr("hab").as_deref(), Some("\"hab\"*"));
    assert_eq!(fts_match_expr("习").as_deref(), Some("\"习\"*"));
    assert_eq!(
        fts_match_expr("习惯 habit").as_deref(),
        Some("\"习惯\" \"habit\"*")
    );
    // fts5 operators in user input are neutralized by quoting.
    assert_eq!(fts_match_expr("AND").as_deref(), Some("\"AND\"*"));
    assert_eq!(fts_match_expr("!!").as_deref(), None);
}

fn insert_annotation(conn: &Connection, id: &str, kind: &str, text: &str, content: Option<&str>) {
    conn.execute(
        "INSERT INTO annotations
                (id, book_id, type, text, content, created_at, updated_at)
             VALUES (?1, 'book-1', ?2, ?3, ?4, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        params![id, kind, text, content],
    )
    .expect("insert annotation");
}

fn search_ids(conn: &Connection, query: &str) -> Vec<String> {
    annotations_search_inner(conn, query, None, None)
        .expect("search")
        .into_iter()
        .map(|a| a.id)
        .collect()
}

#[test]
fn fts_search_matches_chinese_and_english_via_triggers() {
    let conn = migrated_conn();
    insert_annotation(&conn, "h1", "highlight", "养成好习惯需要时间", None);
    insert_annotation(
        &conn,
        "n1",
        "note",
        "quoted passage",
        Some("thoughts on habits"),
    );
    insert_annotation(&conn, "a1", "ask", "什么是复利效应", None);

    assert_eq!(search_ids(&conn, "习惯"), vec!["h1"]);
    assert_eq!(search_ids(&conn, "习"), vec!["h1"]); // 1-char prefix hits bigram
    assert_eq!(search_ids(&conn, "habit"), vec!["n1"]); // note CONTENT indexed, prefix
    assert_eq!(search_ids(&conn, "复利"), vec!["a1"]);
    assert!(search_ids(&conn, "不存在的词").is_empty());
    assert!(search_ids(&conn, "??").is_empty());

    // Filters compose with MATCH.
    let only_notes = annotations_search_inner(&conn, "habit", None, Some("note")).unwrap();
    assert_eq!(only_notes.len(), 1);
    let wrong_book = annotations_search_inner(&conn, "习惯", Some("book-2"), None).unwrap();
    assert!(wrong_book.is_empty());

    // Update re-indexes; delete drops the row from the index.
    conn.execute(
        "UPDATE annotations SET text = '完全不同的内容' WHERE id = 'h1'",
        [],
    )
    .unwrap();
    assert!(search_ids(&conn, "习惯").is_empty());
    assert_eq!(search_ids(&conn, "不同"), vec!["h1"]);
    conn.execute("DELETE FROM annotations WHERE id = 'h1'", [])
        .unwrap();
    assert!(search_ids(&conn, "不同").is_empty());
}

#[test]
fn fts_migration_populates_existing_rows() {
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 3).expect("stage v3");
    insert_annotation(&conn, "old-h", "highlight", "旧数据里的习惯养成", None);
    run_migrations(&mut conn).expect("migrate to v4");
    assert_eq!(search_ids(&conn, "习惯"), vec!["old-h"]);
}

#[test]
fn blob_file_names_are_safe_and_injective() {
    assert_eq!(blob_file_name("bookfile:b1"), "bookfile%3Ab1");
    assert_ne!(blob_file_name("a:b"), blob_file_name("a%3Ab"));
    assert!(blob_file_name("font:https://x/y?z=1")
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._-%".contains(c)));
}

// ─── Event application, rebuild, and drift detection ─────────────────────────

fn ev(id: &str, wall: i64, kind: &str, payload: serde_json::Value) -> EventRow {
    EventRow {
        id: id.to_string(),
        event_type: kind.to_string(),
        hlc: Hlc {
            wall_ms: wall,
            counter: 0,
            device_id: "device-a".to_string(),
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

fn imported(id: &str, wall: i64, book: &str, title: &str) -> EventRow {
    ev(
        id,
        wall,
        "book.imported",
        serde_json::json!({
            "bookId": book, "title": title, "author": "作者",
            "format": "epub", "fileName": "b.epub", "fileSize": 42,
            "sourceBlobKey": format!("bookfile:{book}"),
        }),
    )
}

fn scalar<T: rusqlite::types::FromSql>(conn: &Connection, sql: &str) -> T {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn folder_source_path_projects_and_is_never_erased_by_a_plain_import() {
    let mut conn = migrated_conn();
    let mut from_folder = imported("folder", 1_000, "b1", "Dune");
    from_folder.payload["sourcePath"] = serde_json::json!("Books/Sci-fi/Dune.epub");
    commit_events_inner(
        &mut conn,
        &[from_folder, imported("plain", 1_001, "b2", "Other")],
    )
    .unwrap();
    let path = |conn: &Connection, id: &str| -> Option<String> {
        conn.query_row("SELECT source_path FROM books WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .unwrap()
    };
    assert_eq!(path(&conn, "b1").as_deref(), Some("Books/Sci-fi/Dune.epub"));
    assert_eq!(path(&conn, "b2"), None);

    // A later import of the same id without provenance (genesis backfill, a
    // single-file re-import) keeps the known origin.
    commit_events_inner(&mut conn, &[imported("again", 2_000, "b1", "Dune")]).unwrap();
    assert_eq!(path(&conn, "b1").as_deref(), Some("Books/Sci-fi/Dune.epub"));
}

#[test]
fn narrativity_classification_and_digest_flavor_project_and_replay() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1, "b1", "乌合之众"),
            ev(
                "e2",
                2,
                "book.narrativityClassified",
                serde_json::json!({ "bookId": "b1", "narrativity": "expository" }),
            ),
            ev(
                "e3",
                3,
                "book.chapterDigested",
                serde_json::json!({
                    "bookId": "b1", "chapterIndex": 4,
                    "summary": "群体的时代",
                    "characters": [{ "name": "群体心理" }],
                    "relations": [], "digestVersion": 2, "flavor": "expository",
                }),
            ),
        ],
    )
    .unwrap();
    let narrativity: String = scalar(&conn, "SELECT narrativity FROM books WHERE id = 'b1'");
    assert_eq!(narrativity, "expository");
    let flavor: String = scalar(
        &conn,
        "SELECT flavor FROM chapter_digests WHERE book_id = 'b1' AND chapter_index = 4",
    );
    assert_eq!(flavor, "expository");
    // 旧事件（没有 flavor 字段）落 NULL —— 读端把 NULL 解释为 narrative。
    commit_events_inner(
        &mut conn,
        &[ev(
            "e4",
            4,
            "book.chapterDigested",
            serde_json::json!({
                "bookId": "b1", "chapterIndex": 5,
                "summary": "旧口径", "characters": [], "digestVersion": 2,
            }),
        )],
    )
    .unwrap();
    let legacy: Option<String> = scalar(
        &conn,
        "SELECT flavor FROM chapter_digests WHERE book_id = 'b1' AND chapter_index = 5",
    );
    assert_eq!(legacy, None);
}

#[test]
fn rust_and_sqlite_agree_on_event_timestamps() {
    // apply_event derives created_at in Rust; append_events derives it in SQL.
    // A mismatch would make replayed rows differ from live ones by timestamp
    // alone, which would look like drift forever.
    let conn = migrated_conn();
    for wall in [
        0_i64,
        1,
        1_700_000_000_123,
        999_999_999_999,
        1_500_000_000_000,
    ] {
        let sql: String = conn
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?1 / 1000.0, 'unixepoch')",
                params![wall],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(apply::iso_from_millis(wall), sql, "wall={wall}");
    }
    assert_eq!(apply::iso_from_millis(0), "1970-01-01T00:00:00.000Z");
}

#[test]
fn event_timestamps_follow_the_calendar_before_and_after_1970() {
    const DAY: i64 = 86_400_000;
    for (ms, iso) in [
        (-1, "1969-12-31T23:59:59.999Z"),
        (-DAY, "1969-12-31T00:00:00.000Z"),
        (DAY - 1, "1970-01-01T23:59:59.999Z"),
        (951_782_400_000, "2000-02-29T00:00:00.000Z"),
        (951_868_800_000, "2000-03-01T00:00:00.000Z"),
        (1_709_164_800_000, "2024-02-29T00:00:00.000Z"),
        (1_735_689_599_999, "2024-12-31T23:59:59.999Z"),
        (4_107_456_000_000, "2100-02-28T00:00:00.000Z"),
        (4_107_542_400_000, "2100-03-01T00:00:00.000Z"),
        (-2_203_977_600_000, "1900-02-28T00:00:00.000Z"),
        (-2_203_891_200_000, "1900-03-01T00:00:00.000Z"),
        (-62_162_121_600_000, "0000-02-29T00:00:00.000Z"),
        (-62_162_035_200_000, "0000-03-01T00:00:00.000Z"),
    ] {
        assert_eq!(apply::iso_from_millis(ms), iso, "{ms}");
    }
    // Month by month across every century rule, both ways from the epoch: the
    // first and last day of each month are where a wrong carry shows.
    let days_in = |year: i64, month: i64| match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    let check = |day: i64, (y, m, d): (i64, i64, i64)| {
        assert_eq!(
            apply::iso_from_millis(day * DAY),
            format!("{y:04}-{m:02}-{d:02}T00:00:00.000Z"),
            "day {day}"
        );
    };
    let mut day = 0;
    for year in 1970..2801 {
        for month in 1..=12 {
            check(day, (year, month, 1));
            day += days_in(year, month);
            check(day - 1, (year, month, days_in(year, month)));
        }
    }
    let mut day = 0;
    for year in (0..1970).rev() {
        for month in (1..=12).rev() {
            check(day - 1, (year, month, days_in(year, month)));
            day -= days_in(year, month);
            check(day, (year, month, 1));
        }
    }
}

#[test]
fn the_boot_theme_is_the_choice_the_reader_saved_or_the_systems() {
    let conn = migrated_conn();
    let set = |key: &str, value: &str| {
        conn.execute(
            "INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, 'now')
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, value],
        )
        .unwrap();
    };
    assert_eq!(read_boot_theme(&conn), None, "a fresh library");
    for (settings, theme) in [
        (r#"{"theme":"light"}"#, Some("light")),
        (r#"{"theme":"dark"}"#, Some("dark")),
        (r#"{"theme":"system"}"#, None),
        (r#"{"theme":"sepia"}"#, None),
        (r#"{"theme":7}"#, None),
        (r#"{}"#, None),
        ("not json", None),
    ] {
        set("read-aware-app-settings", settings);
        assert_eq!(read_boot_theme(&conn), theme, "{settings}");
    }
    // A plugin's skin is as light or dark as the snapshot of that very skin.
    set(
        "read-aware-app-settings",
        r#"{"theme":"plugin:paper:night"}"#,
    );
    assert_eq!(read_boot_theme(&conn), None, "a skin never applied here");
    for (skin, theme) in [
        (
            r#"{"ref":"plugin:paper:night","polarity":"dark"}"#,
            Some("dark"),
        ),
        (
            r#"{"ref":"plugin:paper:night","polarity":"light"}"#,
            Some("light"),
        ),
        (r#"{"ref":"plugin:paper:night","polarity":"dim"}"#, None),
        (r#"{"ref":"plugin:paper:night"}"#, None),
        (r#"{"ref":"plugin:paper:day","polarity":"light"}"#, None),
        (r#"{"polarity":"dark"}"#, None),
        ("not json", None),
    ] {
        set("read-aware-app-skin", skin);
        assert_eq!(read_boot_theme(&conn), theme, "{skin}");
    }
    // The snapshot of an earlier skin says nothing about a plain choice.
    set("read-aware-app-skin", r#"{"ref":"dark","polarity":"dark"}"#);
    set("read-aware-app-settings", r#"{"theme":"light"}"#);
    assert_eq!(read_boot_theme(&conn), Some("light"));
    set("read-aware-app-settings", r#"{"theme":"system"}"#);
    set(
        "read-aware-app-skin",
        r#"{"ref":"system","polarity":"dark"}"#,
    );
    assert_eq!(read_boot_theme(&conn), None, "the system decides");
}

#[test]
fn collection_opened_keeps_the_latest_opening_whatever_order_it_arrives_in() {
    let mut conn = migrated_conn();
    let opened = |id: &str, wall: i64| {
        ev(
            id,
            wall,
            "collection.opened",
            serde_json::json!({ "collectionId": "c1" }),
        )
    };
    let created = ev(
        "e0",
        1_000,
        "collection.created",
        serde_json::json!({ "collectionId": "c1", "name": "科幻" }),
    );
    commit_events_inner(&mut conn, &[created]).unwrap();
    let last_opened = |conn: &Connection| -> Option<String> {
        conn.query_row(
            "SELECT last_opened_at FROM collections WHERE id = 'c1'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    // Never opened: no recency of its own.
    assert_eq!(last_opened(&conn), None);

    commit_events_inner(&mut conn, &[opened("e1", 3_000)]).unwrap();
    assert_eq!(
        last_opened(&conn).as_deref(),
        Some(apply::iso_from_millis(3_000).as_str())
    );
    // An older opening synced in later does not move it back.
    commit_events_inner(&mut conn, &[opened("e2", 2_000)]).unwrap();
    assert_eq!(
        last_opened(&conn).as_deref(),
        Some(apply::iso_from_millis(3_000).as_str())
    );
    commit_events_inner(&mut conn, &[opened("e3", 4_000)]).unwrap();
    assert_eq!(
        last_opened(&conn).as_deref(),
        Some(apply::iso_from_millis(4_000).as_str())
    );
    // Opening a collection that is gone changes nothing.
    commit_events_inner(
        &mut conn,
        &[ev(
            "e4",
            5_000,
            "collection.opened",
            serde_json::json!({ "collectionId": "missing" }),
        )],
    )
    .unwrap();
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM collections", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn commit_derives_projections_from_events_alone() {
    let mut conn = migrated_conn();
    let report = commit_events_inner(
        &mut conn,
        &[
            ev(
                "e0",
                1_000,
                "collection.created",
                serde_json::json!({ "collectionId": "c1", "name": "科幻" }),
            ),
            imported("e1", 1_001, "b1", "沙丘"),
            ev(
                "e2",
                1_002,
                "book.addedToCollection",
                serde_json::json!({ "bookId": "b1", "collectionId": "c1" }),
            ),
            ev(
                "e3",
                1_003,
                "highlight.created",
                serde_json::json!({
                    "highlightId": "h1", "bookId": "b1", "anchor": "epubcfi(/6/4)",
                    "text": "恐惧是思维杀手", "color": "yellow",
                }),
            ),
            ev(
                "e4",
                1_004,
                "book.progressed",
                serde_json::json!({
                    "bookId": "b1", "locator": "epubcfi(/6/8)", "progressPercent": 37.5,
                    "status": "reading", "currentLocation": 30, "totalLocations": 80,
                }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(report.appended, 5);
    assert_eq!(report.applied, 5);

    // No frontend write touched these tables — every row came from the log.
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "沙丘"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT collection_id FROM books WHERE id='b1'"),
        "c1"
    );
    assert_eq!(
        scalar::<f64>(&conn, "SELECT progress_percent FROM books WHERE id='b1'"),
        37.5
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT reading_status FROM books WHERE id='b1'"),
        "reading"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT color FROM annotations WHERE id='h1'"),
        "yellow"
    );
    // The projection carries ReaderProgress verbatim, anchor included, and
    // encodes numbers the way the frontend's JSON.stringify does.
    let progress: String = scalar(&conn, "SELECT progress_json FROM books WHERE id='b1'");
    assert!(progress.contains("epubcfi(/6/8)"), "progress={progress}");
    assert!(
        progress.contains("\"progressPercent\":37.5"),
        "progress={progress}"
    );
}

#[test]
fn redelivered_events_do_not_double_apply() {
    let mut conn = migrated_conn();
    let batch = vec![
        imported("e1", 1_000, "b1", "沙丘"),
        ev(
            "e2",
            1_001,
            "book.timeRecorded",
            serde_json::json!({
                "bookId": "b1", "ms": 60_000, "atEpochMs": 1_700_000_000_000_i64,
                "localDay": "2023-11-15", "localHour": 6,
            }),
        ),
    ];
    let first = commit_events_inner(&mut conn, &batch).unwrap();
    let second = commit_events_inner(&mut conn, &batch).unwrap();

    assert_eq!(first.appended, 2);
    assert_eq!(
        second.appended, 0,
        "duplicate ids must be rejected by the log"
    );
    // reading_time accumulates, so a second apply would silently double it.
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        60_000
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT ms FROM reading_time_daily WHERE book_id='b1'"
        ),
        60_000
    );
}

#[test]
fn a_failed_event_rolls_back_the_whole_commit() {
    let mut conn = migrated_conn();
    let result = commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            // Missing `title`: a projection column that cannot be defaulted.
            ev(
                "e2",
                1_001,
                "book.imported",
                serde_json::json!({ "bookId": "b2", "format": "epub", "fileName": "x", "fileSize": 1 }),
            ),
        ],
    );
    assert!(result.is_err(), "malformed payload must fail the commit");
    // Atomicity: the good event in the same batch left no trace either.
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 0);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        0
    );
}

#[test]
fn rebuild_reproduces_projections_including_cover_verdicts() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            imported("e2", 1_001, "b2", "神经漫游者"),
            ev(
                "e3",
                1_002,
                "note.created",
                serde_json::json!({
                    "noteId": "n1", "bookId": "b1", "quotedText": "引用", "body": "笔记正文",
                }),
            ),
            ev("e4", 1_003, "book.removed", serde_json::json!({ "bookId": "b2" })),
            ev(
                "e5",
                1_004,
                "book.coverExtracted",
                serde_json::json!({ "bookId": "b1", "status": "ready", "coverBlobKey": "cover:b1" }),
            ),
        ],
    )
    .unwrap();

    let before_books = scalar::<i64>(&conn, "SELECT COUNT(*) FROM books");
    let report = {
        let tx = conn.transaction().unwrap();
        let r = replay_into(&tx).unwrap();
        tx.commit().unwrap();
        r
    };

    assert_eq!(report.events_replayed, 5);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"),
        before_books
    );
    // book.removed replayed: b2 stays gone, and so do its annotations.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM books WHERE id='b2'"),
        0
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT content FROM annotations WHERE id='n1'"),
        "笔记正文"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT text FROM annotations WHERE id='n1'"),
        "引用"
    );
    // The cover verdict is a projection now: replay reproduces it from the log.
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b1'"),
        "ready"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_blob_key FROM books WHERE id='b1'"),
        "cover:b1"
    );
}

#[test]
fn cover_verdicts_project_and_a_merge_adopts_them() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            imported("e2", 1_001, "b2", "沙丘（副本）"),
            ev(
                "e3",
                1_002,
                "book.coverExtracted",
                serde_json::json!({ "bookId": "b2", "status": "ready", "coverBlobKey": "cover:b2" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b1'"),
        "unchecked"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b2'"),
        "ready"
    );
    // The blob manifest row follows the verdict on a device without the bytes.
    assert_eq!(
        scalar::<String>(&conn, "SELECT kind FROM blob_objects WHERE key='cover:b2'"),
        "cover_image"
    );

    // Same content: the keeper inherits the merged record's cover verdict.
    commit_events_inner(
        &mut conn,
        &[ev(
            "e4",
            1_003,
            "book.merged",
            serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b1'"),
        "ready"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_blob_key FROM books WHERE id='b1'"),
        "cover:b2"
    );

    // 'none' closes the question and clears the key.
    commit_events_inner(
        &mut conn,
        &[ev(
            "e5",
            1_004,
            "book.coverExtracted",
            serde_json::json!({ "bookId": "b1", "status": "none" }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b1'"),
        "none"
    );
    assert!(
        scalar::<Option<String>>(&conn, "SELECT cover_blob_key FROM books WHERE id='b1'").is_none()
    );
}

#[test]
fn legacy_inline_covers_are_lifted_into_the_blob_store() {
    let data_dir = tempfile::tempdir().expect("data dir");
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, COVER_PROJECTION_VERSION - 1).expect("migrate to v23");
    conn.execute(
        "INSERT INTO books (id, title, author, format, file_name, mime_type, file_size,
             cover_url, cover_checked, created_at, updated_at, progress_percent,
             reading_status, starred)
         VALUES ('b1', 'T', 'A', 'epub', 'b.epub', '', 1, ?1, 1, 'x', 'x', 0, 'unread', 0),
                ('b2', 'T2', 'A', 'epub', 'c.epub', '', 1, NULL, 1, 'x', 'x', 0, 'unread', 0),
                ('b3', 'T3', 'A', 'epub', 'd.epub', '', 1, NULL, 0, 'x', 'x', 0, 'unread', 0),
                ('b4', 'T4', 'A', 'epub', 'e.epub', '', 1, 'data:image/png;base64,AAAA', 1, 'x', 'x', 0, 'unread', 0)",
        params![{
            use base64::{engine::general_purpose::STANDARD, Engine as _};
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbImage::from_pixel(8, 12, image::Rgb([9, 9, 9]))
                .write_to(&mut out, image::ImageFormat::Png)
                .unwrap();
            format!("data:image/png;base64,{}", STANDARD.encode(out.into_inner()))
        }],
    )
    .unwrap();

    run_migrations_up_to(&mut conn, COVER_PROJECTION_VERSION).expect("migrate to v24");
    materialize_legacy_covers(&conn, data_dir.path()).expect("lift covers");
    run_migrations(&mut conn).expect("finish migrations");

    // b1: artwork lifted, verdict ready, blob registered and queued for push.
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b1'"),
        "ready"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_blob_key FROM books WHERE id='b1'"),
        "cover:b1"
    );
    assert!(get_blob_record_inner(&conn, data_dir.path(), "cover:b1")
        .unwrap()
        .is_some());
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT push_state FROM blob_sync_state WHERE blob_key='cover:b1'"
        ),
        "pending"
    );
    // b2: checked, no cover → none. b3: never checked → unchecked.
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b2'"),
        "none"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b3'"),
        "unchecked"
    );
    // b4: an undecodable data URL is not a cover — back to unchecked, not junk.
    assert_eq!(
        scalar::<String>(&conn, "SELECT cover_status FROM books WHERE id='b4'"),
        "unchecked"
    );
    // The inline columns are gone.
    let has_cover_url: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('books') WHERE name = 'cover_url')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!has_cover_url);
    // Running the lift again is a no-op.
    materialize_legacy_covers(&conn, data_dir.path()).expect("idempotent");
}

#[test]
fn verify_passes_when_every_row_came_from_the_log() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev(
                "e2",
                1_001,
                "highlight.created",
                serde_json::json!({ "highlightId": "h1", "bookId": "b1", "text": "片段" }),
            ),
            ev(
                "e3",
                1_002,
                "memory.promoted",
                serde_json::json!({
                    "memoryId": "m1", "kind": "preference", "scope": "book",
                    "bookId": "b1", "content": "偏好长句", "importance": 0.7,
                }),
            ),
        ],
    )
    .unwrap();

    let tx = conn.transaction().unwrap();
    let mut live = std::collections::BTreeMap::new();
    for spec in apply::DIFF_SPECS {
        live.insert(spec.table, snapshot_table(&tx, spec).unwrap());
    }
    replay_into(&tx).unwrap();
    for spec in apply::DIFF_SPECS {
        assert_eq!(
            snapshot_table(&tx, spec).unwrap(),
            live[spec.table],
            "table {} differs after replay",
            spec.table
        );
    }
    tx.rollback().unwrap();
}

#[test]
fn verify_detects_a_projection_write_the_log_never_saw() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    // Exactly the old failure mode: a row written straight to the projection
    // while its event append was dropped.
    conn.execute(
        "INSERT INTO annotations (id, book_id, type, text, created_at, updated_at)
         VALUES ('ghost', 'b1', 'highlight', '幽灵高亮', '2026-01-01T00:00:00.000Z',
                 '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();

    let spec = apply::DIFF_SPECS
        .iter()
        .find(|s| s.table == "annotations")
        .unwrap();
    let tx = conn.transaction().unwrap();
    let live = snapshot_table(&tx, spec).unwrap();
    replay_into(&tx).unwrap();
    let replayed = snapshot_table(&tx, spec).unwrap();
    tx.rollback().unwrap();

    assert_eq!(live.len(), 1, "the ghost row is present live");
    assert!(replayed.is_empty(), "a replay cannot produce it");
    assert_ne!(live, replayed, "verify must flag this as drift");
}

#[test]
fn unknown_and_unprojected_events_are_accepted_but_change_nothing() {
    let mut conn = migrated_conn();
    let report = commit_events_inner(
        &mut conn,
        &[
            // A type only a newer build knows about.
            ev(
                "e1",
                1_000,
                "book.teleported",
                serde_json::json!({ "bookId": "b9" }),
            ),
            ev(
                "e2",
                1_001,
                "profile.futureFieldUpdated",
                serde_json::json!({ "displayName": "破晓" }),
            ),
            ev(
                "e3",
                1_002,
                "book.coverExtracted",
                serde_json::json!({ "bookId": "b9", "status": "ready" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(report.appended, 3, "the log keeps everything");
    assert_eq!(report.applied, 0, "none of them owns a projection row");
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 0);
}

#[test]
fn whole_percentages_serialize_without_a_fractional_part() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev(
                "e2",
                1_001,
                "book.progressed",
                serde_json::json!({
                    "bookId": "b1", "locator": "epubcfi(/6/2)", "progressPercent": 63,
                    "currentLocation": 10, "totalLocations": 16,
                }),
            ),
        ],
    )
    .unwrap();
    let progress: String = scalar(&conn, "SELECT progress_json FROM books WHERE id='b1'");
    // JS writes `63`; Rust must not write `63.0` for the same value, or every
    // historical row would read as drift purely over formatting.
    assert!(
        progress.contains("\"progressPercent\":63"),
        "progress={progress}"
    );
    assert!(!progress.contains("63.0"), "progress={progress}");
}

#[test]
fn reading_time_genesis_reproduces_the_aggregates_exactly() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    // Pre-event-era state: aggregates written directly, no events behind them.
    for (day, ms) in [("2026-07-01", 3_600_000_i64), ("2026-07-02", 1_800_000)] {
        conn.execute(
            "INSERT INTO reading_time_daily (book_id, local_day, ms) VALUES ('b1', ?1, ?2)",
            params![day, ms],
        )
        .unwrap();
    }
    for (hour, ms) in [(9_i64, 4_000_000_i64), (22, 1_400_000)] {
        conn.execute(
            "INSERT INTO reading_time_hourly (book_id, local_hour, ms) VALUES ('b1', ?1, ?2)",
            params![hour, ms],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO reading_time_totals (book_id, total_ms, first_started_at, last_read_at)
         VALUES ('b1', 5400000, 1751328000000, 1751500000000)",
        [],
    )
    .unwrap();

    /// (total, first, last, daily rows, hourly rows)
    type Aggregates = (i64, i64, i64, Vec<(String, i64)>, Vec<(i64, i64)>);
    fn aggregates(c: &Connection) -> Aggregates {
        let (total, first, last) = c
            .query_row(
                "SELECT total_ms, first_started_at, last_read_at
                   FROM reading_time_totals WHERE book_id = 'b1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let mut d = c
            .prepare("SELECT local_day, ms FROM reading_time_daily ORDER BY local_day")
            .unwrap();
        let days = d
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let mut h = c
            .prepare("SELECT local_hour, ms FROM reading_time_hourly ORDER BY local_hour")
            .unwrap();
        let hours = h
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        (total, first, last, days, hours)
    }
    let original = aggregates(&conn);

    let synthesized = reading_time_genesis_inner(&mut conn).unwrap();
    assert!(synthesized > 0, "expected synthesized ticks");
    assert_eq!(
        aggregates(&conn),
        original,
        "reconstruction must leave every statistic untouched"
    );

    // Second run is a no-op: the log now covers the aggregates exactly, so the
    // deficit it computes is zero. (A count-based guard would be wrong here —
    // a library can hold a FEW real timeRecorded events from the old path.)
    assert_eq!(reading_time_genesis_inner(&mut conn).unwrap(), 0);

    // And now the log stands on its own: wipe the tables, replay, same numbers.
    // This is what makes rebuild_projections safe on a library with history.
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(
        aggregates(&conn),
        original,
        "a full replay must reproduce them"
    );
}

#[test]
fn reading_time_genesis_tops_up_around_events_already_in_the_log() {
    let mut conn = migrated_conn();
    // One real tick made it into the log through the old best-effort path...
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev(
                "e2",
                1_001,
                "book.timeRecorded",
                serde_json::json!({
                    "bookId": "b1", "ms": 600_000, "atEpochMs": 1_751_328_000_000_i64,
                    "localDay": "2026-07-01", "localHour": 9,
                }),
            ),
        ],
    )
    .unwrap();
    // ...while the projection accumulated far more that never got logged, half
    // of it in another hour.
    conn.execute_batch(
        "UPDATE reading_time_daily SET ms = 3600000 WHERE book_id='b1';
         UPDATE reading_time_totals SET total_ms = 3600000 WHERE book_id='b1';
         UPDATE reading_time_hourly SET ms = 1800000 WHERE book_id='b1';
         INSERT INTO reading_time_hourly (book_id, local_hour, ms) VALUES ('b1', 21, 1800000);",
    )
    .unwrap();
    let before = reading_time_rows(&conn);

    let synthesized = reading_time_genesis_inner(&mut conn).unwrap();
    assert!(synthesized > 0);

    // Replaying everything must land on the projection's values, hour by hour,
    // not on 3_600_000 + 600_000, which is what synthesizing the full amount on
    // top of the already-logged tick would produce.
    rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(reading_time_rows(&conn), before);
}

/// The three reading-time tables, as `(book, …)` rows in key order.
type ReadingTimeRows = (
    Vec<(String, i64, Option<i64>, Option<i64>)>,
    Vec<(String, String, i64)>,
    Vec<(String, i64, i64)>,
);

fn reading_time_rows(conn: &Connection) -> ReadingTimeRows {
    let wire = reading_time_load_conn(conn, None).unwrap();
    let totals = wire.totals.into_iter();
    let daily = wire.daily.into_iter();
    let hourly = wire.hourly.into_iter();
    (
        totals
            .map(|t| (t.book_id, t.total_ms, t.first_started_at, t.last_read_at))
            .collect(),
        daily.map(|d| (d.book_id, d.local_day, d.ms)).collect(),
        hourly.map(|h| (h.book_id, h.local_hour, h.ms)).collect(),
    )
}

/// A library whose reading time predates the log: `days` and `hours` of one
/// book, read between `bounds`.
fn read_before_the_log(
    days: &[(&str, i64)],
    hours: &[(i64, i64)],
    bounds: (Option<i64>, Option<i64>),
) -> Connection {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    let wire = ReadingTimeWire {
        totals: vec![ReadingTimeTotalRow {
            book_id: "b1".into(),
            total_ms: days.iter().map(|(_, ms)| ms).sum(),
            first_started_at: bounds.0,
            last_read_at: bounds.1,
        }],
        daily: days
            .iter()
            .map(|(day, ms)| ReadingTimeDailyRow {
                book_id: "b1".into(),
                local_day: (*day).into(),
                ms: *ms,
            })
            .collect(),
        hourly: hours
            .iter()
            .map(|(hour, ms)| ReadingTimeHourlyRow {
                book_id: "b1".into(),
                local_hour: *hour,
                ms: *ms,
            })
            .collect(),
        open: vec![],
    };
    reading_time_import_inner(&mut conn, &wire).unwrap();
    conn
}

#[test]
fn reading_time_genesis_keeps_every_margin_of_any_grid() {
    // Prime sizes, so no share of the split is whole.
    let days = [
        ("2026-07-01", 7_919),
        ("2026-07-02", 13),
        ("2026-07-03", 104_729),
    ];
    let grids: [&[(i64, i64)]; 3] = [
        &[(0, 112_661)],
        &[(8, 1), (9, 56_330), (23, 56_330)],
        &[(1, 11), (2, 101), (3, 1_009), (4, 10_007), (5, 101_533)],
    ];
    for hours in grids {
        let mut conn = read_before_the_log(&days, hours, (Some(1_000), Some(9_000)));
        let before = reading_time_rows(&conn);
        assert_eq!(before.2.iter().map(|(_, _, ms)| ms).sum::<i64>(), 112_661);
        assert!(reading_time_genesis_inner(&mut conn).unwrap() >= 3);
        let empty = "SELECT COUNT(*) FROM domain_events
                      WHERE type='book.timeRecorded' AND json_extract(payload_json, '$.ms') <= 0";
        assert_eq!(scalar::<i64>(&conn, empty), 0, "{hours:?}");
        rebuild_projections_inner(&mut conn).unwrap();
        assert_eq!(reading_time_rows(&conn), before, "{hours:?}");
    }
}

#[test]
fn reading_time_genesis_keeps_the_days_when_the_hours_say_less() {
    // 11 ms by day, 4 by hour: the hours are scaled up to the days, and what
    // rounding leaves over goes to the hour read most.
    let days = [("2026-07-01", 7), ("2026-07-02", 4)];
    let mut conn = read_before_the_log(&days, &[(9, 1), (22, 2), (23, 1)], (Some(1), Some(9)));
    let before = reading_time_rows(&conn);
    reading_time_genesis_inner(&mut conn).unwrap();
    rebuild_projections_inner(&mut conn).unwrap();
    let after = reading_time_rows(&conn);
    assert_eq!((after.0, after.1), (before.0, before.1));
    let hours: Vec<(i64, i64)> = after.2.into_iter().map(|(_, h, ms)| (h, ms)).collect();
    assert_eq!(hours, [(9, 2), (22, 7), (23, 2)]);
}

#[test]
fn reading_time_genesis_keeps_when_a_book_was_first_and_last_read() {
    /// (time by day, time by hour)
    type Grid = (&'static [(&'static str, i64)], &'static [(i64, i64)]);
    let one_sitting: Grid = (&[("2026-07-01", 60_000)], &[(9, 60_000)]);
    let two_days: Grid = (
        &[("2026-07-01", 60_000), ("2026-07-02", 60_000)],
        &[(9, 120_000)],
    );
    let three_days: Grid = (
        &[
            ("2026-07-01", 60_000),
            ("2026-07-02", 60_000),
            ("2026-07-03", 5),
        ],
        &[(9, 120_005)],
    );
    for (days, hours) in [one_sitting, two_days, three_days] {
        let mut conn = read_before_the_log(days, hours, (Some(5_000), Some(8_000)));
        let before = reading_time_rows(&conn);
        reading_time_genesis_inner(&mut conn).unwrap();
        rebuild_projections_inner(&mut conn).unwrap();
        assert_eq!(reading_time_rows(&conn), before, "{days:?}");
    }
    // Only one of the two known: the other is as good a guess, not 1970.
    for bounds in [(Some(5_000), None), (None, Some(5_000))] {
        let mut conn = read_before_the_log(two_days.0, two_days.1, bounds);
        reading_time_genesis_inner(&mut conn).unwrap();
        rebuild_projections_inner(&mut conn).unwrap();
        let (_, total, first, last) = reading_time_rows(&conn).0.remove(0);
        assert_eq!((total, first, last), (120_000, Some(5_000), Some(5_000)));
    }
}

// ─── Secret storage ──────────────────────────────────────────────────────────

#[test]
fn secrets_round_trip_and_are_useless_without_the_key_file() {
    use crate::secrets::{decrypt, encrypt};
    let dir = tempfile::tempdir().unwrap();
    let sealed = encrypt(dir.path(), "sk-live-abc123").unwrap();

    // Never at rest in the clear — that is the whole point of this backend.
    assert!(!sealed.contains("sk-live"), "sealed={sealed}");
    assert_eq!(decrypt(dir.path(), &sealed).unwrap(), "sk-live-abc123");

    // Fresh nonce per write: the same plaintext must not seal to the same blob.
    let again = encrypt(dir.path(), "sk-live-abc123").unwrap();
    assert_ne!(sealed, again);
    assert_eq!(decrypt(dir.path(), &again).unwrap(), "sk-live-abc123");

    // Walking off with the database alone yields ciphertext and nothing else.
    let elsewhere = tempfile::tempdir().unwrap();
    assert!(decrypt(elsewhere.path(), &sealed).is_err());

    // Tampering is detected rather than silently decrypting to garbage (GCM).
    let mut corrupted = sealed.clone().into_bytes();
    let last = corrupted.len() - 2;
    corrupted[last] = if corrupted[last] == b'A' { b'B' } else { b'A' };
    assert!(decrypt(dir.path(), &String::from_utf8(corrupted).unwrap()).is_err());
}

#[test]
fn concurrent_first_use_secret_writes_share_one_key() {
    // The Android-connect race: on a fresh install (no key file), session and
    // master key are sealed concurrently. Both must decrypt afterwards — i.e.
    // exactly one key may ever be minted, no matter who wins the write.
    use crate::secrets::{decrypt, encrypt};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_path_buf();
    let writers: Vec<_> = (0..8)
        .map(|i| {
            let p = path.clone();
            std::thread::spawn(move || (i, encrypt(&p, &format!("secret-{i}")).unwrap()))
        })
        .collect();
    for writer in writers {
        let (i, sealed) = writer.join().unwrap();
        assert_eq!(
            decrypt(&path, &sealed).unwrap(),
            format!("secret-{i}"),
            "writer {i} was sealed under a key that lost the creation race"
        );
    }
}

#[test]
fn the_secret_key_file_is_owner_only() {
    use crate::secrets::encrypt;
    let dir = tempfile::tempdir().unwrap();
    encrypt(dir.path(), "x").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.path().join("secret.key"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "got {:o}", mode & 0o777);
    }
}

// ─── Sync merge: apply_remote_events and cross-device convergence ────────────

fn ev_on(device: &str, id: &str, wall: i64, kind: &str, payload: serde_json::Value) -> EventRow {
    EventRow {
        hlc: Hlc {
            wall_ms: wall,
            counter: 0,
            device_id: device.to_string(),
        },
        ..ev(id, wall, kind, payload)
    }
}

fn all_events(conn: &Connection) -> Vec<EventRow> {
    let mut stmt = conn
        .prepare(
            "SELECT * FROM domain_events
             ORDER BY hlc_wall_ms, hlc_counter, hlc_device",
        )
        .unwrap();
    let events = stmt
        .query_map([], row_to_event)
        .unwrap()
        .map(Result::unwrap)
        .collect();
    events
}

/// Every event-derived table as canonical row multisets — the "are these two
/// devices in the same state" comparison the convergence tests are about.
fn projection_snapshots(
    conn: &mut Connection,
) -> std::collections::BTreeMap<&'static str, std::collections::BTreeMap<String, i64>> {
    let tx = conn.transaction().unwrap();
    let mut out = std::collections::BTreeMap::new();
    for spec in apply::DIFF_SPECS {
        out.insert(spec.table, snapshot_table(&tx, spec).unwrap());
    }
    tx.rollback().unwrap();
    out
}

#[test]
fn merged_remote_events_apply_but_never_enter_the_outbox() {
    let mut conn = migrated_conn();
    let report = apply_remote_events_inner(
        &mut conn,
        &[
            imported("r1", 1_000, "b1", "沙丘"),
            ev_on(
                "device-b",
                "r2",
                1_001,
                "highlight.created",
                serde_json::json!({ "highlightId": "h1", "bookId": "b1", "text": "香料" }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(report.appended, 2);
    assert_eq!(report.applied, 2);
    assert!(!report.replayed);
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "沙丘"
    );
    // The whole point of the Remote source: a pull must not echo back as a push.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM event_sync_state"),
        0
    );

    // Redelivery of an already-merged batch is a complete no-op.
    let again =
        apply_remote_events_inner(&mut conn, &[imported("r1", 1_000, "b1", "沙丘")]).unwrap();
    assert_eq!(again.appended, 0);
    assert!(!again.replayed);
}

#[test]
fn v22_downgrades_the_conversation_seq_index_on_an_existing_db() {
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 21).expect("stage v21");
    let insert = |conn: &Connection, id: &str| {
        conn.execute(
            "INSERT INTO ai_messages
                (id, conversation_id, role, seq, content, created_at)
             VALUES (?1, 'b1', 'user', 0, 'x', '2026-08-01T00:00:00Z')",
            params![id],
        )
    };
    insert(&conn, "m1").unwrap();
    assert!(
        insert(&conn, "m2").is_err(),
        "v21 still enforces unique (conversation, seq)"
    );
    run_migrations(&mut conn).expect("migrate to latest");
    insert(&conn, "m2").expect("v22 tolerates colliding seq");
}

#[test]
fn same_book_thread_from_two_devices_merges_despite_colliding_seq() {
    // beta 的同步卡死复现:书线程 conversation_id 就是裸 bookId,两台设备
    // 各自聊过同一本书,seq 都从 0 编——合并(以及重放兜底)曾撞
    // ix_ai_messages_conversation_seq 唯一索引,整个事务回滚、游标不前进。
    let appended = |device: &str, id: &str, wall: i64, msg: &str, seq: i64, content: &str| {
        ev_on(
            device,
            id,
            wall,
            "aiMessage.appended",
            serde_json::json!({
                "messageId": msg, "conversationId": "b1",
                "role": "user", "seq": seq, "content": content,
            }),
        )
    };
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            ev(
                "e1",
                1_000,
                "aiConversation.started",
                serde_json::json!({ "conversationId": "b1", "bookId": "b1" }),
            ),
            appended("device-a", "e2", 1_001, "m-a1", 0, "本机第一条"),
            appended("device-a", "e3", 1_003, "m-a2", 1, "本机第二条"),
        ],
    )
    .unwrap();

    // 对端的 seq 0/1 撞本机的 seq 0/1;其戳位于本机 frontier 之后 → 增量路径。
    let incremental = apply_remote_events_inner(
        &mut conn,
        &[
            appended("device-b", "r1", 1_004, "m-b1", 0, "对端第一条"),
            appended("device-b", "r2", 1_005, "m-b2", 1, "对端第二条"),
        ],
    )
    .unwrap();
    assert_eq!(incremental.appended, 2);
    assert!(!incremental.replayed);

    // 再来一条落在 frontier 之前的 → 重放兜底,同样要能吞下 seq 冲突。
    let replayed = apply_remote_events_inner(
        &mut conn,
        &[appended("device-b", "r3", 1_002, "m-b0", 0, "对端更早一条")],
    )
    .unwrap();
    assert!(replayed.replayed);

    let mut stmt = conn
        .prepare(
            "SELECT content FROM ai_messages WHERE conversation_id = 'b1'
             ORDER BY seq, created_at, id",
        )
        .unwrap();
    let contents: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    // seq 组内按 created_at(= HLC wall)交错,全部五条都在。
    assert_eq!(
        contents,
        vec![
            "本机第一条",
            "对端更早一条",
            "对端第一条",
            "本机第二条",
            "对端第二条"
        ]
    );
}

#[test]
fn staged_events_reach_projections_only_at_finalize() {
    let mut conn = migrated_conn();
    // Nothing staged → finalize is a no-op (the defensive call sites rely on it).
    assert!(finalize_staged_events_inner(&mut conn).unwrap().is_none());

    let n = stage_remote_events_inner(&mut conn, &[imported("r1", 1_000, "b1", "沙丘")]).unwrap();
    assert_eq!(n, 1);
    // 在日志里、不在投影里、不进推送 outbox(来自中继,回推会成环)。
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 0);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM event_sync_state"),
        0
    );

    // finalize 即崩溃恢复路径本身:重放落地、标记清零、再调是 no-op。
    let report = finalize_staged_events_inner(&mut conn)
        .unwrap()
        .expect("marker was set");
    assert_eq!(report.events_replayed, 1);
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "沙丘"
    );
    assert!(finalize_staged_events_inner(&mut conn).unwrap().is_none());
}

#[test]
fn an_event_behind_the_frontier_replays_instead_of_clobbering() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "狼厅"),
            ev(
                "e2",
                3_000,
                "book.metadataEdited",
                serde_json::json!({ "bookId": "b1", "title": "新标题" }),
            ),
        ],
    )
    .unwrap();

    // A peer edited the same book while apart — its stamp sorts BEFORE ours.
    // Applying it incrementally would overwrite the newer title with the older.
    let report = apply_remote_events_inner(
        &mut conn,
        &[ev_on(
            "device-b",
            "r1",
            2_000,
            "book.metadataEdited",
            serde_json::json!({ "bookId": "b1", "title": "旧标题" }),
        )],
    )
    .unwrap();
    assert_eq!(report.appended, 1);
    assert!(
        report.replayed,
        "an out-of-order merge must rebuild, not apply on top"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "新标题",
        "HLC order decides, not arrival order"
    );
    // Local writes committed before the merge still owe the relay their push.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM event_sync_state"),
        2
    );
}

#[test]
fn two_devices_converge_regardless_of_merge_path() {
    // The phase-1 acceptance property (docs/architecture/sync-engine.md): two devices
    // diverge from a shared history, cross-feed each other's logs, and every
    // projection table ends byte-identical — one side via the incremental
    // fast path, the other via the replay fallback.
    let mut a = migrated_conn();
    let mut b = migrated_conn();

    // Shared history: the same import synced earlier (same envelope on both).
    let genesis = imported("e1", 1_000, "b1", "克拉拉与太阳");
    commit_events_inner(&mut a, std::slice::from_ref(&genesis)).unwrap();
    apply_remote_events_inner(&mut b, std::slice::from_ref(&genesis)).unwrap();

    // Apart: A annotates and retitles early; B reorganizes and retitles later.
    commit_events_inner(
        &mut a,
        &[
            ev_on(
                "device-a",
                "a1",
                2_000,
                "book.metadataEdited",
                serde_json::json!({ "bookId": "b1", "title": "A 的标题" }),
            ),
            ev_on(
                "device-a",
                "a2",
                2_500,
                "highlight.created",
                serde_json::json!({ "highlightId": "h1", "bookId": "b1", "text": "太阳的养分" }),
            ),
        ],
    )
    .unwrap();
    commit_events_inner(
        &mut b,
        &[
            ev_on(
                "device-b",
                "b1e",
                3_000,
                "book.metadataEdited",
                serde_json::json!({ "bookId": "b1", "title": "B 的标题" }),
            ),
            ev_on(
                "device-b",
                "b2e",
                3_100,
                "collection.created",
                serde_json::json!({ "collectionId": "c1", "name": "科幻" }),
            ),
            ev_on(
                "device-b",
                "b3e",
                3_200,
                "book.addedToCollection",
                serde_json::json!({ "bookId": "b1", "collectionId": "c1" }),
            ),
        ],
    )
    .unwrap();

    // Cross-feed. Relay order is arrival order, not HLC order — hand each side
    // the other's events REVERSED to prove the merge sorts for itself.
    let from_b: Vec<EventRow> = all_events(&b).into_iter().rev().collect();
    let from_a: Vec<EventRow> = all_events(&a).into_iter().rev().collect();
    let a_report = apply_remote_events_inner(&mut a, &from_b).unwrap();
    let b_report = apply_remote_events_inner(&mut b, &from_a).unwrap();

    // A only received events past its frontier; B received events behind it.
    assert_eq!(a_report.appended, 3);
    assert!(!a_report.replayed, "all of B's news extends A's frontier");
    assert_eq!(b_report.appended, 2);
    assert!(b_report.replayed, "A's news lands behind B's frontier");

    // Same log...
    let log_a: Vec<String> = all_events(&a).iter().map(|e| e.id.clone()).collect();
    let log_b: Vec<String> = all_events(&b).iter().map(|e| e.id.clone()).collect();
    assert_eq!(log_a, log_b);
    // ...same projections, byte for byte, on every diffable table.
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
    // And the HLC-latest edit won on both sides.
    for conn in [&a, &b] {
        assert_eq!(
            scalar::<String>(conn, "SELECT title FROM books WHERE id='b1'"),
            "B 的标题"
        );
        assert_eq!(
            scalar::<String>(conn, "SELECT collection_id FROM books WHERE id='b1'"),
            "c1"
        );
    }

    // Outboxes still hold exactly what each device authored — nothing merged.
    let a_outbox: i64 = scalar(&a, "SELECT COUNT(*) FROM event_sync_state");
    let b_outbox: i64 = scalar(&b, "SELECT COUNT(*) FROM event_sync_state");
    assert_eq!(a_outbox, 3, "genesis + A's two edits");
    assert_eq!(b_outbox, 3, "B's three edits, not the merged genesis");
}

#[test]
fn replaying_an_import_materializes_the_blob_manifest() {
    // New-device bootstrap (docs/architecture/data-model.md): replaying the log must
    // leave `blob_objects` rows behind for every referenced blob, or the shelf
    // renders books whose bytes can never be fetched.
    let mut conn = migrated_conn();
    apply_remote_events_inner(&mut conn,
        &[
            ev_on(
                "device-b",
                "r1",
                1_000,
                "book.imported",
                serde_json::json!({
                    "bookId": "b1", "title": "沙丘", "author": "赫伯特",
                    "format": "epub", "fileName": "dune.epub", "fileSize": 42,
                    "mimeType": "application/epub+zip",
                    "sourceBlobKey": "bookfile:b1", "sourceSha256": "abc123",
                }),
            ),
            ev_on(
                "device-b",
                "r2",
                1_001,
                "book.coverExtracted",
                serde_json::json!({ "bookId": "b1", "status": "ready", "coverBlobKey": "cover:b1" }),
            ),
        ],
    )
    .unwrap();

    let (kind, uri, sync_required, size, sha): (String, Option<String>, i64, i64, String) = conn
        .query_row(
            "SELECT kind, storage_uri, sync_required, byte_size, sha256
               FROM blob_objects WHERE key = 'bookfile:b1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();
    assert_eq!(kind, "book_source");
    assert!(
        uri.is_none(),
        "NULL storage_uri = known remotely, not fetched"
    );
    assert_eq!(sync_required, 1);
    assert_eq!(size, 42);
    assert_eq!(sha, "abc123");
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT kind FROM blob_objects WHERE key = 'cover:b1'"
        ),
        "cover_image"
    );
    // A manifest row is not a local upload: the blob outbox stays empty.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM blob_sync_state"),
        0
    );
}

#[test]
fn the_shelf_row_says_whether_the_books_file_is_here_and_counts_its_annotations() {
    let mut conn = migrated_conn();
    apply_remote_events_inner(
        &mut conn,
        &[ev_on(
            "device-b",
            "r1",
            1_000,
            "book.imported",
            serde_json::json!({
                "bookId": "b1", "title": "沙丘", "author": "赫伯特",
                "format": "epub", "fileName": "dune.epub", "fileSize": 42,
                "mimeType": "application/epub+zip",
                "sourceBlobKey": "bookfile:b1", "sourceSha256": "abc123",
            }),
        )],
    )
    .unwrap();

    // Synced in from another device: on the shelf, but only as a manifest row.
    let book = get_book_inner(&conn, "b1").unwrap().unwrap();
    assert!(
        !book.file_local,
        "a manifest row is a shelf entry, not a file"
    );
    assert_eq!(book.annotation_count, 0);

    conn.execute(
        "UPDATE blob_objects SET storage_uri = 'blobs/bookfile%3Ab1' WHERE key = 'bookfile:b1'",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations (id, book_id, type, text, created_at, updated_at) VALUES
           ('a1', 'b1', 'highlight', 'x', 't', 't'),
           ('a2', 'b1', 'note', 'y', 't', 't'),
           ('a3', 'another-book', 'note', 'z', 't', 't')",
        [],
    )
    .unwrap();
    let book = list_books_inner(&conn)
        .unwrap()
        .into_iter()
        .find(|book| book.id == "b1")
        .unwrap();
    assert!(book.file_local, "the bytes arrived");
    assert_eq!(book.annotation_count, 2, "only this book's annotations");

    // A released file leaves its registry row behind, marked deleted.
    conn.execute(
        "UPDATE blob_objects SET deleted_at = 't' WHERE key = 'bookfile:b1'",
        [],
    )
    .unwrap();
    assert!(!get_book_inner(&conn, "b1").unwrap().unwrap().file_local);
}

#[test]
fn the_blob_manifest_never_clobbers_a_registry_row_that_has_the_bytes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = migrated_conn();
    put_blob_inner(
        &conn,
        dir.path(),
        "bookfile:b1",
        Some("application/epub+zip"),
        b"real bytes",
    )
    .expect("put");

    // The import event arrives after the bytes (the local import flow), or is
    // replayed over an existing registry during rebuild — either way the row
    // that knows where the bytes live must win.
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    let uri: Option<String> = conn
        .query_row(
            "SELECT storage_uri FROM blob_objects WHERE key = 'bookfile:b1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(uri.as_deref(), Some("blobs/bookfile%3Ab1"));
}

// ─── Sync seams: outbox lifecycle, profile, cursors, v13 fix ─────────────────

#[test]
fn a_book_waits_for_its_file_without_blocking_the_rest_of_the_mailbox() {
    let (mut conn, dir) = conn_with_dir();
    let mut virtual_book = imported("rss", 1_004, "feed", "Feed");
    virtual_book.payload["format"] = serde_json::json!("virtual");
    commit_events_inner(
        &mut conn,
        &[
            imported("import", 1_000, "b1", "Dune"),
            ev(
                "star",
                1_001,
                "book.starred",
                serde_json::json!({"bookId":"b1","starred":true}),
            ),
            imported("other", 1_002, "b2", "Foundation"),
            virtual_book,
        ],
    )
    .unwrap();
    put_blob_inner(&conn, &dir, "bookfile:b1", None, b"original").unwrap();
    sync_mark_blobs_inner(&mut conn, &["bookfile:b2".into()], "synced", None).unwrap();
    let ready = |conn: &Connection| {
        sync_outbox_events_inner(conn, 2, None)
            .unwrap()
            .into_iter()
            .map(|e| e.id)
            .collect::<Vec<_>>()
    };
    let file = ["bookfile:b1".to_string()];
    for state in ["pending", "failed", "unverified", "rejected"] {
        sync_mark_blobs_inner(&mut conn, &file, state, Some(CODE_SYNC_QUOTA)).unwrap();
        assert_eq!(ready(&conn), ["other", "rss"]);
    }
    sync_mark_events_pushed_inner(&mut conn, &[("other".into(), 1), ("rss".into(), 2)]).unwrap();
    assert!(ready(&conn).is_empty());
    assert_eq!(sync_outbox_counts_inner(&conn).unwrap().events, 2);
    sync_mark_blobs_inner(&mut conn, &file, "synced", None).unwrap();
    assert_eq!(ready(&conn), ["import", "star"]);
    sync_mark_events_pushed_inner(&mut conn, &[("import".into(), 3)]).unwrap();
    sync_mark_blobs_inner(&mut conn, &file, "failed", None).unwrap();
    assert_eq!(ready(&conn), ["star"]);
}

#[test]
fn an_alias_cannot_publish_a_fileless_duplicate_while_the_keeper_waits() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("first", 1_000, "keep", "Dune"),
            imported("second", 1_001, "dup", "Dune"),
            ev(
                "quote",
                1_002,
                "highlight.created",
                serde_json::json!({ "highlightId": "h", "bookId": "dup", "text": "Arrakis" }),
            ),
            ev(
                "merge",
                1_003,
                "book.merged",
                serde_json::json!({ "keepId": "keep", "mergedId": "dup" }),
            ),
        ],
    )
    .unwrap();
    assert!(sync_outbox_events_inner(&conn, 10, None)
        .unwrap()
        .is_empty());
    sync_mark_blobs_inner(&mut conn, &["bookfile:keep".into()], "synced", None).unwrap();
    assert_eq!(sync_outbox_events_inner(&conn, 10, None).unwrap().len(), 4);
}

#[test]
fn removing_a_never_uploaded_book_releases_its_history() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("import", 1_000, "b1", "Dune")]).unwrap();
    assert!(sync_outbox_events_inner(&conn, 10, None)
        .unwrap()
        .is_empty());
    commit_events_inner(
        &mut conn,
        &[ev(
            "remove",
            1_001,
            "book.removed",
            serde_json::json!({"bookId":"b1"}),
        )],
    )
    .unwrap();
    assert_eq!(sync_outbox_events_inner(&conn, 10, None).unwrap().len(), 2);
}

#[test]
fn the_event_outbox_pages_by_stamp_past_events_that_stay_queued() {
    let mut conn = migrated_conn();
    let note = |id: &str, wall: i64| {
        ev(
            id,
            wall,
            "highlight.created",
            serde_json::json!({ "highlightId": id, "bookId": "b1", "text": "t" }),
        )
    };
    commit_events_inner(
        &mut conn,
        &[
            note("stuck1", 1_000),
            note("stuck2", 1_001),
            note("next1", 1_002),
            note("next2", 1_003),
        ],
    )
    .unwrap();
    // The relay refused the first two: still owed, still first in line.
    sync_mark_events_failed_inner(&mut conn, &["stuck1".into(), "stuck2".into()], "refused")
        .unwrap();
    let ids = |rows: Vec<EventRow>| rows.into_iter().map(|e| e.id).collect::<Vec<_>>();
    let first = sync_outbox_events_inner(&conn, 2, None).unwrap();
    assert_eq!(ids(first.clone()), ["stuck1", "stuck2"]);
    let cursor = first.last().unwrap().hlc.clone();
    assert_eq!(
        ids(sync_outbox_events_inner(&conn, 2, Some(&cursor)).unwrap()),
        ["next1", "next2"],
        "the page after the refused events reaches the ones behind them"
    );
    // The cursor compares the whole stamp, not just the wall clock.
    let same_wall = Hlc {
        wall_ms: 1_002,
        counter: 0,
        device_id: "device-0".into(),
    };
    assert_eq!(
        ids(sync_outbox_events_inner(&conn, 10, Some(&same_wall)).unwrap()),
        ["next1", "next2"]
    );
}

#[test]
fn the_event_outbox_drains_through_push_acknowledgement() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            imported("e2", 1_001, "b2", "基地"),
        ],
    )
    .unwrap();

    sync_mark_blobs_inner(
        &mut conn,
        &["bookfile:b1".into(), "bookfile:b2".into()],
        "synced",
        None,
    )
    .unwrap();
    let pending = sync_outbox_events_inner(&conn, 100, None).unwrap();
    assert_eq!(
        pending.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
        vec!["e1", "e2"],
        "HLC order"
    );

    // The relay confirmed e1 with seq 41; e2's push failed.
    sync_mark_events_pushed_inner(&mut conn, &[("e1".to_string(), 41)]).unwrap();
    sync_mark_events_failed_inner(&mut conn, &["e2".to_string()], "relay 503").unwrap();

    let remaining = sync_outbox_events_inner(&conn, 100, None).unwrap();
    assert_eq!(
        remaining.len(),
        1,
        "failed rows stay in the outbox for retry"
    );
    assert_eq!(remaining[0].id, "e2");
    let (state, remote_id): (String, Option<String>) = conn
        .query_row(
            "SELECT push_state, remote_id FROM event_sync_state WHERE event_id = 'e1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "synced");
    assert_eq!(remote_id.as_deref(), Some("41"));

    // Recovery clears the failure.
    sync_mark_events_pushed_inner(&mut conn, &[("e2".to_string(), 42)]).unwrap();
    assert!(sync_outbox_events_inner(&conn, 100, None)
        .unwrap()
        .is_empty());
    let error: Option<String> = conn
        .query_row(
            "SELECT last_error FROM event_sync_state WHERE event_id = 'e2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(error.is_none(), "success wipes the stale error");
}

#[test]
fn sync_profile_and_cursor_round_trip() {
    let conn = migrated_conn();
    // Unset state reads as the disabled default, not an error.
    let fresh = sync_profile_get_inner(&conn).unwrap();
    assert!(!fresh.sync_enabled);
    assert!(fresh.remote_account_id.is_none());

    sync_profile_set_inner(
        &conn,
        &SyncProfile {
            sync_enabled: true,
            remote_account_id: Some("acc-1".into()),
            encryption_key_ref: Some("sync-master-key".into()),
            last_push_at: None,
            last_pull_at: None,
        },
    )
    .unwrap();
    let stored = sync_profile_get_inner(&conn).unwrap();
    assert!(stored.sync_enabled);
    assert_eq!(stored.remote_account_id.as_deref(), Some("acc-1"));

    assert!(sync_cursor_get_inner(&conn, "events").unwrap().is_none());
    sync_cursor_set_inner(
        &conn,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("4832".into()),
            hlc: Some(Hlc {
                wall_ms: 5_000,
                counter: 2,
                device_id: "device-b".into(),
            }),
        },
    )
    .unwrap();
    let cursor = sync_cursor_get_inner(&conn, "events").unwrap().unwrap();
    assert_eq!(cursor.remote_cursor.as_deref(), Some("4832"));
    assert_eq!(cursor.hlc.as_ref().map(|h| h.wall_ms), Some(5_000));
}

#[test]
fn merging_books_folds_history_and_reroutes_late_events() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("i1", 1_000, "keep", "卡拉马佐夫兄弟"),
            imported("i2", 1_001, "dup", "卡拉马佐夫兄弟【上海译文】"),
            ev_on(
                "device-b",
                "h1",
                1_002,
                "highlight.created",
                serde_json::json!({ "highlightId": "h1", "bookId": "dup", "text": "宗教大法官" }),
            ),
            ev(
                "t1",
                1_003,
                "book.timeRecorded",
                serde_json::json!({ "bookId": "dup", "atEpochMs": 1_003,
                                    "localDay": "2026-08-16", "localHour": 20, "ms": 60000 }),
            ),
            ev(
                "t2",
                1_004,
                "book.timeRecorded",
                serde_json::json!({ "bookId": "keep", "atEpochMs": 1_004,
                                    "localDay": "2026-08-16", "localHour": 20, "ms": 30000 }),
            ),
            ev(
                "s1",
                1_005,
                "book.starred",
                serde_json::json!({ "bookId": "dup", "starred": true }),
            ),
        ],
    )
    .unwrap();

    commit_events_inner(
        &mut conn,
        &[ev(
            "m1",
            2_000,
            "book.merged",
            serde_json::json!({ "keepId": "keep", "mergedId": "dup" }),
        )],
    )
    .unwrap();

    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"),
        1,
        "one record survives"
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT book_id FROM annotations WHERE id = 'h1'"),
        "keep",
        "annotations follow the keeper"
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id = 'keep'"
        ),
        90_000,
        "reading time sums across the pair"
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT ms FROM reading_time_daily WHERE book_id='keep' AND local_day='2026-08-16'"
        ),
        90_000
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT starred FROM books WHERE id = 'keep'"),
        1,
        "stars are sticky through a merge"
    );

    // A late event still addressed to the dead id reroutes to the keeper.
    apply_remote_events_inner(
        &mut conn,
        &[ev(
            "late",
            3_000,
            "book.timeRecorded",
            serde_json::json!({ "bookId": "dup", "atEpochMs": 3_000,
                                "localDay": "2026-08-17", "localHour": 9, "ms": 5000 }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id = 'keep'"
        ),
        95_000,
        "post-merge events addressed to the merged id land on the keeper"
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM reading_time_totals WHERE book_id = 'dup'"
        ),
        0
    );

    // Redelivered merge (the other device detected the same pair): a no-op.
    apply_remote_events_inner(
        &mut conn,
        &[ev(
            "m2",
            3_500,
            "book.merged",
            serde_json::json!({ "keepId": "keep", "mergedId": "dup" }),
        )],
    )
    .unwrap();
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 1);
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id = 'keep'"
        ),
        95_000,
        "an idempotent redelivery must not double-count anything"
    );
}

#[test]
fn wipe_all_data_leaves_a_fresh_usable_store() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = migrated_conn();

    // A store with life in it: events + projections, a blob on disk, sync
    // bookkeeping, KV settings, and FTS rows (via the annotation trigger).
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev_on(
                "device-a",
                "h1",
                1_001,
                "highlight.created",
                serde_json::json!({ "highlightId": "h1", "bookId": "b1", "text": "香料" }),
            ),
        ],
    )
    .unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, b"bytes").unwrap();
    sync_cursor_set_inner(
        &conn,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("7".into()),
            hlc: None,
        },
    )
    .unwrap();
    conn.execute(
        "INSERT INTO app_kv (key, value_json, updated_at) VALUES ('read-aware-app-settings', '{}',
         strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        [],
    )
    .unwrap();
    let old_device = ensure_local_device(&conn).unwrap();

    wipe_all_data_inner(&mut conn, dir.path()).unwrap();

    for table in [
        "domain_events",
        "books",
        "annotations",
        "annotations_fts",
        "event_sync_state",
        "blob_objects",
        "blob_sync_state",
        "sync_cursors",
    ] {
        assert_eq!(
            scalar::<i64>(&conn, &format!("SELECT COUNT(*) FROM {table}")),
            0,
            "{table} must be empty after the wipe"
        );
    }
    assert!(
        !dir.path().join("blobs").exists(),
        "blob files must be gone"
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM app_kv"), 3);
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM app_kv WHERE key IN ('read-aware-migrated-v1','read-aware-migrated-memories-v1') AND value_json='1'"), 2);
    // The schema itself survives — this is a wipe, not an uninstall.
    assert!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM schema_migrations") > 0);
    // And the store is immediately usable: a fresh device identity exists and
    // a new commit lands without any re-initialization.
    let new_device = ensure_local_device(&conn).unwrap();
    assert_ne!(new_device, old_device, "the wiped install is a NEW device");
    commit_events_inner(&mut conn, &[imported("e2", 2_000, "b2", "基地")]).unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b2'"),
        "基地"
    );
}

#[test]
fn wipe_all_data_file_failure_keeps_durable_recovery_and_anti_import_flags() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[imported("wipe-file", 1_000, "wipe-book", "Synthetic")],
    )
    .unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:wipe-book", None, b"original").unwrap();
    // A directory at the key-file path deterministically prevents remove_file,
    // including when the test runner has permission to bypass chmod restrictions.
    std::fs::create_dir(dir.path().join("secret.key")).unwrap();
    let error = wipe_all_data_inner(&mut conn, dir.path()).unwrap_err();
    assert_eq!(error.code, "data/wipe-incomplete");
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 0);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        0
    );
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM app_kv WHERE key IN ('read-aware-migrated-v1','read-aware-migrated-memories-v1','read-aware-wipe-pending','read-aware-wipe-webview-pending') AND value_json='1'"), 4);
    std::fs::remove_dir(dir.path().join("secret.key")).unwrap();
    wipe_all_data_inner(&mut conn, dir.path()).unwrap();
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM app_kv"), 3);
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM app_kv WHERE key='read-aware-wipe-pending'"
        ),
        0
    );
}

#[test]
fn wipe_all_data_clock_retirement_failure_keeps_pending_marker_for_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[imported("wipe-clock", 1_000, "wipe-book", "Synthetic")],
    )
    .unwrap();
    // The first wipe transaction deletes the old clock before writing the
    // anti-import flags. The trigger therefore fires only for the final
    // post-commit retirement, after `read-aware-wipe-pending` is deleted.
    conn.execute_batch(
        "CREATE TRIGGER reject_clock_retirement
         BEFORE DELETE ON context_bundle_source_clock
         WHEN NOT EXISTS (SELECT 1 FROM app_kv WHERE key='read-aware-wipe-pending')
          AND EXISTS (SELECT 1 FROM app_kv WHERE key='read-aware-wipe-webview-pending')
         BEGIN SELECT RAISE(ABORT,'synthetic clock retirement failure'); END",
    )
    .unwrap();

    let error = wipe_all_data_inner(&mut conn, dir.path()).unwrap_err();
    assert_eq!(error.code, "data/wipe-incomplete");
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 0);
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM app_kv WHERE key='read-aware-wipe-pending'"
        ),
        1,
        "the cleanup transaction rollback must retain restart recovery"
    );

    conn.execute_batch("DROP TRIGGER reject_clock_retirement")
        .unwrap();
    wipe_all_data_inner(&mut conn, dir.path()).unwrap();
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM app_kv WHERE key='read-aware-wipe-pending'"
        ),
        0
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM context_bundle_source_clock"),
        0
    );
}

#[test]
fn wipe_all_data_transaction_failure_preserves_records_files_and_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[imported("wipe-rollback", 1_000, "wipe-book", "Keep")],
    )
    .unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:wipe-book", None, b"keep").unwrap();
    let identity = ensure_local_device(&conn).unwrap();
    conn.execute_batch("CREATE TRIGGER reject_wipe BEFORE DELETE ON books BEGIN SELECT RAISE(ABORT,'synthetic wipe rollback'); END").unwrap();
    let error = wipe_all_data_inner(&mut conn, dir.path()).unwrap_err();
    assert_ne!(error.code, "data/wipe-incomplete");
    assert_eq!(scalar::<i64>(&conn, "SELECT COUNT(*) FROM books"), 1);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM app_kv WHERE key='read-aware-wipe-pending'"
        ),
        0
    );
    assert_eq!(ensure_local_device(&conn).unwrap(), identity);
    assert!(dir.path().join("blobs").exists());
}

#[test]
fn preference_changes_apply_last_writer_wins() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[ev(
            "p2",
            2_000,
            "preference.changed",
            serde_json::json!({ "key": "read-aware-app-settings",
                                "value": { "theme": "light", "motion": "system" } }),
        )],
    )
    .unwrap();

    // An OLDER change arriving later (remote merge behind the frontier) must
    // not win: the replay re-applies in HLC order, so the upsert lands the
    // newer value last again.
    apply_remote_events_inner(
        &mut conn,
        &[ev(
            "p1",
            1_000,
            "preference.changed",
            serde_json::json!({ "key": "read-aware-app-settings",
                                "value": { "theme": "dark", "motion": "system" } }),
        )],
    )
    .unwrap();

    let rows = preferences_load_all_inner(&conn).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].key, "read-aware-app-settings");
    let value: serde_json::Value = serde_json::from_str(&rows[0].value_json).unwrap();
    assert_eq!(
        value["value"]["theme"],
        serde_json::Value::Null,
        "payload.value only"
    );
    assert_eq!(
        value["theme"], "light",
        "the HLC-newest write wins regardless of arrival order"
    );
}

#[test]
fn adopting_a_different_account_resets_the_bookkeeping() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = migrated_conn();

    // Life under account A: one local event pushed, one event merged from
    // another device (Remote source — no outbox row), one blob uploaded,
    // and a pull cursor deep into A's mailbox.
    assert!(sync_adopt_account_inner(&mut conn, "acc-a").unwrap());
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    apply_remote_events_inner(&mut conn, &[imported("r1", 1_001, "b2", "基地")]).unwrap();
    sync_mark_events_pushed_inner(&mut conn, &[("e1".to_string(), 7)]).unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, b"bytes").unwrap();
    sync_mark_blobs_inner(&mut conn, &["bookfile:b1".to_string()], "synced", None).unwrap();
    sync_cursor_set_inner(
        &conn,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("19549".into()),
            hlc: None,
        },
    )
    .unwrap();
    conn.execute(
        "UPDATE sync_profile
            SET last_push_at = '2026-08-21T10:00:00.000Z',
                last_pull_at = '2026-08-21T10:05:00.000Z'",
        [],
    )
    .unwrap();

    // Reconnecting the SAME account keeps every mark: nothing to re-push.
    assert!(!sync_adopt_account_inner(&mut conn, "acc-a").unwrap());
    assert!(sync_outbox_events_inner(&conn, 100, None)
        .unwrap()
        .is_empty());
    assert!(sync_cursor_get_inner(&conn, "events").unwrap().is_some());
    let same_account_profile = sync_profile_get_inner(&conn).unwrap();
    assert!(same_account_profile.last_push_at.is_some());
    assert!(same_account_profile.last_pull_at.is_some());

    // A DIFFERENT account has confirmed nothing we know of. The whole log —
    // including r1, which never had an outbox row — and the blob become
    // `unverified`: not yet in the outbox, awaiting the relay's answer. The
    // cursor rewinds.
    assert!(sync_adopt_account_inner(&mut conn, "acc-b").unwrap());
    assert!(sync_outbox_events_inner(&conn, 100, None)
        .unwrap()
        .is_empty());
    assert!(sync_outbox_blobs_inner(&conn, 100).unwrap().is_empty());
    let mut unverified = sync_unverified_events_inner(&conn, 100).unwrap();
    unverified.sort();
    assert_eq!(unverified, vec!["e1".to_string(), "r1".to_string()]);
    let counts = sync_outbox_counts_inner(&conn).unwrap();
    assert_eq!(
        (
            counts.events,
            counts.unverified_events,
            counts.blobs,
            counts.unverified_blobs
        ),
        (0, 2, 0, 1)
    );
    let stale_seq: Option<String> = conn
        .query_row(
            "SELECT remote_id FROM event_sync_state WHERE event_id = 'e1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        stale_seq.is_none(),
        "the old account's server_seq must not survive"
    );
    let blobs = sync_unverified_blobs_inner(&conn, 100).unwrap();
    assert_eq!(blobs.len(), 1);
    assert_eq!(blobs[0].key, "bookfile:b1");
    assert!(sync_cursor_get_inner(&conn, "events").unwrap().is_none());

    // The relay answers: it already holds r1 (at seq 3) but not e1; the blob
    // is absent. Only what is genuinely missing enters the outbox.
    sync_resolve_events_inner(&mut conn, &[("r1".to_string(), 3)], &["e1".to_string()]).unwrap();
    sync_resolve_blobs_inner(&mut conn, &[], &["bookfile:b1".to_string()]).unwrap();
    // Event verification alone cannot publish an import on the new account.
    assert!(sync_outbox_events_inner(&conn, 100, None)
        .unwrap()
        .is_empty());
    assert_eq!(sync_outbox_blobs_inner(&conn, 100).unwrap().len(), 1);
    sync_mark_blobs_inner(&mut conn, &["bookfile:b1".into()], "synced", None).unwrap();
    let outbox = sync_outbox_events_inner(&conn, 100, None).unwrap();
    assert_eq!(
        outbox.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
        vec!["e1"]
    );
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT remote_id FROM event_sync_state WHERE event_id = 'r1'"
        ),
        "3"
    );
    assert!(sync_outbox_blobs_inner(&conn, 100).unwrap().is_empty());
    assert!(sync_unverified_events_inner(&conn, 100).unwrap().is_empty());
    assert_eq!(
        scalar::<String>(&conn, "SELECT bookkeeping_account_id FROM sync_profile"),
        "acc-b"
    );
    let new_account_profile = sync_profile_get_inner(&conn).unwrap();
    assert!(new_account_profile.last_push_at.is_none());
    assert!(new_account_profile.last_pull_at.is_none());
}

#[test]
fn the_blob_outbox_skips_manifests_and_derivable_caches() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = migrated_conn();
    // A real upload candidate: bytes present, user data.
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, b"bytes").unwrap();
    // A derivable cache: enqueued by put, but sync_required = 0 filters it.
    put_blob_inner(&conn, dir.path(), "booktext:b1", None, b"text").unwrap();
    // A replayed manifest: known remotely, no local bytes — nothing to push.
    commit_events_inner(
        &mut conn,
        &[ev_on(
            "device-b",
            "r1",
            1_000,
            "book.imported",
            serde_json::json!({
                "bookId": "b2", "title": "第二本", "format": "epub",
                "fileName": "x.epub", "fileSize": 9, "sourceBlobKey": "bookfile:b2",
            }),
        )],
    )
    .unwrap();

    let tasks = sync_outbox_blobs_inner(&conn, 100).unwrap();
    assert_eq!(
        tasks.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(),
        vec!["bookfile:b1"]
    );

    sync_mark_blobs_inner(&mut conn, &["bookfile:b1".to_string()], "synced", None).unwrap();
    assert!(sync_outbox_blobs_inner(&conn, 100).unwrap().is_empty());
}

#[test]
fn legacy_book_text_blobs_are_purged_with_their_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let conn = migrated_conn();
    put_blob_inner(&conn, dir.path(), "booktext:b1", None, b"text").unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, b"book").unwrap();
    let file = dir.path().join("blobs").join(blob_file_name("booktext:b1"));
    assert!(file.exists());
    purge_legacy_book_text(&conn, dir.path()).unwrap();
    assert!(!file.exists());
    let left: Vec<String> = conn
        .prepare("SELECT key FROM blob_objects")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(left, vec!["bookfile:b1".to_string()]);
    // Idempotent: a second pass finds nothing.
    purge_legacy_book_text(&conn, dir.path()).unwrap();
}

#[test]
fn opening_a_current_library_drops_book_text_blobs_a_restore_brought_back() {
    let dir = tempfile::tempdir().expect("tempdir");
    let lock = crate::storage::StoreLock::acquire(dir.path(), crate::storage::Wait::Fail).unwrap();
    let file = {
        let conn = crate::storage::init_db(dir.path(), &lock, crate::storage::Wait::Fail).unwrap();
        // An archive written before v69 restores its derived-text blobs as rows and files.
        put_blob_inner(&conn, dir.path(), "booktext:b1", None, b"text").unwrap();
        dir.path().join("blobs").join(blob_file_name("booktext:b1"))
    };
    assert!(file.exists());
    let conn = crate::storage::init_db(dir.path(), &lock, crate::storage::Wait::Fail).unwrap();
    assert!(!file.exists());
    let left: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM blob_objects WHERE key LIKE 'booktext:%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn v13_reclassifies_booktext_rows_and_clears_their_outbox_entries() {
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 12).expect("stage v12");
    conn.execute(
        "INSERT INTO blob_objects (key, kind, sync_required, created_at)
         VALUES ('booktext:b1', 'unknown', 1, '2026-08-01T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO blob_sync_state (blob_key, updated_at)
         VALUES ('booktext:b1', '2026-08-01T00:00:00Z')",
        [],
    )
    .unwrap();

    run_migrations(&mut conn).expect("migrate to v13");
    let (kind, sync_required): (String, i64) = conn
        .query_row(
            "SELECT kind, sync_required FROM blob_objects WHERE key = 'booktext:b1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(kind, "book_text");
    assert_eq!(sync_required, 0);
    let outbox: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM blob_sync_state WHERE blob_key = 'booktext:b1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(outbox, 0);
}

#[test]
fn a_declared_finish_survives_further_reading() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev(
                "e2",
                1_001,
                "book.progressed",
                serde_json::json!({ "bookId": "b1", "locator": "epubcfi(/6/2)",
                                    "progressPercent": 40, "status": "reading" }),
            ),
            ev(
                "e3",
                1_002,
                "book.finished",
                serde_json::json!({ "bookId": "b1", "finished": true }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT reading_status FROM books WHERE id='b1'"),
        "finished"
    );

    // Turning one more page is not un-finishing the book.
    commit_events_inner(
        &mut conn,
        &[ev(
            "e4",
            1_003,
            "book.progressed",
            serde_json::json!({ "bookId": "b1", "locator": "epubcfi(/6/4)",
                                "progressPercent": 45, "status": "reading" }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT reading_status FROM books WHERE id='b1'"),
        "finished",
        "a derived status must not overwrite the reader's verdict"
    );

    // Only an explicit un-finish clears it, falling back to resumable progress.
    commit_events_inner(
        &mut conn,
        &[ev(
            "e5",
            1_004,
            "book.finished",
            serde_json::json!({ "bookId": "b1", "finished": false }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<String>(&conn, "SELECT reading_status FROM books WHERE id='b1'"),
        "reading"
    );
}

/// This build's rules write a log into a library staged at an earlier version,
/// and their rows have a column v86 adds.
fn lend_later_columns(conn: &mut Connection) {
    // Today's merge rule also moves synced plugin documents (v87).
    conn.execute_batch(include_str!("plugin_docs_v87.sql"))
        .unwrap();
    let tx = conn.transaction().unwrap();
    reading_progress::add_finished_at(&tx).unwrap();
    tx.commit().unwrap();
}

#[test]
fn a_book_keeps_the_day_it_was_finished() {
    let finished_at = |conn: &Connection| {
        scalar::<Option<String>>(conn, "SELECT finished_at FROM books WHERE id='b1'")
    };
    let status = |conn: &Connection| {
        scalar::<String>(conn, "SELECT reading_status FROM books WHERE id='b1'")
    };
    let mut n = 0;
    let mut event = |wall: i64, kind: &str, mut payload: Value| {
        n += 1;
        payload["bookId"] = "b1".into();
        ev(&format!("f{n}"), wall, kind, payload)
    };
    let day = 86_400_000;
    let at = |wall: i64| Some(apply::iso_from_millis(wall));
    let progressed = |percent: i64| {
        serde_json::json!({ "locator": format!("epubcfi(/6/{})", percent * 2 + 2),
            "progressPercent": percent, "status": if percent >= 100 { "finished" } else { "reading" } })
    };

    // The log a library before v86 has, and the same log on this build.
    let log = vec![
        imported("f0", 1_000, "b1", "沙丘"),
        event(2_000, "book.progressed", progressed(60)),
        // Arriving at the end finishes a book, and turning on past it says so again.
        event(day, "book.progressed", progressed(100)),
        event(
            2 * day,
            "book.finished",
            serde_json::json!({ "finished": true }),
        ),
    ];
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &log).unwrap();
    assert_eq!(
        (status(&conn).as_str(), finished_at(&conn)),
        ("finished", at(day))
    );

    // Reading it again some other year does not move the day.
    commit_events_inner(
        &mut conn,
        &[event(400 * day, "book.progressed", progressed(30))],
    )
    .unwrap();
    assert_eq!(
        (status(&conn).as_str(), finished_at(&conn)),
        ("finished", at(day))
    );

    // "Not finished yet", said on the last page, holds while the reader is still there.
    let undone = [
        event(401 * day, "book.progressed", progressed(100)),
        event(
            402 * day,
            "book.finished",
            serde_json::json!({ "finished": false }),
        ),
        event(403 * day, "book.progressed", progressed(100)),
    ];
    commit_events_inner(&mut conn, &undone).unwrap();
    assert_eq!(
        (status(&conn).as_str(), finished_at(&conn)),
        ("reading", None)
    );

    // Gone back into and read to the end once more, it is finished that day.
    let again = [
        event(404 * day, "book.progressed", progressed(80)),
        event(405 * day, "book.progressed", progressed(100)),
    ];
    commit_events_inner(&mut conn, &again).unwrap();
    assert_eq!(
        (status(&conn).as_str(), finished_at(&conn)),
        ("finished", at(405 * day))
    );

    // An upgrade finds the days in the log.
    let stages: [(&[&[EventRow]], Option<String>); 3] = [
        (&[&log], at(day)),
        (&[&log, &undone], None),
        (&[&log, &undone, &again], at(405 * day)),
    ];
    for (events, expected) in stages {
        let mut conn = migrated_conn();
        for part in events {
            commit_events_inner(&mut conn, part).unwrap();
        }
        conn.execute_batch(
            "ALTER TABLE books DROP COLUMN finished_at; DELETE FROM schema_migrations WHERE version >= 86;",
        )
        .unwrap();
        run_migrations(&mut conn).unwrap();
        assert_eq!(finished_at(&conn), expected);
    }
}

#[test]
fn plugin_document_snapshot_restores_the_pre_update_state_atomically() {
    let mut conn = migrated_conn();
    conn.execute(
        "INSERT INTO plugin_documents
            (plugin_id, collection, id, json, book_id, anchor, updated_at)
         VALUES ('sample', 'items', 'old', '{\"value\":1}', 'b1', 'cfi', '2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    let snapshot = plugin_docs_snapshot_inner(&conn, "sample").unwrap();

    conn.execute(
        "DELETE FROM plugin_documents WHERE plugin_id = 'sample'",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO plugin_documents
            (plugin_id, collection, id, json, updated_at)
         VALUES ('sample', 'items', 'new', '{\"value\":2}', '2026-02-01T00:00:00Z')",
        [],
    )
    .unwrap();

    plugin_docs_restore_inner(&mut conn, "sample", snapshot).unwrap();

    let rows = plugin_docs_snapshot_inner(&conn, "sample").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "old");
    assert_eq!(rows[0].book_id.as_deref(), Some("b1"));
    assert_eq!(rows[0].updated_at, "2026-01-01T00:00:00Z");
}

#[test]
fn plugin_data_owners_are_the_plugins_whose_uninstall_has_data_to_clear() {
    let mut conn = migrated_conn();
    conn.execute_batch(
        "INSERT INTO plugin_documents (plugin_id, collection, id, json, updated_at)
           VALUES ('word-count', 'counts', 'b1', '{}', '2026-01-01T00:00:00Z'),
                  ('word-count', 'counts', 'b2', '{}', '2026-01-01T00:00:00Z');
         INSERT INTO durable_jobs (owner, id, plan_json, state_json, revision, created_at, updated_at)
           VALUES ('plugin:rss-reader', 'fetch', '{}', '{}', 'r', 'now', 'now'),
                  ('host:library', 'scan', '{}', '{}', 'r', 'now', 'now');
         INSERT INTO atomic_receipts (owner, id, request_hash, metadata_json, receipt_json, revisions_json)
           VALUES ('plugin:only-receipts', 'one', 'h', '{}', '{}', '{}');",
    )
    .unwrap();
    // A row under an id no plugin could have is not a plugin's.
    conn.execute(
        "INSERT INTO plugin_documents (plugin_id, collection, id, json, updated_at)
           VALUES ('../x', 'items', 'a', '{}', 'now')",
        [],
    )
    .unwrap();

    assert_eq!(
        plugin_data_owners(&conn).unwrap(),
        ["rss-reader", "word-count"]
    );

    let tx = conn.transaction().unwrap();
    clear_plugin_data(&tx, "word-count").unwrap();
    clear_plugin_data(&tx, "rss-reader").unwrap();
    tx.commit().unwrap();
    assert!(plugin_data_owners(&conn).unwrap().is_empty());
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT count(*) FROM durable_jobs WHERE owner='host:library'"
        ),
        1
    );
}

#[test]
fn kv_batch_commits_all_records_or_rolls_back() {
    let mut conn = migrated_conn();
    set_kv_batch_inner(&mut conn, vec![("first".into(), Some("original".into()))]).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_settings_batch BEFORE INSERT ON app_kv
         WHEN NEW.key = 'rejected'
         BEGIN SELECT RAISE(ABORT, 'forced settings failure'); END;",
    )
    .unwrap();
    assert!(set_kv_batch_inner(
        &mut conn,
        vec![
            ("first".into(), Some("changed".into())),
            ("second".into(), Some("new".into())),
            ("rejected".into(), Some("fail".into())),
        ]
    )
    .is_err());
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT key, value_json FROM app_kv")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows, vec![("first".into(), "original".into())]);
    set_kv_batch_inner(
        &mut conn,
        vec![
            ("first".into(), Some("committed".into())),
            ("second".into(), Some("new".into())),
        ],
    )
    .unwrap();
    let count: i64 = conn
        .query_row("SELECT count(*) FROM app_kv", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 2);
}

#[test]
fn roaming_kv_write_and_its_preference_event_commit_together_or_not_at_all() {
    let mut conn = migrated_conn();
    let preference = |id: &str, wall: i64, key: &str, value: serde_json::Value| {
        let mut event = ev(
            id,
            wall,
            "preference.changed",
            serde_json::json!({ "key": key, "value": value }),
        );
        event.aggregate_type = Some("preference".into());
        event.aggregate_id = Some(key.into());
        event
    };
    let key = "read-aware-app-settings";
    set_kv_batch_with_preferences_inner(
        &mut conn,
        vec![(key.into(), Some(r#"{"theme":"dark"}"#.into()))],
        &[preference(
            "p1",
            1_000,
            key,
            serde_json::json!({ "theme": "dark" }),
        )],
    )
    .unwrap();
    let kv = |conn: &Connection| {
        conn.query_row("SELECT value_json FROM app_kv WHERE key=?1", [key], |row| {
            row.get::<_, String>(0)
        })
        .unwrap()
    };
    let logged = |conn: &Connection| {
        conn.query_row(
            "SELECT count(*) FROM domain_events WHERE type='preference.changed'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
    };
    let projected = |conn: &Connection| {
        conn.query_row(
            "SELECT value_json FROM synced_preferences WHERE key=?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(kv(&conn), r#"{"theme":"dark"}"#);
    assert_eq!(logged(&conn), 1);
    assert!(projected(&conn).contains("dark"));

    // A failed KV write rolls its event back, and a failed event append rolls
    // the KV write back: neither side can land alone.
    conn.execute_batch("CREATE TRIGGER fail_kv BEFORE UPDATE ON app_kv BEGIN SELECT RAISE(ABORT, 'kv failed'); END;").unwrap();
    assert!(set_kv_batch_with_preferences_inner(
        &mut conn,
        vec![(key.into(), Some(r#"{"theme":"light"}"#.into()))],
        &[preference(
            "p2",
            2_000,
            key,
            serde_json::json!({ "theme": "light" })
        )],
    )
    .is_err());
    assert_eq!(
        (kv(&conn), logged(&conn)),
        (r#"{"theme":"dark"}"#.into(), 1)
    );
    assert!(projected(&conn).contains("dark"));
    conn.execute_batch("DROP TRIGGER fail_kv; CREATE TRIGGER fail_event BEFORE INSERT ON domain_events BEGIN SELECT RAISE(ABORT, 'log failed'); END;").unwrap();
    assert!(set_kv_batch_with_preferences_inner(
        &mut conn,
        vec![(key.into(), Some(r#"{"theme":"light"}"#.into()))],
        &[preference(
            "p3",
            3_000,
            key,
            serde_json::json!({ "theme": "light" })
        )],
    )
    .is_err());
    assert_eq!(
        (kv(&conn), logged(&conn)),
        (r#"{"theme":"dark"}"#.into(), 1)
    );
    conn.execute_batch("DROP TRIGGER fail_event;").unwrap();

    // Only preference events for keys written in the same batch may join it.
    for event in [
        preference("p4", 4_000, "read-aware-other", serde_json::json!(true)),
        ev(
            "p5",
            5_000,
            "book.starred",
            serde_json::json!({ "bookId": "b", "starred": true }),
        ),
    ] {
        assert_eq!(
            set_kv_batch_with_preferences_inner(
                &mut conn,
                vec![(key.into(), Some("{}".into()))],
                &[event]
            )
            .unwrap_err()
            .code,
            crate::error::CODE_INTERNAL
        );
    }
    assert_eq!(
        (kv(&conn), logged(&conn)),
        (r#"{"theme":"dark"}"#.into(), 1)
    );
}

#[test]
fn kv_batch_migration_delete_failure_preserves_source_and_destination() {
    let mut conn = migrated_conn();
    set_kv_batch_inner(
        &mut conn,
        vec![
            ("legacy".into(), Some("source".into())),
            ("target".into(), Some("original".into())),
        ],
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TRIGGER reject_legacy_delete BEFORE DELETE ON app_kv
        WHEN OLD.key = 'legacy' BEGIN SELECT RAISE(ABORT, 'migration failed'); END;",
    )
    .unwrap();
    assert!(set_kv_batch_inner(
        &mut conn,
        vec![
            ("target".into(), Some("migrated".into())),
            ("legacy".into(), None),
        ]
    )
    .is_err());
    let value = |key: &str| {
        conn.query_row(
            "SELECT value_json FROM app_kv WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(value("legacy"), "source");
    assert_eq!(value("target"), "original");
    conn.execute_batch("DROP TRIGGER reject_legacy_delete;")
        .unwrap();
    set_kv_batch_inner(
        &mut conn,
        vec![
            ("target".into(), Some("migrated".into())),
            ("legacy".into(), None),
        ],
    )
    .unwrap();
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT key, value_json FROM app_kv")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows, vec![("target".into(), "migrated".into())]);
}

#[test]
fn namespaced_kv_restore_replaces_only_the_target_namespace() {
    let mut conn = migrated_conn();
    conn.execute(
        "INSERT INTO app_kv (key, value_json, updated_at) VALUES
         ('plugin.sample.old', 'old', '2026-01-01T00:00:00Z'),
         ('plugin.other.keep', 'keep', '2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();

    replace_kv_prefix_inner(
        &mut conn,
        "plugin.sample.",
        std::collections::HashMap::from([("new".to_string(), "restored".to_string())]),
    )
    .unwrap();

    let old_count: i64 = conn
        .query_row(
            "SELECT count(*) FROM app_kv WHERE key = 'plugin.sample.old'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let restored: String = conn
        .query_row(
            "SELECT value_json FROM app_kv WHERE key = 'plugin.sample.new'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let untouched: String = conn
        .query_row(
            "SELECT value_json FROM app_kv WHERE key = 'plugin.other.keep'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(old_count, 0);
    assert_eq!(restored, "restored");
    assert_eq!(untouched, "keep");
}

// ─── Verification, checkpoints, backfill, pending reading time ───────────────

/// The checkpoint suite needs a data dir the blob store can write to.
fn conn_with_dir() -> (Connection, PathBuf) {
    (migrated_conn(), scratch())
}

fn book_titles(conn: &Connection) -> Vec<(String, String)> {
    let mut stmt = conn
        .prepare("SELECT id, title FROM books ORDER BY id")
        .unwrap();
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

fn edited(id: &str, wall: i64, device: &str, book: &str, title: &str) -> EventRow {
    let mut e = ev(
        id,
        wall,
        "book.metadataEdited",
        serde_json::json!({ "bookId": book, "title": title }),
    );
    e.hlc.device_id = device.to_string();
    e
}

#[test]
fn a_pull_with_seqs_settles_bookkeeping_for_known_and_new_events_alike() {
    let (mut conn, dir) = conn_with_dir();
    // A local event whose push ack was lost stays `pending`...
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_blobs_inner(&mut conn, &["bookfile:b1".into()], "synced", None).unwrap();
    assert_eq!(sync_outbox_events_inner(&conn, 10, None).unwrap().len(), 1);
    // ...until the relay hands it back with its seq: nothing to push anymore.
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            imported("r1", 1_001, "b2", "基地"),
        ],
        Some(&[7, 8]),
    )
    .unwrap();
    assert_eq!(report.appended, 1, "e1 was already logged; only r1 is new");
    assert!(sync_outbox_events_inner(&conn, 10, None)
        .unwrap()
        .is_empty());
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT remote_id FROM event_sync_state WHERE event_id='e1'"
        ),
        "7"
    );
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT push_state FROM event_sync_state WHERE event_id='r1'"
        ),
        "synced"
    );
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT remote_id FROM event_sync_state WHERE event_id='r1'"
        ),
        "8"
    );
}

#[test]
fn migration_26_backfills_bookkeeping_and_hands_marks_to_verification() {
    // A v25 database, connected to an account, with marks from the old era.
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 25).unwrap();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut conn, &[("e1".to_string(), 5)]).unwrap();
    // A remote-merged event without any bookkeeping row (pre-ack era).
    conn.execute(
        "INSERT INTO domain_events (id, type, hlc_wall_ms, hlc_counter, hlc_device, payload_json, created_at)
         VALUES ('r1', 'book.starred', 1001, 0, 'device-b', '{}', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sync_profile (id, sync_enabled, remote_account_id, updated_at)
         VALUES (1, 1, 'acc-a', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    run_migrations(&mut conn).unwrap();

    assert_eq!(
        scalar::<String>(&conn, "SELECT bookkeeping_account_id FROM sync_profile"),
        "acc-a"
    );
    let mut unverified = sync_unverified_events_inner(&conn, 10).unwrap();
    unverified.sort();
    assert_eq!(unverified, vec!["e1".to_string(), "r1".to_string()]);
    // Same account reconnects: NO wholesale reset on top of the backfill.
    assert!(!sync_adopt_account_inner(&mut conn, "acc-a").unwrap());
    assert_eq!(
        scalar::<i64>(&conn, "SELECT log_complete FROM sync_profile"),
        1
    );
}

#[test]
fn migration_26_leaves_a_disconnected_profile_alone() {
    let mut conn = test_conn();
    run_migrations_up_to(&mut conn, 25).unwrap();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut conn, &[("e1".to_string(), 5)]).unwrap();
    // Disconnected (remote_account_id NULL): the marks stay, bookkeeping stays
    // unknown, and the next connect does the full (cheap) verification reset.
    run_migrations(&mut conn).unwrap();
    assert!(sync_unverified_events_inner(&conn, 10).unwrap().is_empty());
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM sync_profile WHERE bookkeeping_account_id IS NOT NULL"
        ),
        0
    );
    assert!(sync_adopt_account_inner(&mut conn, "acc-a").unwrap());
    assert_eq!(
        sync_unverified_events_inner(&conn, 10).unwrap(),
        vec!["e1".to_string()]
    );
}

#[test]
fn a_checkpoint_restores_the_tables_and_replay_only_walks_the_tail() {
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    commit_events_inner(&mut conn, &[imported("e2", 1_001, "b2", "基地")]).unwrap();
    let info = create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    assert_eq!(info.event_count, 2);
    assert_eq!((info.hlc.wall_ms, info.hlc.counter), (1_001, 0));
    assert_eq!(info.schema_version, SCHEMA_VERSION);
    // It is a registered blob, device-local (never in the push outbox).
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT sync_required FROM blob_objects WHERE key = ?1"
                .replace("?1", &format!("'{}'", info.blob_key))
                .as_str()
        ),
        0
    );
    assert!(sync_outbox_blobs_inner(&conn, 10).unwrap().is_empty());

    // Two more events after the checkpoint, then a straggler behind the
    // frontier of the LOG (but after the checkpoint): replay must start from
    // the checkpoint and walk only the tail.
    commit_events_inner(&mut conn, &[imported("e3", 1_010, "b3", "神经漫游者")]).unwrap();
    commit_events_inner(
        &mut conn,
        &[edited("e4", 1_020, "device-a", "b1", "沙丘（修订）")],
    )
    .unwrap();
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[edited("r1", 1_015, "device-b", "b1", "沙丘（对端）")],
        Some(&[40]),
    )
    .unwrap();
    assert!(report.replayed);
    assert!(!report.deferred);
    assert_eq!(
        book_titles(&conn),
        vec![
            ("b1".into(), "沙丘（修订）".into()),
            ("b2".into(), "基地".into()),
            ("b3".into(), "神经漫游者".into())
        ],
        "HLC order decides: the later local edit wins over the straggler"
    );
    // The checkpoint (frontier 1_001) survived: the straggler sorted after it.
    assert_eq!(list_checkpoints(&conn).unwrap().len(), 1);

    // A straggler BEHIND the checkpoint's frontier invalidates it; replay falls
    // back to the empty base and still lands on the right tables.
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[edited("r2", 1_000, "device-b", "b2", "基地（早）")],
        Some(&[41]),
    )
    .unwrap();
    assert!(report.replayed);
    assert!(
        list_checkpoints(&conn).unwrap().is_empty(),
        "invalidated: cut without r2"
    );
    assert!(
        !dir.join("blobs")
            .join(blob_file_name(&info.blob_key))
            .exists(),
        "the file goes with the row"
    );
    assert_eq!(
        book_titles(&conn)[1],
        ("b2".into(), "基地".into()),
        "e2 (1_001) still wins over r2 (1_000)"
    );
}

#[test]
fn checkpoint_maintenance_cuts_on_cadence_and_prunes_to_the_kept_count() {
    let (mut conn, dir) = conn_with_dir();
    let batch = |from: i64, n: i64| -> Vec<EventRow> {
        (from..from + n)
            .map(|i| {
                ev(
                    &format!("s{i}"),
                    1_000 + i,
                    "book.starred",
                    serde_json::json!({ "bookId": "b1", "starred": true }),
                )
            })
            .collect()
    };
    commit_events_inner(&mut conn, &[imported("e1", 999, "b1", "沙丘")]).unwrap();
    assert!(
        maintain_checkpoints(&mut conn, &dir).unwrap().is_none(),
        "too little to checkpoint"
    );
    commit_events_inner(&mut conn, &batch(0, CHECKPOINT_EVERY_EVENTS)).unwrap();
    assert!(maintain_checkpoints(&mut conn, &dir).unwrap().is_some());
    assert!(
        maintain_checkpoints(&mut conn, &dir).unwrap().is_none(),
        "nothing new since"
    );
    for round in 1..=(CHECKPOINTS_KEPT + 1) {
        commit_events_inner(
            &mut conn,
            &batch(round * CHECKPOINT_EVERY_EVENTS, CHECKPOINT_EVERY_EVENTS),
        )
        .unwrap();
        assert!(maintain_checkpoints(&mut conn, &dir).unwrap().is_some());
    }
    let kept = list_checkpoints(&conn).unwrap();
    assert_eq!(kept.len() as i64, CHECKPOINTS_KEPT);
    let files = std::fs::read_dir(dir.join("blobs")).unwrap().count();
    assert_eq!(
        files as i64, CHECKPOINTS_KEPT,
        "pruned checkpoints leave no files behind"
    );
}

#[test]
fn publishing_demands_a_mailbox_exact_log() {
    let (mut conn, dir) = conn_with_dir();
    sync_adopt_account_inner(&mut conn, "acc-a").unwrap();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    // Unconfirmed local event → refused.
    let err = create_publish_checkpoint(&mut conn, &dir).unwrap_err();
    assert_eq!(err.code, CODE_SYNC_CHECKPOINT_PRECONDITION);
    sync_mark_events_pushed_inner(&mut conn, &[("e1".to_string(), 9)]).unwrap();
    // Confirmed, but pushed AFTER the last pull (seq 9 > cursor 8) → refused.
    sync_cursor_set_inner(
        &conn,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("8".into()),
            hlc: None,
        },
    )
    .unwrap();
    assert_eq!(
        create_publish_checkpoint(&mut conn, &dir).unwrap_err().code,
        CODE_SYNC_CHECKPOINT_PRECONDITION
    );
    // A pull that reached seq 9 → the log equals mailbox[1..=9]; publishable.
    sync_cursor_set_inner(
        &conn,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("9".into()),
            hlc: None,
        },
    )
    .unwrap();
    let info = create_publish_checkpoint(&mut conn, &dir).unwrap();
    assert_eq!(info.remote_seq, Some(9));
    assert_eq!(info.origin, "publish");
    mark_checkpoint_published(&conn, info.id).unwrap();
    assert!(list_checkpoints(&conn).unwrap()[0].published);
}

#[test]
fn a_bootstrap_restore_paints_the_shelf_then_the_backfill_completes_the_log() {
    // Device A: the publisher.
    let (mut a, dir_a) = conn_with_dir();
    sync_adopt_account_inner(&mut a, "acc").unwrap();
    commit_events_inner(&mut a, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    commit_events_inner(&mut a, &[imported("e2", 1_001, "b2", "基地")]).unwrap();
    commit_events_inner(
        &mut a,
        &[ev("t1", 1_002, "book.timeRecorded", serde_json::json!({ "bookId": "b1", "ms": 60000, "atEpochMs": 1002, "localDay": "2026-09-07", "localHour": 10 }))],
    )
    .unwrap();
    sync_mark_events_pushed_inner(
        &mut a,
        &[("e1".into(), 1), ("e2".into(), 2), ("t1".into(), 3)],
    )
    .unwrap();
    sync_cursor_set_inner(
        &a,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("3".into()),
            hlc: None,
        },
    )
    .unwrap();
    let published = create_publish_checkpoint(&mut a, &dir_a).unwrap();
    let bytes = get_blob_inner(&a, &dir_a, &published.blob_key).unwrap();
    assert!(!bytes.is_empty());

    // Device B: fresh, downloads the snapshot blob (the engine's fetchBlob
    // lands it through put_blob) and restores it.
    let (mut b, dir_b) = conn_with_dir();
    sync_adopt_account_inner(&mut b, "acc").unwrap();
    put_blob_inner(
        &b,
        &dir_b,
        &published.blob_key,
        Some("application/vnd.sqlite3"),
        &bytes,
    )
    .unwrap();
    let restored = restore_bootstrap_checkpoint(&mut b, &dir_b, &published.blob_key).unwrap();
    assert_eq!(restored.origin, "bootstrap");
    assert_eq!(restored.remote_seq, Some(3));
    assert_eq!(
        book_titles(&b),
        vec![("b1".into(), "沙丘".into()), ("b2".into(), "基地".into())]
    );
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        60_000
    );
    // Manifest rows: B knows the book files exist remotely, holds no bytes.
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT COUNT(*) FROM blob_objects WHERE key LIKE 'bookfile:%' AND storage_uri IS NULL"
        ),
        2
    );
    // Pull cursor sits at the frontier; the log is empty and flagged incomplete.
    assert_eq!(
        sync_cursor_get_inner(&b, "events")
            .unwrap()
            .unwrap()
            .remote_cursor,
        Some("3".into())
    );
    assert_eq!(scalar::<i64>(&b, "SELECT COUNT(*) FROM domain_events"), 0);
    assert!(!log_complete(&b).unwrap());
    let status = backfill_status(&b).unwrap().unwrap();
    assert_eq!(
        (status.frontier_seq, status.cursor, status.complete),
        (3, 0, false)
    );

    // The tail arrives (seq 4, after the frontier): incremental apply.
    let tail = super::events::apply_remote_events_inner(
        &mut b,
        &dir_b,
        &[imported("e3", 1_010, "b3", "神经漫游者")],
        Some(&[4]),
    )
    .unwrap();
    assert!(!tail.replayed && !tail.deferred);
    assert_eq!(book_titles(&b).len(), 3);

    // A straggler behind the frontier (seq 5, HLC 1_000_5 < 1_002) invalidates
    // the bootstrap checkpoint; with the log incomplete the replay is DEFERRED,
    // projections stay coherent-but-stale.
    let straggler = super::events::apply_remote_events_inner(
        &mut b,
        &dir_b,
        &[edited("r9", 1_000, "device-c", "b1", "沙丘（早）")],
        Some(&[5]),
    )
    .unwrap();
    assert!(straggler.deferred && !straggler.replayed);
    assert!(list_checkpoints(&b).unwrap().is_empty());
    assert_eq!(
        book_titles(&b)[0].1,
        "沙丘",
        "stale but untouched until the log is complete"
    );

    // Backfill the pre-frontier events; time counts ONCE (they are already in
    // the tables), and completion replays the deferred straggler.
    let report = backfill_remote_events(
        &mut b,
        &dir_b,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            imported("e2", 1_001, "b2", "基地"),
        ],
        &[1, 2],
    )
    .unwrap();
    assert_eq!(
        (
            report.appended,
            report.cursor,
            report.complete,
            report.replayed
        ),
        (2, 2, false, false)
    );
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        60_000
    );
    let report = backfill_remote_events(
        &mut b,
        &dir_b,
        &[ev("t1", 1_002, "book.timeRecorded", serde_json::json!({ "bookId": "b1", "ms": 60000, "atEpochMs": 1002, "localDay": "2026-09-07", "localHour": 10 }))],
        &[3],
    )
    .unwrap();
    assert!(report.complete && report.replayed);
    assert!(log_complete(&b).unwrap());
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        60_000,
        "replay from empty counts the minute once"
    );
    assert_eq!(
        book_titles(&b)[0].1,
        "沙丘（早）",
        "the deferred replay ran: r9 (1_000, device-c) sorts after e1 (1_000, device-a), so its edit wins"
    );
}

#[test]
fn hlc_seed_includes_a_restored_checkpoint_frontier() {
    let (mut a, dir_a) = conn_with_dir();
    sync_adopt_account_inner(&mut a, "acc").unwrap();
    commit_events_inner(&mut a, &[imported("e1", 5_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut a, &[("e1".into(), 1)]).unwrap();
    sync_cursor_set_inner(
        &a,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("1".into()),
            hlc: None,
        },
    )
    .unwrap();
    let published = create_publish_checkpoint(&mut a, &dir_a).unwrap();
    let bytes = get_blob_inner(&a, &dir_a, &published.blob_key).unwrap();
    let (mut b, dir_b) = conn_with_dir();
    put_blob_inner(&b, &dir_b, &published.blob_key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut b, &dir_b, &published.blob_key).unwrap();
    let seed: (i64, i64) = b
        .query_row(
            "SELECT hlc_wall_ms, hlc_counter FROM (
                SELECT hlc_wall_ms, hlc_counter FROM domain_events
                UNION ALL
                SELECT hlc_wall_ms, hlc_counter FROM projection_checkpoints
             ) ORDER BY hlc_wall_ms DESC, hlc_counter DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        seed,
        (5_000, 0),
        "an empty log must not let local stamps sort before the snapshot"
    );
}

#[test]
fn a_checkpoint_from_another_schema_is_ignored_not_trusted() {
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    let info = create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    conn.execute(
        "UPDATE projection_checkpoints SET schema_version = schema_version - 1 WHERE id = ?1",
        params![info.id],
    )
    .unwrap();
    assert!(newest_checkpoint(&conn).unwrap().is_none());
    // Replay still works — from the empty base.
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[edited("r1", 999, "device-b", "b1", "早")],
        None,
    )
    .unwrap();
    assert!(report.replayed);
    assert_eq!(book_titles(&conn)[0].1, "沙丘");
}

#[test]
fn rebuild_and_verify_refuse_an_incomplete_log() {
    let (mut a, dir_a) = conn_with_dir();
    sync_adopt_account_inner(&mut a, "acc").unwrap();
    commit_events_inner(&mut a, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut a, &[("e1".into(), 1)]).unwrap();
    sync_cursor_set_inner(
        &a,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("1".into()),
            hlc: None,
        },
    )
    .unwrap();
    let published = create_publish_checkpoint(&mut a, &dir_a).unwrap();
    let bytes = get_blob_inner(&a, &dir_a, &published.blob_key).unwrap();
    let (mut b, dir_b) = conn_with_dir();
    put_blob_inner(&b, &dir_b, &published.blob_key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut b, &dir_b, &published.blob_key).unwrap();
    assert_eq!(
        events::rebuild_projections_inner(&mut b).unwrap_err().code,
        CODE_SYNC_LOG_INCOMPLETE
    );
    // A publish from B would be a lie (its log is incomplete); refused.
    assert_eq!(
        create_publish_checkpoint(&mut b, &dir_b).unwrap_err().code,
        CODE_SYNC_CHECKPOINT_PRECONDITION
    );
    // Settling without backfill progress changes nothing.
    assert!(!settle_backfill(&mut b, &dir_b).unwrap().unwrap().complete);
    backfill_remote_events(&mut b, &dir_b, &[imported("e1", 1_000, "b1", "沙丘")], &[1]).unwrap();
    assert!(log_complete(&b).unwrap());
    assert!(backfill_status(&b).unwrap().is_none());
}

/// `span` is the session's (startedAt, endedAt).
fn session_event(
    id: &str,
    wall: i64,
    book: &str,
    ms: i64,
    span: (i64, i64),
    hour: i64,
    progress: Option<serde_json::Value>,
) -> EventRow {
    let (started, ended) = span;
    let mut payload = serde_json::json!({
        "bookId": book, "ms": ms, "startedAt": started, "endedAt": ended,
        "localDay": "2026-09-07", "localHour": hour,
    });
    if let Some(p) = progress {
        payload["progress"] = p;
    }
    ev(id, wall, "book.sessionRecorded", payload)
}

fn observed(mut progress: serde_json::Value, at: i64) -> serde_json::Value {
    progress["observedAt"] = serde_json::json!(at);
    progress
}

fn position(percent: i64, href: &str) -> serde_json::Value {
    serde_json::json!({
        "locator": format!("cfi-{percent}"), "chapterHref": href,
        "currentLocation": percent, "totalLocations": 100,
        "progressPercent": percent, "status": "reading",
    })
}

#[test]
fn a_reading_session_accrues_time_and_position_and_flushes_exactly_once() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut conn, &[("e1".into(), 1)]).unwrap();
    // A page turn before the first tick opens the bucket with no time.
    let b = reading_session_position_inner(
        &conn,
        "b1",
        "2026-09-07",
        15,
        1_000_000,
        &position(10, "ch1.html"),
    )
    .unwrap();
    assert_eq!((b.ms, b.started_at, b.last_at), (0, 1_000_000, 1_000_000));
    let b = reading_session_accrue_inner(&conn, "b1", "2026-09-07", 15, 20_000, 1_020_000).unwrap();
    assert_eq!((b.ms, b.last_at), (20_000, 1_020_000));
    let b = reading_session_position_inner(
        &conn,
        "b1",
        "2026-09-07",
        15,
        1_030_000,
        &position(12, "ch1.html"),
    )
    .unwrap();
    assert_eq!(b.progress["progressPercent"], 12);
    // Nothing reached the projections yet: still the import's blank position.
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM reading_time_totals"),
        0
    );
    assert_eq!(
        scalar::<f64>(&conn, "SELECT progress_percent FROM books WHERE id='b1'"),
        0.0
    );

    // The caller closes the bucket as read (20s, position at 12%); a tick
    // and a page turn race in before the flush lands.
    reading_session_accrue_inner(&conn, "b1", "2026-09-07", 15, 20_000, 1_040_000).unwrap();
    reading_session_position_inner(
        &conn,
        "b1",
        "2026-09-07",
        15,
        1_041_000,
        &position(13, "ch1.html"),
    )
    .unwrap();
    let flush = session_event(
        "s1",
        2_000,
        "b1",
        20_000,
        (1_000_000, 1_030_000),
        15,
        Some(position(12, "ch1.html")),
    );
    let report = reading_session_flush_inner(&mut conn, std::slice::from_ref(&flush)).unwrap();
    assert_eq!((report.appended, report.applied), (1, 1));
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        20_000
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT first_started_at FROM reading_time_totals WHERE book_id='b1'"
        ),
        1_000_000
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT last_read_at FROM reading_time_totals WHERE book_id='b1'"
        ),
        1_030_000
    );
    assert_eq!(
        scalar::<f64>(&conn, "SELECT progress_percent FROM books WHERE id='b1'"),
        12.0
    );
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT progress_observed_at FROM books WHERE id='b1'"
        ),
        1_030_000
    );
    // The racing tick and the newer page turn survive in the bucket.
    let pending = reading_sessions_pending_inner(&conn).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(
        (pending[0].ms, pending[0].last_at, pending[0].position_at),
        (20_000, 1_041_000, Some(1_041_000))
    );
    assert_eq!(pending[0].progress["progressPercent"], 13);
    // A tick moves `last_at` but never the position's clock.
    reading_session_accrue_inner(&conn, "b1", "2026-09-07", 15, 20_000, 1_060_000).unwrap();
    let pending = reading_sessions_pending_inner(&conn).unwrap();
    assert_eq!(
        (pending[0].last_at, pending[0].position_at),
        (1_060_000, Some(1_041_000))
    );
    // Redelivering the same flush is a no-op.
    let again = reading_session_flush_inner(&mut conn, std::slice::from_ref(&flush)).unwrap();
    assert_eq!(again.appended, 0);
    assert_eq!(reading_sessions_pending_inner(&conn).unwrap()[0].ms, 40_000);
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        20_000
    );
    // The event is in the outbox like any local write.
    assert!(sync_outbox_events_inner(&conn, 10, None)
        .unwrap()
        .iter()
        .any(|e| e.id == "s1"));
    // Closing the remainder (40s now, position observed at 1_041_000)
    // empties the bucket.
    let rest = session_event(
        "s2",
        2_001,
        "b1",
        40_000,
        (1_040_000, 1_060_000),
        15,
        Some(observed(position(13, "ch1.html"), 1_041_000)),
    );
    reading_session_flush_inner(&mut conn, &[rest]).unwrap();
    assert!(reading_sessions_pending_inner(&conn).unwrap().is_empty());
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        60_000
    );
    assert_eq!(
        scalar::<f64>(&conn, "SELECT progress_percent FROM books WHERE id='b1'"),
        13.0
    );
}

#[test]
fn a_session_that_closes_late_never_overwrites_a_newer_position() {
    // Laptop: book open, paused at 40%. Phone: reads on to 60% and closes.
    // The laptop's idle timer then closes its session — LATER in the log,
    // but observed EARLIER. Whatever order the events merge in, 60% stands.
    let (mut a, dir) = conn_with_dir();
    commit_events_inner(&mut a, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    let phone = session_event(
        "phone",
        5_000,
        "b1",
        600_000,
        (4_000, 5_000),
        10,
        Some(position(60, "ch3.html")),
    );
    let laptop = session_event(
        "laptop",
        6_000,
        "b1",
        300_000,
        (2_000, 3_000),
        10,
        Some(position(40, "ch2.html")),
    );
    commit_events_inner(&mut a, std::slice::from_ref(&phone)).unwrap();
    super::events::apply_remote_events_inner(&mut a, &dir, std::slice::from_ref(&laptop), None)
        .unwrap();
    assert_eq!(
        scalar::<f64>(&a, "SELECT progress_percent FROM books WHERE id='b1'"),
        60.0
    );
    assert_eq!(
        scalar::<i64>(
            &a,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        900_000
    );
    // The other device merges them the other way round and agrees.
    let (mut b, dir_b) = conn_with_dir();
    commit_events_inner(&mut b, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    commit_events_inner(&mut b, std::slice::from_ref(&laptop)).unwrap();
    super::events::apply_remote_events_inner(&mut b, &dir_b, std::slice::from_ref(&phone), None)
        .unwrap();
    assert_eq!(
        scalar::<f64>(&b, "SELECT progress_percent FROM books WHERE id='b1'"),
        60.0
    );
    // And a full replay lands on the same answer.
    let tx = b.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(
        scalar::<f64>(&b, "SELECT progress_percent FROM books WHERE id='b1'"),
        60.0
    );
    assert_eq!(
        scalar::<i64>(&b, "SELECT progress_observed_at FROM books WHERE id='b1'"),
        5_000
    );
    // Legacy `book.progressed` events take part in the same rule (observed
    // at their stamp): an older one cannot clobber the phone's position.
    let legacy = ev(
        "legacy",
        4_500,
        "book.progressed",
        serde_json::json!({ "bookId": "b1", "locator": "cfi-50", "progressPercent": 50, "status": "reading" }),
    );
    super::events::apply_remote_events_inner(&mut b, &dir_b, &[legacy], None).unwrap();
    assert_eq!(
        scalar::<f64>(&b, "SELECT progress_percent FROM books WHERE id='b1'"),
        60.0
    );

    // The laptop stayed FOCUSED while paused: its ticks kept the session's
    // `endedAt` moving past the phone's close, but its page was observed
    // long before — `progress.observedAt` is the clock that decides.
    let ticking_laptop = session_event(
        "laptop-ticking",
        7_000,
        "b1",
        900_000,
        (2_000, 9_000),
        10,
        Some(observed(position(45, "ch2.html"), 3_000)),
    );
    super::events::apply_remote_events_inner(&mut b, &dir_b, &[ticking_laptop], None).unwrap();
    assert_eq!(
        scalar::<f64>(&b, "SELECT progress_percent FROM books WHERE id='b1'"),
        60.0,
        "a later endedAt with an older observation loses"
    );
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT last_read_at FROM reading_time_totals WHERE book_id='b1'"
        ),
        9_000,
        "the time side still counts the whole session"
    );
}

#[test]
fn reading_time_genesis_runs_once_per_device_until_an_import_reopens_it() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    conn.execute("INSERT INTO reading_time_daily (book_id, local_day, ms) VALUES ('b1', '2026-07-01', 60000)", []).unwrap();
    conn.execute("INSERT INTO reading_time_totals (book_id, total_ms, first_started_at, last_read_at) VALUES ('b1', 60000, 2, 2)", []).unwrap();
    assert_eq!(reading_time_genesis_inner(&mut conn).unwrap(), 1);
    // Direct table edits are no longer a supported write path; even so, the
    // stamped pass does not re-measure at every boot.
    conn.execute("UPDATE reading_time_daily SET ms = 120000", [])
        .unwrap();
    assert_eq!(reading_time_genesis_inner(&mut conn).unwrap(), 0);
    // An import (the one legitimate table write) reopens it.
    reading_time_import_inner(
        &mut conn,
        &ReadingTimeWire {
            totals: vec![ReadingTimeTotalRow {
                book_id: "b1".into(),
                total_ms: 180_000,
                first_started_at: Some(2),
                last_read_at: Some(2),
            }],
            daily: vec![ReadingTimeDailyRow {
                book_id: "b1".into(),
                local_day: "2026-07-01".into(),
                ms: 180_000,
            }],
            hourly: vec![],
            open: vec![],
        },
    )
    .unwrap();
    assert_eq!(
        reading_time_genesis_inner(&mut conn).unwrap(),
        1,
        "the 120s deficit becomes one event"
    );
    // Both passes stamp the same historical wall time; the second event must
    // still land in the log (it used to collide with the first and vanish).
    assert_eq!(
        scalar::<i64>(
            &conn,
            "SELECT COUNT(*) FROM domain_events WHERE type='book.timeRecorded'"
        ),
        2
    );
    assert_eq!(reading_time_genesis_inner(&mut conn).unwrap(), 0);
}

#[test]
fn every_reading_time_genesis_pass_continues_the_stamps_of_the_one_before() {
    // All read at one recorded moment, so every event of both passes shares a
    // wall time and only the counters keep them apart.
    let at = (Some(5_000), Some(5_000));
    let days = [("2026-07-01", 60_000), ("2026-07-02", 60_000)];
    let mut conn = read_before_the_log(&days, &[(9, 60_000), (22, 60_000)], at);
    let mut passes = reading_time_genesis_inner(&mut conn).unwrap();
    assert!(passes >= 2);
    let more = days.map(|(day, ms)| (day, ms * 3));
    let imported = read_before_the_log(&more, &[(9, 180_000), (22, 180_000)], at);
    let wire = reading_time_load_conn(&imported, None).unwrap();
    reading_time_import_inner(&mut conn, &wire).unwrap();
    passes += reading_time_genesis_inner(&mut conn).unwrap();

    let mut stmt = conn
        .prepare(
            "SELECT hlc_counter, json_extract(payload_json, '$.ms') FROM domain_events
              WHERE type='book.timeRecorded' AND hlc_wall_ms=5000 ORDER BY hlc_counter",
        )
        .unwrap();
    let events: Vec<(i64, i64)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    drop(stmt);
    let counters: Vec<i64> = events.iter().map(|(counter, _)| *counter).collect();
    assert_eq!(counters, (0..passes as i64).collect::<Vec<_>>());
    // No event says a book was read for no time.
    assert!(events.iter().all(|(_, ms)| *ms > 0), "{events:?}");
    rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(reading_time_rows(&conn), reading_time_rows(&imported));
}

#[test]
fn wipe_all_data_removes_checkpoints_with_everything_else() {
    let (mut conn, dir) = conn_with_dir();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    wipe_all_data_inner(&mut conn, &dir).unwrap();
    assert!(list_checkpoints(&conn).unwrap().is_empty());
    assert!(!dir.join("blobs").exists());
}

#[test]
fn a_bootstrap_keeps_unconfirmed_local_events_and_refuses_confirmed_history() {
    let (mut a, dir_a) = conn_with_dir();
    sync_adopt_account_inner(&mut a, "acc").unwrap();
    commit_events_inner(&mut a, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    commit_events_inner(
        &mut a,
        &[ev("t1", 1_001, "book.timeRecorded", serde_json::json!({ "bookId": "b1", "ms": 1000, "atEpochMs": 1001, "localDay": "2026-09-07", "localHour": 10 }))],
    )
    .unwrap();
    sync_mark_events_pushed_inner(&mut a, &[("e1".into(), 1), ("t1".into(), 2)]).unwrap();
    sync_cursor_set_inner(
        &a,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some("2".into()),
            hlc: None,
        },
    )
    .unwrap();
    let published = create_publish_checkpoint(&mut a, &dir_a).unwrap();
    let bytes = get_blob_inner(&a, &dir_a, &published.blob_key).unwrap();

    // A fresh device that already wrote a preference and starred a book
    // before connecting (both unconfirmed, both after the frontier).
    let (mut b, dir_b) = conn_with_dir();
    commit_events_inner(
        &mut b,
        &[ev(
            "p1",
            5_000,
            "preference.changed",
            serde_json::json!({ "key": "theme", "value": "dark" }),
        )],
    )
    .unwrap();
    let mut star = ev(
        "s1",
        5_001,
        "book.starred",
        serde_json::json!({ "bookId": "b1", "starred": true }),
    );
    star.hlc.device_id = "device-b".into();
    commit_events_inner(&mut b, &[star]).unwrap();
    put_blob_inner(&b, &dir_b, &published.blob_key, None, &bytes).unwrap();
    let info = restore_bootstrap_checkpoint(&mut b, &dir_b, &published.blob_key).unwrap();
    assert_eq!(info.origin, "bootstrap");
    assert_eq!(book_titles(&b), vec![("b1".into(), "沙丘".into())]);
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        1_000
    );
    assert_eq!(
        scalar::<i64>(&b, "SELECT starred FROM books WHERE id='b1'"),
        1,
        "the local star applied on top"
    );
    assert_eq!(
        scalar::<i64>(&b, "SELECT COUNT(*) FROM domain_events"),
        2,
        "local events stay in the log"
    );
    assert_eq!(
        sync_outbox_events_inner(&b, 10, None).unwrap().len(),
        2,
        "and still owe their push"
    );
    // Backfill brings the snapshot's events; nothing double-applies.
    backfill_remote_events(
        &mut b,
        &dir_b,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev("t1", 1_001, "book.timeRecorded", serde_json::json!({ "bookId": "b1", "ms": 1000, "atEpochMs": 1001, "localDay": "2026-09-07", "localHour": 10 })),
        ],
        &[1, 2],
    )
    .unwrap();
    assert!(log_complete(&b).unwrap());
    assert_eq!(
        scalar::<i64>(
            &b,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        1_000
    );

    // A device whose local history is CONFIRMED (or unverified) may overlap
    // the checkpoint: refused, it replays the mailbox.
    let (mut c, dir_c) = conn_with_dir();
    commit_events_inner(&mut c, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    sync_mark_events_pushed_inner(&mut c, &[("e1".into(), 1)]).unwrap();
    put_blob_inner(&c, &dir_c, &published.blob_key, None, &bytes).unwrap();
    assert_eq!(
        restore_bootstrap_checkpoint(&mut c, &dir_c, &published.blob_key)
            .unwrap_err()
            .code,
        CODE_SYNC_CHECKPOINT_PRECONDITION
    );

    // A lagging local clock (an unconfirmed event BEHIND the frontier)
    // invalidates the checkpoint: tables stay, marked stale, until backfill.
    let (mut d, dir_d) = conn_with_dir();
    commit_events_inner(
        &mut d,
        &[ev(
            "p0",
            900,
            "preference.changed",
            serde_json::json!({ "key": "theme", "value": "dark" }),
        )],
    )
    .unwrap();
    put_blob_inner(&d, &dir_d, &published.blob_key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut d, &dir_d, &published.blob_key).unwrap();
    assert!(list_checkpoints(&d).unwrap().is_empty());
    assert!(events::projections_stale_conn(&d).unwrap());
    let report = backfill_remote_events(
        &mut d,
        &dir_d,
        &[
            imported("e1", 1_000, "b1", "沙丘"),
            ev("t1", 1_001, "book.timeRecorded", serde_json::json!({ "bookId": "b1", "ms": 1000, "atEpochMs": 1001, "localDay": "2026-09-07", "localHour": 10 })),
        ],
        &[1, 2],
    )
    .unwrap();
    assert!(report.complete && report.replayed);
    assert_eq!(
        scalar::<i64>(
            &d,
            "SELECT total_ms FROM reading_time_totals WHERE book_id='b1'"
        ),
        1_000
    );
}

#[test]
fn re_registering_identical_bytes_never_re_enqueues_an_upload() {
    let (mut conn, dir) = conn_with_dir();
    // A manifest row from a peer's import (sha known, no bytes) ...
    commit_events_inner(
        &mut conn,
        &[ev(
            "e1",
            1_000,
            "book.imported",
            serde_json::json!({
                "bookId": "b1", "title": "沙丘", "author": "作者", "format": "epub",
                "fileName": "b.epub", "fileSize": 5, "sourceBlobKey": "bookfile:b1",
                "sourceSha256": format!("{:x}", Sha256::digest(b"bytes")),
            }),
        )],
    )
    .unwrap();
    assert!(
        sync_outbox_blobs_inner(&conn, 10).unwrap().is_empty(),
        "nothing to push without bytes"
    );
    // ... that a local import then supplies: the relay very likely has it.
    put_blob_inner(&conn, &dir, "bookfile:b1", None, b"bytes").unwrap();
    assert!(sync_outbox_blobs_inner(&conn, 10).unwrap().is_empty());
    assert_eq!(
        sync_unverified_blobs_inner(&conn, 10).unwrap().len(),
        1,
        "HEAD decides, not a re-upload"
    );
    let asked = blob_version(&conn, "bookfile:b1");
    sync_resolve_blobs_inner(&mut conn, &[asked], &[]).unwrap();
    // A re-put of the SAME bytes on a confirmed row changes nothing.
    put_blob_inner(&conn, &dir, "bookfile:b1", None, b"bytes").unwrap();
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT push_state FROM blob_sync_state WHERE blob_key='bookfile:b1'"
        ),
        "synced"
    );
    // Different bytes owe a push.
    put_blob_inner(&conn, &dir, "bookfile:b1", None, b"other").unwrap();
    assert_eq!(sync_outbox_blobs_inner(&conn, 10).unwrap().len(), 1);
    // Chosen again before it was sent, it still owes that push: the relay may
    // hold "bytes" under this key, and its answer tells sizes, not contents.
    for owed in ["pending", "failed", "rejected"] {
        sync_mark_blobs_inner(&mut conn, &["bookfile:b1".into()], owed, None).unwrap();
        put_blob_inner(&conn, &dir, "bookfile:b1", None, b"other").unwrap();
        assert_eq!(sync_outbox_blobs_inner(&conn, 10).unwrap().len(), 1);
        assert!(sync_unverified_blobs_inner(&conn, 10).unwrap().is_empty());
    }
    // A brand-new key owes a push too.
    put_blob_inner(&conn, &dir, "bookfile:b2", None, b"new").unwrap();
    assert_eq!(sync_outbox_blobs_inner(&conn, 10).unwrap().len(), 2);
}

/// The content `key` holds right now, as the engine names it in an answer.
fn blob_version(conn: &Connection, key: &str) -> BlobVersion {
    BlobVersion {
        key: key.into(),
        sha256: conn
            .query_row(
                "SELECT sha256 FROM blob_objects WHERE key = ?1",
                [key],
                |row| row.get(0),
            )
            .unwrap(),
    }
}

#[test]
fn an_answer_about_replaced_bytes_leaves_the_new_ones_queued() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    let key = "cover:b1";
    let state = |conn: &Connection| -> String {
        scalar(
            conn,
            "SELECT push_state FROM blob_sync_state WHERE blob_key='cover:b1'",
        )
    };
    put_blob_inner(&conn, dir.path(), key, None, b"first").unwrap();
    let first = blob_version(&conn, key);
    // Replaced while the first cover was on its way to the relay: whatever
    // came of that upload says nothing about the second.
    put_blob_inner(&conn, dir.path(), key, None, b"second").unwrap();
    for (answer, error) in [
        ("synced", None),
        ("failed", Some("offline")),
        ("rejected", Some("sync/file-too-large")),
    ] {
        sync_settle_blobs_inner(&mut conn, std::slice::from_ref(&first), answer, error).unwrap();
        assert_eq!(state(&conn), "pending");
    }
    // Neither does the relay holding the first one.
    sync_mark_blobs_inner(&mut conn, &[key.to_string()], "unverified", None).unwrap();
    sync_resolve_blobs_inner(&mut conn, &[first], &[]).unwrap();
    assert_eq!(state(&conn), "unverified");
    let second = blob_version(&conn, key);
    sync_resolve_blobs_inner(&mut conn, std::slice::from_ref(&second), &[]).unwrap();
    assert_eq!(state(&conn), "synced");
    sync_settle_blobs_inner(
        &mut conn,
        std::slice::from_ref(&second),
        "failed",
        Some("offline"),
    )
    .unwrap();
    assert_eq!(state(&conn), "failed");
    // Removed since: nothing comes back.
    delete_blob_inner(&conn, dir.path(), key).unwrap();
    sync_settle_blobs_inner(&mut conn, &[second], "synced", None).unwrap();
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM blob_sync_state"),
        0
    );
}

/// Stress: a million-event log on disk. Ignored by default — run with
/// `RA_STRESS_EVENTS=1000000 cargo test --lib stress_ -- --ignored --nocapture`.
/// Prints wall-clock for the paths that scale with the log, so the numbers
/// docs/architecture/sync-engine.md quotes can be re-measured.
#[test]
#[ignore]
fn stress_million_event_log() {
    use std::time::Instant;
    let n: usize = std::env::var("RA_STRESS_EVENTS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(200_000);
    let dir = scratch();
    let mut conn = Connection::open(dir.join("stress.db")).unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    sync_adopt_account_inner(&mut conn, "acc").unwrap();

    let books = 200usize;
    let mut wall = 1_000_000_000_000i64;
    let next = |wall: &mut i64| {
        *wall += 1;
        *wall
    };
    let mut batch: Vec<EventRow> = Vec::new();
    for b in 0..books {
        batch.push(imported(
            &format!("imp-{b}"),
            next(&mut wall),
            &format!("b{b}"),
            &format!("书 {b}"),
        ));
    }
    commit_events_inner(&mut conn, &batch).unwrap();

    // Event mix per the measured heavy-user profile: sessions dominate,
    // highlights and stars in between.
    let t = Instant::now();
    let mut committed = books;
    let mut i = 0usize;
    while committed < n {
        batch.clear();
        while batch.len() < 1_000 && committed + batch.len() < n {
            let b = i % books;
            let w = next(&mut wall);
            let ev_row = match i % 10 {
                0..=6 => session_event(
                    &format!("s-{i}"),
                    w,
                    &format!("b{b}"),
                    600_000,
                    (w - 600_000, w),
                    ((i / 7) % 24) as i64,
                    Some(position(((i / 7) % 100) as i64, "ch.html")),
                ),
                7..=8 => ev(
                    &format!("h-{i}"),
                    w,
                    "highlight.created",
                    serde_json::json!({
                    "highlightId": format!("h-{i}"), "bookId": format!("b{b}"), "text": "一句话", "cfiRange": "epubcfi(/6/2!/4/2,/1:0,/1:5)", "color": "yellow" }),
                ),
                _ => ev(
                    &format!("st-{i}"),
                    w,
                    "book.starred",
                    serde_json::json!({ "bookId": format!("b{b}"), "starred": i.is_multiple_of(2) }),
                ),
            };
            batch.push(ev_row);
            i += 1;
        }
        committed += batch.len();
        commit_events_inner(&mut conn, &batch).unwrap();
    }
    let commit_secs = t.elapsed().as_secs_f64();
    let db_bytes = std::fs::metadata(dir.join("stress.db")).unwrap().len()
        + std::fs::metadata(dir.join("stress.db-wal"))
            .map(|m| m.len())
            .unwrap_or(0);
    println!(
        "STRESS events={n} commit={commit_secs:.1}s ({:.0}/s) db={:.0}MB",
        n as f64 / commit_secs,
        db_bytes as f64 / 1e6
    );

    // Full replay from empty (verify's ground truth).
    let t = Instant::now();
    {
        let tx = conn.transaction().unwrap();
        let report = replay_into(&tx).unwrap();
        tx.commit().unwrap();
        assert_eq!(report.events_replayed, n);
    }
    println!("STRESS full_replay={:.1}s", t.elapsed().as_secs_f64());

    // Checkpoint cut + size.
    let t = Instant::now();
    let ckpt = create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    println!(
        "STRESS checkpoint_cut={:.2}s size={:.1}MB",
        t.elapsed().as_secs_f64(),
        ckpt.byte_size as f64 / 1e6
    );

    // 2,000 more events, then a straggler behind the LOG frontier but after
    // the checkpoint: replay = restore + 2,000-event tail.
    batch.clear();
    for k in 0..2_000 {
        let w = next(&mut wall);
        batch.push(ev(
            &format!("tail-{k}"),
            w,
            "book.starred",
            serde_json::json!({ "bookId": "b1", "starred": k % 2 == 0 }),
        ));
    }
    commit_events_inner(&mut conn, &batch).unwrap();
    let straggler = edited("late", wall - 1_000, "device-z", "b2", "迟到的标题");
    let t = Instant::now();
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[straggler],
        Some(&[n as i64 + 5_000]),
    )
    .unwrap();
    assert!(report.replayed && !report.deferred);
    println!(
        "STRESS straggler_replay_from_checkpoint={:.2}s (tail 2001)",
        t.elapsed().as_secs_f64()
    );

    // An account switch: the whole log goes `unverified` (one transaction),
    // then the verify phase pages the ids out and settles them.
    let t = Instant::now();
    assert!(sync_adopt_account_inner(&mut conn, "acc-2").unwrap());
    println!("STRESS adopt_reset={:.1}s", t.elapsed().as_secs_f64());
    let t = Instant::now();
    let mut seen = 0usize;
    loop {
        let ids = sync_unverified_events_inner(&conn, 1_000).unwrap();
        if ids.is_empty() {
            break;
        }
        seen += ids.len();
        sync_resolve_events_inner(
            &mut conn,
            &ids.iter().map(|id| (id.clone(), 1)).collect::<Vec<_>>(),
            &[],
        )
        .unwrap();
    }
    println!(
        "STRESS verify_settle={} rows in {:.1}s",
        seen,
        t.elapsed().as_secs_f64()
    );

    // Incremental merge stays O(1) in the log: one event past the frontier.
    let w = next(&mut wall);
    let t = Instant::now();
    let report = super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[ev(
            "fresh",
            w,
            "book.starred",
            serde_json::json!({ "bookId": "b3", "starred": true }),
        )],
        Some(&[n as i64 + 6_000]),
    )
    .unwrap();
    assert!(!report.replayed);
    println!(
        "STRESS incremental_merge={:.1}ms",
        t.elapsed().as_secs_f64() * 1000.0
    );
}

#[test]
fn annotation_fts_follows_rowids_through_replay_and_vacuum() {
    let dir = scratch();
    let mut conn = Connection::open(dir.join("fts.db")).unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    commit_events_inner(&mut conn, &[imported("e1", 1_000, "b1", "沙丘")]).unwrap();
    commit_events_inner(
        &mut conn,
        &[ev("h1", 1_001, "highlight.created", serde_json::json!({
            "highlightId": "h1", "bookId": "b1", "text": "养成好习惯", "cfiRange": "epubcfi(/6/2!/4/2,/1:0,/1:5)", "color": "yellow" }))],
    )
    .unwrap();
    let hits = |c: &Connection| -> i64 {
        c.query_row(
            "SELECT COUNT(*) FROM annotations_fts JOIN annotations a ON a.rowid = annotations_fts.rowid
              WHERE annotations_fts MATCH ?1",
            params![fts_match_expr("习惯").unwrap()],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!(hits(&conn), 1);
    // A full replay deletes and re-inserts the row (new rowid): still one hit,
    // no stale FTS row left behind.
    let tx = conn.transaction().unwrap();
    replay_into(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(hits(&conn), 1);
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM annotations_fts"),
        1
    );
    // A VACUUM followed by the rebuild keeps rowids and FTS aligned.
    conn.execute_batch("VACUUM;").unwrap();
    rebuild_annotations_fts(&conn).unwrap();
    assert_eq!(hits(&conn), 1);
    // Removal drops the FTS row by rowid.
    commit_events_inner(
        &mut conn,
        &[ev(
            "h1x",
            1_002,
            "highlight.removed",
            serde_json::json!({ "highlightId": "h1", "bookId": "b1" }),
        )],
    )
    .unwrap();
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM annotations_fts"),
        0
    );
}

#[test]
fn quota_refusals_are_listed_covers_first_and_requeue_into_the_outbox() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut conn = migrated_conn();
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, &[7u8; 4096]).unwrap();
    put_blob_inner(&conn, dir.path(), "cover:b1", None, &[7u8; 64]).unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:b2", None, &[7u8; 2048]).unwrap();
    // A derivable cache never crosses the wire, whatever its state says.
    put_blob_inner(&conn, dir.path(), "booktext:b1", None, b"text").unwrap();
    let all = [
        "bookfile:b1".to_string(),
        "cover:b1".to_string(),
        "bookfile:b2".to_string(),
        "booktext:b1".to_string(),
    ];
    sync_mark_blobs_inner(&mut conn, &all, "rejected", Some(CODE_SYNC_QUOTA)).unwrap();
    // A size-cap refusal is about the blob, not the account: never re-queued.
    sync_mark_blobs_inner(
        &mut conn,
        &["bookfile:b2".to_string()],
        "rejected",
        Some("sync/file-too-large"),
    )
    .unwrap();
    assert!(
        sync_outbox_blobs_inner(&conn, 10).unwrap().is_empty(),
        "rejected rows leave the outbox"
    );

    let candidates = sync_quota_rejected_blobs_inner(&conn).unwrap();
    assert_eq!(
        candidates
            .iter()
            .map(|t| t.key.as_str())
            .collect::<Vec<_>>(),
        vec!["cover:b1", "bookfile:b1"],
        "quota refusals only, covers first"
    );
    assert_eq!(candidates[0].byte_size, Some(64));

    sync_mark_blobs_inner(&mut conn, &["cover:b1".to_string()], "pending", None).unwrap();
    let outbox = sync_outbox_blobs_inner(&conn, 10).unwrap();
    assert_eq!(
        outbox.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(),
        vec!["cover:b1"]
    );
    assert!(
        scalar::<Option<String>>(
            &conn,
            "SELECT last_error FROM blob_sync_state WHERE blob_key='cover:b1'"
        )
        .is_none(),
        "a re-queue clears the refusal"
    );
    // Still waiting for room; still listed, still out of the outbox.
    assert_eq!(sync_quota_rejected_blobs_inner(&conn).unwrap().len(), 1);
    // A manifest-only row (no local bytes) has nothing to push, whatever refused it.
    conn.execute(
        "UPDATE blob_objects SET storage_uri = NULL WHERE key = 'bookfile:b1'",
        [],
    )
    .unwrap();
    assert!(sync_quota_rejected_blobs_inner(&conn).unwrap().is_empty());
}

#[test]
fn projection_repair_commits_drift_correction_and_rolls_back_failed_replay() {
    let mut conn = migrated_conn();
    commit_events_inner(
        &mut conn,
        &[imported("repair-e1", 1000, "b1", "source title")],
    )
    .unwrap();
    conn.execute(
        "UPDATE books SET title='projection drift' WHERE id='b1'",
        [],
    )
    .unwrap();
    let repaired = events::rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(repaired.events_replayed, 1);
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "source title"
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
    conn.execute("UPDATE books SET title='kept on failure' WHERE id='b1'", [])
        .unwrap();
    // A storage failure makes replay fail after clearing derived tables; the
    // whole repair rolls back.
    conn.execute_batch("ALTER TABLE reminders RENAME TO reminders_unavailable")
        .unwrap();
    assert!(events::rebuild_projections_inner(&mut conn).is_err());
    assert_eq!(
        scalar::<String>(&conn, "SELECT title FROM books WHERE id='b1'"),
        "kept on failure"
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
    conn.execute_batch("ALTER TABLE reminders_unavailable RENAME TO reminders")
        .unwrap();
    // A record this build cannot read is not a storage failure: merges and
    // repairs replay by one rule, so it stays in the log, dormant, and the
    // rest of the history is rebuilt around it.
    conn.execute(
        "UPDATE domain_events SET payload_json='{}' WHERE id='repair-e1'",
        [],
    )
    .unwrap();
    let repaired = events::rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(repaired.events_dormant, 1);
    assert_eq!(
        scalar::<String>(
            &conn,
            "SELECT reason FROM dormant_events WHERE event_id='repair-e1'"
        ),
        "unsupported"
    );
    assert_eq!(
        scalar::<i64>(&conn, "SELECT COUNT(*) FROM domain_events"),
        1
    );
}

#[test]
fn chat_image_references_survive_event_projection_without_pixels() {
    let mut conn = migrated_conn();
    let key = "a".repeat(64);
    apply_remote_events_inner(&mut conn, &[ev_on("device-b", "image-turn", 2000, "aiMessage.appended", serde_json::json!({
        "messageId": "image-message", "conversationId": "image-conversation", "role": "user", "seq": 0, "content": "Explain this",
        "attachments": [ { "attachmentId": "a", "kind": "image", "cacheKey": key, "name": "diagram.png" },
            { "attachmentId": "b", "kind": "selection", "text": "Passage", "anchor": "cfi", "chapterHref": "chapter.xhtml" } ]
    }))]).unwrap();
    let raw = scalar::<String>(
        &conn,
        "SELECT attachments_json FROM ai_messages WHERE id='image-message'",
    );
    let attachments: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(
        attachments[0],
        serde_json::json!({ "kind": "image", "cacheKey": key, "name": "diagram.png" })
    );
    assert_eq!(attachments[1]["cfiRange"], "cfi");
    assert_eq!(attachments[1]["kind"], "selection");
    assert!(!raw.contains("base64"));
}

#[test]
fn an_imported_annotation_keeps_the_time_it_was_made_but_never_a_later_one() {
    let mut conn = migrated_conn();
    let at = 1_767_225_600_000;
    let wall = std::cell::Cell::new(at);
    // Every event was recorded at 2026-01-01T00:00:00.000Z.
    let stamped = |id: &str, kind: &str, payload: serde_json::Value| {
        wall.set(wall.get() + 1);
        EventRow {
            created_at: Some("2026-01-01T00:00:00.000Z".to_string()),
            ..ev(id, wall.get(), kind, payload)
        }
    };
    let created = |id: &str, created_at: &str| {
        stamped(
            id,
            "highlight.created",
            serde_json::json!({ "highlightId": id, "bookId": "b1", "text": "片段", "createdAt": created_at }),
        )
    };
    commit_events_inner(
        &mut conn,
        &[
            imported("e0", at - 1, "b1", "沙丘"),
            created("h-past", "2019-04-17T00:44:37.000Z"),
            created("h-future", "2030-01-01T00:00:00.000Z"),
            created("h-shape", "2019-04-17 08:44:37"),
            created("h-month", "2019-13-17T00:44:37.000Z"),
            stamped(
                "n1",
                "note.created",
                serde_json::json!({ "noteId": "n1", "bookId": "b1", "body": "注", "createdAt": "2020-02-02T02:02:02.002Z" }),
            ),
        ],
    )
    .unwrap();
    let times = |id: &str| -> (String, String) {
        conn.query_row(
            "SELECT created_at, updated_at FROM annotations WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    };
    let event_time = "2026-01-01T00:00:00.000Z".to_string();
    assert_eq!(
        times("h-past"),
        (
            "2019-04-17T00:44:37.000Z".into(),
            "2019-04-17T00:44:37.000Z".into()
        )
    );
    assert_eq!(times("n1").0, "2020-02-02T02:02:02.002Z");
    for rejected in ["h-future", "h-shape", "h-month"] {
        assert_eq!(
            times(rejected),
            (event_time.clone(), event_time.clone()),
            "{rejected}"
        );
    }
}

#[test]
fn several_books_are_read_at_once_and_unknown_ids_are_left_out() {
    let mut conn = migrated_conn();
    let imported = |id: &str, title: &str, wall: i64| {
        ev_on(
            "device-b",
            &format!("r-{id}"),
            wall,
            "book.imported",
            serde_json::json!({
                "bookId": id, "title": title, "author": "",
                "format": "epub", "fileName": format!("{id}.epub"), "fileSize": 1,
                "mimeType": "application/epub+zip",
                "sourceBlobKey": format!("bookfile:{id}"), "sourceSha256": format!("sha-{id}"),
            }),
        )
    };
    apply_remote_events_inner(
        &mut conn,
        &[
            imported("b1", "One", 1_000),
            imported("b2", "Two", 1_001),
            imported("b3", "Three", 1_002),
        ],
    )
    .unwrap();

    let mut titles: Vec<String> =
        get_books_inner(&conn, &["b3".into(), "missing".into(), "b1".into()])
            .unwrap()
            .into_iter()
            .map(|book| book.title)
            .collect();
    titles.sort();
    assert_eq!(titles, ["One", "Three"]);
    assert!(get_books_inner(&conn, &[]).unwrap().is_empty());
}

// ─── Found by the model-based sync tests (sync_model_tests.rs) ──────────────
//
// Each case below is a minimal interleaving the random schedules shrank to:
// two devices act apart, then exchange their logs in both directions.

/// Both devices end up holding the union of their logs: A takes B's events
/// (the incremental path or a replay, whichever the stamps call for), and B
/// takes A's.
fn exchange(a: &mut Connection, b: &mut Connection) {
    let from_b = all_events(b);
    let from_a = all_events(a);
    apply_remote_events_inner(a, &from_b).unwrap();
    apply_remote_events_inner(b, &from_a).unwrap();
}

#[test]
fn a_book_filed_into_a_collection_another_device_removed_stays_on_a_shelf() {
    let mut a = migrated_conn();
    let mut b = migrated_conn();
    let shared = [
        imported("e1", 1_000, "b1", "Dune"),
        ev(
            "e2",
            1_100,
            "collection.created",
            serde_json::json!({ "collectionId": "c1", "name": "Sci-fi" }),
        ),
    ];
    commit_events_inner(&mut a, &shared).unwrap();
    apply_remote_events_inner(&mut b, &shared).unwrap();
    // A removes the collection; B, not having seen that, files the book in it
    // a moment later.
    commit_events_inner(
        &mut a,
        &[ev_on(
            "device-a",
            "a1",
            2_000,
            "collection.removed",
            serde_json::json!({ "collectionId": "c1" }),
        )],
    )
    .unwrap();
    commit_events_inner(
        &mut b,
        &[ev_on(
            "device-b",
            "b1",
            3_000,
            "book.addedToCollection",
            serde_json::json!({ "bookId": "b1", "collectionId": "c1" }),
        )],
    )
    .unwrap();
    exchange(&mut a, &mut b);
    for conn in [&a, &b] {
        assert_eq!(scalar::<i64>(conn, "SELECT COUNT(*) FROM collections"), 0);
        // Unfiled, so the shelf still shows it — not filed in a ghost.
        assert_eq!(
            scalar::<Option<String>>(conn, "SELECT collection_id FROM books WHERE id = 'b1'"),
            None
        );
    }
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
}

/// A ranged highlight's source range, as the reader captures it.
fn source_range(book: &str) -> serde_json::Value {
    serde_json::json!({
        "bookId": book,
        "contentVersion": "sha256:same-content",
        "cfi": "epubcfi(/6/4!/4/2,/1:0,/1:19)",
        "textQuote": { "exact": "the spice must flow" },
    })
}

#[test]
fn a_ranged_highlight_written_for_a_book_another_device_merged_away_survives() {
    let mut a = migrated_conn();
    let mut b = migrated_conn();
    let shared = [
        imported("e1", 1_000, "b1", "Dune"),
        imported("e2", 1_100, "b2", "Dune"),
    ];
    commit_events_inner(&mut a, &shared).unwrap();
    apply_remote_events_inner(&mut b, &shared).unwrap();
    // A folds b2 into b1. B, not having seen that, highlights its b2 once
    // before the merge's stamp and once after it.
    commit_events_inner(
        &mut a,
        &[ev_on(
            "device-a",
            "a1",
            2_000,
            "book.merged",
            serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
        )],
    )
    .unwrap();
    let highlight = |id: &str, wall: i64| {
        let range = source_range("b2");
        ev_on(
            "device-b",
            id,
            wall,
            "highlight.created",
            serde_json::json!({
                "highlightId": id, "bookId": "b2", "anchor": range["cfi"],
                "range": range, "text": "the spice must flow", "color": "yellow",
            }),
        )
    };
    // The reader proves the range against the file it read.
    b.execute(
        "UPDATE blob_objects SET sha256 = 'same-content' WHERE key = 'bookfile:b2'",
        [],
    )
    .unwrap();
    commit_events_inner(
        &mut b,
        &[highlight("before", 1_500), highlight("after", 3_000)],
    )
    .unwrap();
    exchange(&mut a, &mut b);
    for conn in [&a, &b] {
        assert_eq!(
            scalar::<i64>(conn, "SELECT COUNT(*) FROM dormant_events"),
            0
        );
        // Both on the keeper, each range naming the book it now belongs to.
        assert_eq!(
            scalar::<i64>(
                conn,
                "SELECT COUNT(*) FROM annotations
                  WHERE book_id = 'b1' AND json_extract(range_json, '$.bookId') = 'b1'"
            ),
            2
        );
    }
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
}

#[test]
fn what_a_device_writes_for_a_book_another_device_removed_does_not_bring_it_back() {
    let mut a = migrated_conn();
    let mut b = migrated_conn();
    let shared = [imported("e1", 1_000, "b1", "Dune")];
    commit_events_inner(&mut a, &shared).unwrap();
    apply_remote_events_inner(&mut b, &shared).unwrap();
    commit_events_inner(
        &mut a,
        &[ev_on(
            "device-a",
            "a1",
            2_000,
            "book.removed",
            serde_json::json!({ "bookId": "b1" }),
        )],
    )
    .unwrap();
    // B, not having seen the removal, keeps working on the book.
    let mut wall = 3_000;
    let mut late = |kind: &str, payload: serde_json::Value| {
        wall += 1;
        ev_on("device-b", &format!("b{wall}"), wall, kind, payload)
    };
    let from_b = [
        late(
            "highlight.created",
            serde_json::json!({ "highlightId": "h1", "bookId": "b1", "text": "x", "color": "yellow" }),
        ),
        late(
            "note.created",
            serde_json::json!({ "noteId": "n1", "bookId": "b1", "body": "x" }),
        ),
        late(
            "bookmark.created",
            serde_json::json!({
                "bookmarkId": "k1", "bookId": "b1", "name": "Here",
                "kind": "location", "target": { "contentVersion": "v1", "fraction": 0.5 },
            }),
        ),
        late(
            "book.tagsChanged",
            serde_json::json!({ "bookId": "b1", "add": ["Desert"] }),
        ),
        late(
            "book.metadataEdited",
            serde_json::json!({ "bookId": "b1", "fields": { "publisher": "Chilton" } }),
        ),
        late(
            "book.chapterDigested",
            serde_json::json!({ "bookId": "b1", "chapterIndex": 0, "summary": "Arrakis" }),
        ),
        late(
            "reminder.created",
            serde_json::json!({
                "reminderId": "r1", "title": "Read", "bookId": "b1",
                "schedule": { "kind": "weekly", "time": "21:00", "weekdays": [1] },
            }),
        ),
    ];
    commit_events_inner(&mut b, &from_b).unwrap();
    exchange(&mut a, &mut b);
    for conn in [&a, &b] {
        for table in [
            "annotations",
            "bookmarks",
            "book_tags",
            "book_metadata",
            "chapter_digests",
        ] {
            assert_eq!(
                scalar::<i64>(conn, &format!("SELECT COUNT(*) FROM {table}")),
                0,
                "{table}"
            );
        }
        // The reminder is its own; it just opens nothing, as after the removal.
        assert_eq!(
            scalar::<Option<String>>(conn, "SELECT book_id FROM reminders WHERE id = 'r1'"),
            None
        );
        assert_eq!(
            scalar::<i64>(conn, "SELECT COUNT(*) FROM dormant_events"),
            0
        );
    }
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
}

#[test]
fn a_duplicate_merged_into_a_copy_another_device_removed_stays_as_the_one_copy() {
    let mut a = migrated_conn();
    let mut b = migrated_conn();
    let shared = [
        imported("e1", 1_000, "b1", "Dune"),
        imported("e2", 1_100, "b2", "Dune"),
        ev(
            "e3",
            1_200,
            "book.metadataEdited",
            serde_json::json!({ "bookId": "b2", "fields": { "publisher": "Chilton" } }),
        ),
        ev(
            "e4",
            1_300,
            "highlight.created",
            serde_json::json!({ "highlightId": "h1", "bookId": "b2", "text": "x", "color": "yellow" }),
        ),
    ];
    commit_events_inner(&mut a, &shared).unwrap();
    apply_remote_events_inner(&mut b, &shared).unwrap();
    // B removes b1; A, not having seen that, folds b2 into b1 a moment later.
    commit_events_inner(
        &mut b,
        &[ev_on(
            "device-b",
            "b1",
            2_000,
            "book.removed",
            serde_json::json!({ "bookId": "b1" }),
        )],
    )
    .unwrap();
    commit_events_inner(
        &mut a,
        &[ev_on(
            "device-a",
            "a1",
            3_000,
            "book.merged",
            serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
        )],
    )
    .unwrap();
    exchange(&mut a, &mut b);
    for conn in [&a, &b] {
        // b2 is the one copy left, with what it held — nothing moved onto
        // the removed b1.
        assert_eq!(
            scalar::<String>(conn, "SELECT group_concat(id) FROM books"),
            "b2"
        );
        assert_eq!(scalar::<i64>(conn, "SELECT COUNT(*) FROM book_aliases"), 0);
        assert_eq!(
            scalar::<String>(
                conn,
                "SELECT group_concat(DISTINCT book_id) FROM book_metadata"
            ),
            "b2"
        );
        assert_eq!(
            scalar::<String>(conn, "SELECT book_id FROM annotations WHERE id = 'h1'"),
            "b2"
        );
    }
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
}

#[test]
fn a_copy_another_device_removed_is_not_merged_and_what_was_written_for_it_stays_gone() {
    let mut a = migrated_conn();
    let mut b = migrated_conn();
    let mut c = migrated_conn();
    let shared = [
        imported("e1", 1_000, "b1", "Dune"),
        imported("e2", 1_100, "b2", "Dune"),
    ];
    for conn in [&mut a, &mut b, &mut c] {
        apply_remote_events_inner(conn, &shared).unwrap();
    }
    let note = |device: &str, id: &str, wall: i64| {
        ev_on(
            device,
            id,
            wall,
            "note.created",
            serde_json::json!({ "noteId": id, "bookId": "b2", "body": "x" }),
        )
    };
    // B removes b2. A, not having seen that, notes it and then folds it into
    // b1; C, having seen neither, notes b2 after both.
    commit_events_inner(
        &mut b,
        &[ev_on(
            "device-b",
            "b-remove",
            2_000,
            "book.removed",
            serde_json::json!({ "bookId": "b2" }),
        )],
    )
    .unwrap();
    commit_events_inner(
        &mut a,
        &[
            note("device-a", "n-before", 2_500),
            ev_on(
                "device-a",
                "a-merge",
                3_000,
                "book.merged",
                serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
            ),
        ],
    )
    .unwrap();
    commit_events_inner(&mut c, &[note("device-c", "n-after", 3_500)]).unwrap();
    exchange(&mut a, &mut b);
    exchange(&mut a, &mut c);
    exchange(&mut b, &mut c);
    for conn in [&a, &b, &c] {
        assert_eq!(
            scalar::<String>(conn, "SELECT group_concat(id) FROM books"),
            "b1"
        );
        // Both notes were written for b2 after its removal: neither lands,
        // whichever side of the merge it falls on.
        assert_eq!(scalar::<i64>(conn, "SELECT COUNT(*) FROM annotations"), 0);
        assert_eq!(scalar::<i64>(conn, "SELECT COUNT(*) FROM book_aliases"), 0);
    }
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
    assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut c));
}

#[test]
fn removing_a_copy_another_device_merged_away_leaves_the_kept_book() {
    // Device A folds b2 into b1; device B, not having seen that, removes its
    // b2. Whichever the log orders first, b1 stays with everything on it.
    for removal_wall in [3_000, 1_500] {
        let mut a = migrated_conn();
        let mut b = migrated_conn();
        let shared = [
            imported("e1", 1_000, "b1", "Dune"),
            imported("e2", 1_100, "b2", "Dune"),
            ev(
                "e3",
                1_200,
                "note.created",
                serde_json::json!({ "noteId": "on-keeper", "bookId": "b1", "body": "x" }),
            ),
        ];
        commit_events_inner(&mut a, &shared).unwrap();
        apply_remote_events_inner(&mut b, &shared).unwrap();
        commit_events_inner(
            &mut a,
            &[ev_on(
                "device-a",
                "a-merge",
                2_000,
                "book.merged",
                serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
            )],
        )
        .unwrap();
        commit_events_inner(
            &mut b,
            &[ev_on(
                "device-b",
                "b-remove",
                removal_wall,
                "book.removed",
                serde_json::json!({ "bookId": "b2" }),
            )],
        )
        .unwrap();
        exchange(&mut a, &mut b);
        for conn in [&a, &b] {
            assert_eq!(
                scalar::<String>(conn, "SELECT group_concat(id) FROM books"),
                "b1",
                "removal at {removal_wall}"
            );
            assert_eq!(
                scalar::<String>(
                    conn,
                    "SELECT book_id FROM annotations WHERE id = 'on-keeper'"
                ),
                "b1"
            );
        }
        assert_eq!(projection_snapshots(&mut a), projection_snapshots(&mut b));
        // A rebuild from the log reaches the same state.
        let live = projection_snapshots(&mut a);
        events::rebuild_projections_inner(&mut a).unwrap();
        assert_eq!(projection_snapshots(&mut a), live);
    }
}

#[test]
fn v77_rebuilds_projections_that_show_the_outcomes_of_the_earlier_rules() {
    use super::events::projections_stale_conn;
    let staged = || {
        let mut conn = test_conn();
        run_migrations_up_to(&mut conn, 76).expect("stage v76");
        lend_later_columns(&mut conn);
        commit_events_inner(
            &mut conn,
            &[
                imported("e1", 1_000, "b1", "Dune"),
                ev(
                    "e2",
                    1_100,
                    "collection.created",
                    serde_json::json!({ "collectionId": "c1", "name": "Sci-fi" }),
                ),
                ev(
                    "e3",
                    1_200,
                    "book.addedToCollection",
                    serde_json::json!({ "bookId": "b1", "collectionId": "c1" }),
                ),
            ],
        )
        .unwrap();
        conn
    };
    // A store the earlier rules left as these rules would: nothing to redo.
    let mut clean = staged();
    run_migrations(&mut clean).unwrap();
    assert!(!projections_stale_conn(&clean).unwrap());
    // One whose log merges a duplicate into a copy removed before it.
    let mut merged_late = staged();
    commit_events_inner(
        &mut merged_late,
        &[
            imported("e4", 1_300, "b2", "Dune"),
            ev(
                "e5",
                1_400,
                "book.removed",
                serde_json::json!({ "bookId": "b1" }),
            ),
            ev(
                "e6",
                1_500,
                "book.merged",
                serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
            ),
        ],
    )
    .unwrap();
    run_migrations(&mut merged_late).unwrap();
    assert!(projections_stale_conn(&merged_late).unwrap());
    // One whose log removes a copy after the merge that folded it away: the
    // earlier rule sent the removal on to the keeper and removed it.
    let mut removed_late = staged();
    commit_events_inner(
        &mut removed_late,
        &[
            imported("e4", 1_300, "b2", "Dune"),
            ev(
                "e5",
                1_400,
                "book.merged",
                serde_json::json!({ "keepId": "b1", "mergedId": "b2" }),
            ),
            ev(
                "e6",
                1_500,
                "book.removed",
                serde_json::json!({ "bookId": "b2" }),
            ),
        ],
    )
    .unwrap();
    removed_late
        .execute_batch("DELETE FROM books WHERE id = 'b1'")
        .unwrap();
    run_migrations(&mut removed_late).unwrap();
    assert!(projections_stale_conn(&removed_late).unwrap());
    events::rebuild_projections_inner(&mut removed_late).unwrap();
    assert_eq!(
        scalar::<String>(&removed_late, "SELECT group_concat(id) FROM books"),
        "b1",
        "the rebuild restores the keeper"
    );
    // One they left with a book on a removed shelf and a removed book's tag.
    let mut outdated = staged();
    outdated
        .execute_batch(
            "UPDATE books SET collection_id = 'gone' WHERE id = 'b1';
             INSERT INTO book_tags (book_id, tag_key, name) VALUES ('removed', 'desert', 'Desert');",
        )
        .unwrap();
    run_migrations(&mut outdated).unwrap();
    assert!(
        projections_stale_conn(&outdated).unwrap(),
        "the upgrade asks for a replay"
    );
    events::rebuild_projections_inner(&mut outdated).unwrap();
    assert_eq!(
        scalar::<Option<String>>(&outdated, "SELECT collection_id FROM books WHERE id = 'b1'"),
        Some("c1".into())
    );
    assert_eq!(
        scalar::<i64>(&outdated, "SELECT COUNT(*) FROM book_tags"),
        0
    );
}
