//! `ai_chat_commit`: a conversation save appends its events and writes the
//! presentation-only columns in ONE transaction, and never writes an
//! event-owned column outside `apply_event`.
use super::*;
use chat::{ai_chat_commit_inner, ai_chat_restore_inner, AiMessage, AiMessagePresentation};
use events::projections_stale_conn;
use serde_json::json;

const CONVERSATION: &str = "b1";

fn appended(id: &str, wall: i64, message: &str, role: &str, seq: i64, content: &str) -> EventRow {
    ev(
        id,
        wall,
        "aiMessage.appended",
        json!({ "messageId": message, "conversationId": CONVERSATION, "role": role, "seq": seq, "content": content }),
    )
}

fn started(id: &str, wall: i64) -> EventRow {
    ev(
        id,
        wall,
        "aiConversation.started",
        json!({ "conversationId": CONVERSATION, "bookId": CONVERSATION }),
    )
}

fn shown(id: &str, seq: i64, parts: Option<&str>) -> AiMessagePresentation {
    AiMessagePresentation {
        id: id.into(),
        seq,
        parts_json: parts.map(Into::into),
    }
}

fn stub(id: &str, seq: i64, error: &str) -> AiMessage {
    AiMessage {
        id: id.into(),
        conversation_id: CONVERSATION.into(),
        role: "assistant".into(),
        seq,
        content: String::new(),
        created_at: format!("2026-09-27T00:00:0{seq}Z"),
        attachments_json: None,
        parts_json: None,
        error: Some(error.into()),
        error_code: None,
        chapter_href: None,
        question_id: None,
    }
}

/// (id, role, content, seq, parts_json, error) in display order.
type Row = (String, String, String, i64, Option<String>, Option<String>);
fn rows(conn: &Connection) -> Vec<Row> {
    let mut stmt = conn
        .prepare(
            "SELECT id, role, content, seq, parts_json, error FROM ai_messages
             WHERE conversation_id = ?1 ORDER BY seq, created_at, id",
        )
        .unwrap();
    let out = stmt
        .query_map([CONVERSATION], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    out
}

fn event_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM domain_events", [], |row| row.get(0))
        .unwrap()
}

fn assert_replay_matches_live(conn: &mut Connection) {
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
            "table {} drifted",
            spec.table
        );
    }
    tx.rollback().unwrap();
}

/// A first exchange: the user's turn and the assistant's, each with its event.
fn first_exchange(conn: &mut Connection) {
    ai_chat_commit_inner(
        conn,
        CONVERSATION,
        &[
            started("e1", 1_000),
            appended("e2", 1_001, "u1", "user", 0, "question"),
        ],
        &[shown("u1", 0, None)],
        &[],
    )
    .unwrap();
    ai_chat_commit_inner(
        conn,
        CONVERSATION,
        &[appended("e3", 1_002, "a1", "assistant", 1, "answer")],
        &[
            shown("u1", 0, None),
            shown("a1", 1, Some(r#"[{"type":"text","text":"answer"}]"#)),
        ],
        &[],
    )
    .unwrap();
}

#[test]
fn a_save_lands_its_events_and_presentation_together_and_replays_consistently() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    assert_eq!(event_count(&conn), 3);
    assert_eq!(
        rows(&conn),
        vec![
            ("u1".into(), "user".into(), "question".into(), 0, None, None),
            (
                "a1".into(),
                "assistant".into(),
                "answer".into(),
                1,
                Some(r#"[{"type":"text","text":"answer"}]"#.into()),
                None
            ),
        ]
    );
    assert_replay_matches_live(&mut conn);
}

#[test]
fn presentation_writes_never_touch_event_owned_columns_or_resurrect_removed_rows() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    // Rewrite the event-owned columns behind the log's back, so a save that
    // rewrote them from its own payload would be visible.
    let before: (String, String, Option<String>) = conn
        .query_row(
            "SELECT content, created_at, attachments_json FROM ai_messages WHERE id='a1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    // A peer removed the user's turn; this webview has not reloaded yet.
    apply_remote_events_inner(
        &mut conn,
        &[ev_on(
            "device-b",
            "r1",
            2_000,
            "aiMessage.removed",
            json!({ "messageId": "u1", "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    // A presentation-only save (no new facts) from the stale view, plus an
    // error stub that collides with an event-backed id.
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[],
        &[
            shown("u1", 0, Some("[]")),
            shown("a1", 4, Some(r#"[{"type":"text","text":"re-rendered"}]"#)),
        ],
        &[stub("a1", 5, "collision"), stub("err", 6, "network reset")],
    )
    .unwrap();
    let after: (String, String, Option<String>) = conn
        .query_row(
            "SELECT content, created_at, attachments_json FROM ai_messages WHERE id='a1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(after, before, "event-owned columns are untouched");
    assert_eq!(
        rows(&conn),
        vec![
            (
                "a1".into(),
                "assistant".into(),
                "answer".into(),
                4,
                Some(r#"[{"type":"text","text":"re-rendered"}]"#.into()),
                None
            ),
            (
                "err".into(),
                "assistant".into(),
                String::new(),
                6,
                None,
                Some("network reset".into())
            ),
        ],
        "the removed turn stays removed; the stub never overwrote the event-backed row"
    );
    assert_eq!(
        event_count(&conn),
        4,
        "a presentation-only save appends nothing"
    );
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_failure_mid_save_leaves_neither_events_nor_presentation_behind() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[],
        &[shown("u1", 0, None), shown("a1", 1, None)],
        &[stub("err", 2, "boom")],
    )
    .unwrap();
    let rows_before = rows(&conn);
    let events_before = event_count(&conn);
    // Fail AFTER the events were appended and applied and the stub sweep ran:
    // the presentation update is the last step before commit.
    conn.execute_batch(
        "CREATE TRIGGER fail_presentation BEFORE UPDATE OF parts_json ON ai_messages
         BEGIN SELECT RAISE(ABORT, 'presentation write failed'); END;",
    )
    .unwrap();
    let result = ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[appended("e4", 1_003, "u2", "user", 2, "follow-up")],
        &[
            shown("u1", 0, None),
            shown("a1", 1, None),
            shown("u2", 2, None),
        ],
        &[],
    );
    let error = result.expect_err("the presentation step must fail");
    assert!(
        error.message.contains("presentation write failed"),
        "failed where intended: {}",
        error.message
    );
    assert_eq!(
        event_count(&conn),
        events_before,
        "the event append rolled back"
    );
    assert_eq!(
        rows(&conn),
        rows_before,
        "no projection change survived, including the stub sweep"
    );
}

#[test]
fn a_malformed_batch_is_rejected_before_anything_is_written() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let rows_before = rows(&conn);
    let events_before = event_count(&conn);
    let other = ev(
        "x1",
        1_010,
        "aiMessage.appended",
        json!({ "messageId": "m", "conversationId": "other", "role": "user", "seq": 0, "content": "c" }),
    );
    let foreign = ev(
        "x2",
        1_011,
        "book.starred",
        json!({ "bookId": CONVERSATION, "starred": true }),
    );
    let clear = ev(
        "x3",
        1_012,
        "aiConversation.cleared",
        json!({ "conversationId": CONVERSATION }),
    );
    let mut factless = stub("fact", 2, "x");
    factless.error = None;
    let mut elsewhere = stub("elsewhere", 2, "x");
    elsewhere.conversation_id = "other".into();
    for (events, stubs) in [
        (
            vec![appended("x0", 1_009, "u2", "user", 2, "ok"), other],
            vec![],
        ),
        (vec![foreign], vec![]),
        (vec![clear], vec![]),
        (vec![], vec![factless]),
        (vec![], vec![elsewhere]),
    ] {
        assert!(ai_chat_commit_inner(&mut conn, CONVERSATION, &events, &[], &stubs).is_err());
        assert_eq!(event_count(&conn), events_before);
        assert_eq!(rows(&conn), rows_before);
    }
}

#[test]
fn a_stale_save_neither_deletes_merged_peer_messages_nor_keeps_dead_error_stubs() {
    let mut conn = migrated_conn();
    // Local save: one event-backed message plus a device-local error stub.
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[
            started("e1", 1_000),
            appended("e2", 1_001, "m-a1", "user", 0, "local"),
        ],
        &[shown("m-a1", 0, None)],
        &[stub("m-err", 1, "boom")],
    )
    .unwrap();
    // A peer message merges in underneath the mounted conversation.
    apply_remote_events_inner(
        &mut conn,
        &[ev_on("device-b", "r1", 2_000, "aiMessage.appended",
            json!({ "messageId": "m-b1", "conversationId": CONVERSATION, "role": "user", "seq": 0, "content": "peer" }))],
    )
    .unwrap();
    // Stale save after a retry replaced the stub: only this webview's view.
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[appended("e3", 2_001, "m-a2", "assistant", 1, "retried")],
        &[shown("m-a1", 0, None), shown("m-a2", 1, None)],
        &[],
    )
    .unwrap();
    let mut survivors: Vec<String> = rows(&conn).into_iter().map(|row| row.0).collect();
    survivors.sort();
    assert_eq!(survivors, vec!["m-a1", "m-a2", "m-b1"]);
    assert_replay_matches_live(&mut conn);
}

#[test]
fn an_error_stub_keeps_its_failure_code_for_the_chat_to_read_back() {
    let mut conn = migrated_conn();
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[
            started("e1", 1_000),
            appended("e2", 1_001, "u1", "user", 0, "question"),
        ],
        &[shown("u1", 0, None)],
        &[AiMessage {
            error_code: Some("ai/auth".into()),
            chapter_href: None,
            ..stub("m-err", 1, "401 invalid x-api-key")
        }],
    )
    .unwrap();
    let read: Vec<AiMessage> = conn
        .prepare("SELECT * FROM ai_messages WHERE conversation_id = ?1 ORDER BY seq")
        .unwrap()
        .query_map([CONVERSATION], chat::row_to_ai_message)
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(read.len(), 2);
    assert_eq!(read[0].error_code, None);
    assert_eq!(read[1].error.as_deref(), Some("401 invalid x-api-key"));
    assert_eq!(read[1].error_code.as_deref(), Some("ai/auth"));
    // Device-local like the stub itself: the log replays without it.
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_message_after_a_clear_reactivates_the_conversation_in_the_log_itself() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(
        &mut conn,
        &[ev(
            "c1",
            1_010,
            "aiConversation.cleared",
            json!({ "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    let cleared: Option<String> = conn
        .query_row(
            "SELECT cleared_at FROM ai_conversations WHERE id=?1",
            [CONVERSATION],
            |r| r.get(0),
        )
        .unwrap();
    assert!(cleared.is_some());
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[appended("e5", 1_020, "u9", "user", 0, "again")],
        &[shown("u9", 0, None)],
        &[],
    )
    .unwrap();
    let cleared: Option<String> = conn
        .query_row(
            "SELECT cleared_at FROM ai_conversations WHERE id=?1",
            [CONVERSATION],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cleared, None);
    assert_replay_matches_live(&mut conn);
}

fn titled(id: &str, wall: i64, title: &str, message: &str) -> EventRow {
    ev(
        id,
        wall,
        "aiConversation.titled",
        json!({ "conversationId": CONVERSATION, "title": title, "messageId": message }),
    )
}

/// (title, updated_at) of the conversation row.
fn title_and_activity(conn: &Connection) -> (Option<String>, String) {
    conn.query_row(
        "SELECT title, updated_at FROM ai_conversations WHERE id=?1",
        [CONVERSATION],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .unwrap()
}

#[test]
fn a_title_names_the_thread_without_counting_as_activity_and_replays() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let (_, before) = title_and_activity(&conn);
    commit_events_inner(&mut conn, &[titled("t1", 5_000, "  The question  ", "u1")]).unwrap();
    let (title, after) = title_and_activity(&conn);
    assert_eq!(title.as_deref(), Some("The question"));
    // Naming is not activity: the list's order and date groups stay put.
    assert_eq!(after, before);
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_clear_forgets_the_title_and_a_late_title_for_the_cleared_history_names_nothing() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(&mut conn, &[titled("t1", 1_005, "Old", "u1")]).unwrap();
    commit_events_inner(
        &mut conn,
        &[ev(
            "c1",
            1_010,
            "aiConversation.cleared",
            json!({ "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    assert_eq!(title_and_activity(&conn).0, None);
    // The thread is reused, and a title computed from the cleared history lands late.
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[appended("e5", 1_020, "u9", "user", 0, "again")],
        &[shown("u9", 0, None)],
        &[],
    )
    .unwrap();
    commit_events_inner(&mut conn, &[titled("t2", 1_030, "Stale", "u1")]).unwrap();
    assert_eq!(title_and_activity(&conn).0, None);
    // A title for the new history does land.
    commit_events_inner(&mut conn, &[titled("t3", 1_040, "Again", "u9")]).unwrap();
    assert_eq!(title_and_activity(&conn).0.as_deref(), Some("Again"));
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_blank_or_overlong_title_is_rejected() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    assert!(commit_events_inner(&mut conn, &[titled("t1", 5_000, "   ", "u1")]).is_err());
    let long = "x".repeat(apply::MAX_CONVERSATION_TITLE_CHARS + 1);
    assert!(commit_events_inner(&mut conn, &[titled("t2", 5_001, &long, "u1")]).is_err());
    assert!(commit_events_inner(
        &mut conn,
        &[ev(
            "t3",
            5_002,
            "aiConversation.titled",
            json!({ "conversationId": CONVERSATION, "title": "No source" })
        )]
    )
    .is_err());
    assert_eq!(title_and_activity(&conn).0, None);
}

/// v0.6.4 and earlier committed a message's event and then replaced the
/// conversation's rows from the webview (`ai_chat_replace`: attachments in the
/// webview's key order, undefined keys left out), and cleared a conversation
/// by committing the event and stamping the row with SQLite's clock
/// (`ai_chat_clear`, a few milliseconds later). Migration v74 settles both
/// columns on the logged events, so a replay agrees with the upgraded rows.
#[test]
fn chat_rows_an_old_build_wrote_outside_the_log_settle_on_their_events_at_upgrade() {
    let mut conn = migrated_conn();
    let attachment = json!([{ "attachmentId": "x1", "kind": "selection", "text": "the gate", "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:8)" }]);
    let other = |id: &str, wall: i64, event_type: &str, payload: serde_json::Value| {
        let mut event = ev(id, wall, event_type, payload);
        event.aggregate_id = Some("b2".into());
        event
    };
    commit_events_inner(
        &mut conn,
        &[
            started("e1", 1_000),
            ev(
                "e2",
                1_001,
                "aiMessage.appended",
                json!({ "messageId": "u1", "conversationId": CONVERSATION, "role": "user", "seq": 0,
                        "content": "question", "attachments": attachment }),
            ),
            appended("e3", 1_002, "a1", "assistant", 1, "answer"),
            ev("e4", 1_010, "aiConversation.cleared", json!({ "conversationId": CONVERSATION })),
            other("e5", 1_020, "aiConversation.started", json!({ "conversationId": "b2", "bookId": "b2" })),
            other("e6", 1_021, "aiConversation.cleared", json!({ "conversationId": "b2" })),
            other(
                "e7",
                1_030,
                "aiMessage.appended",
                json!({ "messageId": "u2", "conversationId": "b2", "role": "user", "seq": 0, "content": "again",
                        "attachments": attachment }),
            ),
        ],
    )
    .unwrap();
    // The cleared conversation's rows are gone; put back what the old save
    // wrote for the later one, and the old clear's stamps.
    conn.execute_batch(
        r#"UPDATE ai_messages SET attachments_json =
              '[{"kind":"selection","text":"the gate","cfiRange":"epubcfi(/6/4!/4/2,/1:0,/1:8)"}]'
            WHERE id = 'u2';
           UPDATE ai_conversations SET cleared_at = '1970-01-01T00:00:01.013Z' WHERE id = 'b1';
           UPDATE ai_conversations SET cleared_at = '1970-01-01T00:00:01.024Z' WHERE id = 'b2';
           INSERT INTO ai_messages (id, conversation_id, role, seq, content, created_at, attachments_json, error)
            VALUES ('s1', 'b2', 'assistant', 1, '', '1970-01-01T00:00:01.031Z', '[{"kind":"local"}]', 'timed out');"#,
    )
    .unwrap();
    let column = |conn: &Connection, sql: &str| -> Option<String> {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    };

    conn.execute("DELETE FROM schema_migrations WHERE version >= 74", [])
        .unwrap();
    run_migrations(&mut conn).unwrap();

    assert_eq!(
        column(
            &conn,
            "SELECT attachments_json FROM ai_messages WHERE id = 'u2'"
        )
        .as_deref(),
        Some(
            r#"[{"cfiRange":"epubcfi(/6/4!/4/2,/1:0,/1:8)","chapterHref":null,"kind":"selection","text":"the gate"}]"#
        ),
        "the attachment as its event records it"
    );
    assert_eq!(
        column(
            &conn,
            "SELECT cleared_at FROM ai_conversations WHERE id = 'b1'"
        )
        .as_deref(),
        Some("1970-01-01T00:00:01.010Z"),
        "the clear at its event's time"
    );
    assert_eq!(
        column(
            &conn,
            "SELECT cleared_at FROM ai_conversations WHERE id = 'b2'"
        ),
        None,
        "a message after the clear reactivated the conversation"
    );
    assert_eq!(
        column(
            &conn,
            "SELECT attachments_json FROM ai_messages WHERE id = 's1'"
        )
        .as_deref(),
        Some(r#"[{"kind":"local"}]"#),
        "a device-local error stub is not the log's to settle"
    );
    assert_replay_matches_live(&mut conn);
}

// ─── A book conversation read as notes ───────────────────────────────────────

fn asked_in(id: &str, wall: i64, message: &str, seq: i64, chapter: &str) -> EventRow {
    ev(
        id,
        wall,
        "aiMessage.appended",
        json!({ "messageId": message, "conversationId": CONVERSATION, "role": "user", "seq": seq,
                "content": "what happens here?", "chapterHref": chapter }),
    )
}

fn marked(id: &str, wall: i64, mark: &str, message: &str, quote: &str) -> EventRow {
    ev(
        id,
        wall,
        "aiMessage.marked",
        json!({ "markId": mark, "conversationId": CONVERSATION, "messageId": message, "quote": quote,
                "prefix": "before ", "suffix": " after", "start": 7, "color": "yellow" }),
    )
}

fn mark_ids(conn: &Connection) -> Vec<String> {
    chat::ai_chat_marks_inner(conn, CONVERSATION)
        .unwrap()
        .into_iter()
        .map(|mark| mark.id)
        .collect()
}

fn book(id: &str, wall: i64) -> EventRow {
    imported(&format!("book-{id}"), wall, id, "A Book")
}

#[test]
fn a_question_keeps_the_chapter_it_was_asked_in_and_replays() {
    let mut conn = migrated_conn();
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[
            started("e1", 1_000),
            asked_in("e2", 1_001, "u1", 0, "ch2.xhtml"),
        ],
        &[shown("u1", 0, None)],
        &[],
    )
    .unwrap();
    let loaded = chat::ai_chat_load_inner(&conn, CONVERSATION).unwrap();
    assert_eq!(loaded[0].chapter_href.as_deref(), Some("ch2.xhtml"));
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_mark_on_an_answer_goes_with_its_message_and_with_a_clear() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(
        &mut conn,
        &[
            marked("m1", 2_000, "k1", "a1", "the answer"),
            marked("m2", 2_001, "k2", "a1", "another"),
        ],
    )
    .unwrap();
    assert_eq!(mark_ids(&conn), vec!["k1", "k2"]);
    let mark = chat::ai_chat_marks_inner(&conn, CONVERSATION)
        .unwrap()
        .remove(0);
    assert_eq!(
        (
            mark.quote.as_str(),
            mark.prefix.as_str(),
            mark.suffix.as_str(),
            mark.start
        ),
        ("the answer", "before ", " after", 7)
    );
    assert_replay_matches_live(&mut conn);

    // Unmarking takes one mark; removing the message takes the rest.
    commit_events_inner(
        &mut conn,
        &[ev(
            "m3",
            2_002,
            "aiMessage.unmarked",
            json!({ "markId": "k1", "conversationId": CONVERSATION, "messageId": "a1" }),
        )],
    )
    .unwrap();
    assert_eq!(mark_ids(&conn), vec!["k2"]);
    commit_events_inner(
        &mut conn,
        &[ev(
            "m4",
            2_003,
            "aiMessage.removed",
            json!({ "messageId": "a1", "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    assert!(mark_ids(&conn).is_empty());
    assert_replay_matches_live(&mut conn);

    // A clear takes every mark of the conversation.
    commit_events_inner(&mut conn, &[marked("m5", 2_004, "k3", "u1", "question")]).unwrap();
    assert_eq!(mark_ids(&conn), vec!["k3"]);
    commit_events_inner(
        &mut conn,
        &[ev(
            "m6",
            2_005,
            "aiConversation.cleared",
            json!({ "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    assert!(mark_ids(&conn).is_empty());
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_mark_on_a_message_that_is_gone_marks_nothing_live_or_replayed() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    // A peer removed the answer; this device's mark on it arrives after.
    commit_events_inner(
        &mut conn,
        &[
            ev(
                "r1",
                2_000,
                "aiMessage.removed",
                json!({ "messageId": "a1", "conversationId": CONVERSATION }),
            ),
            marked("m1", 2_001, "k1", "a1", "the answer"),
            marked("m2", 2_002, "k2", "nowhere", "the answer"),
        ],
    )
    .unwrap();
    assert!(mark_ids(&conn).is_empty());
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_malformed_mark_is_rejected() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let base = json!({ "markId": "k1", "conversationId": CONVERSATION, "messageId": "a1",
                       "quote": "answer", "prefix": "", "suffix": "", "start": 0, "color": "yellow" });
    for (key, value) in [
        ("quote", json!("   ")),
        ("start", json!(-1)),
        ("color", json!("purple")),
        ("style", json!("wavy")),
    ] {
        let mut payload = base.clone();
        payload[key] = value;
        assert!(
            commit_events_inner(&mut conn, &[ev("bad", 2_000, "aiMessage.marked", payload)])
                .is_err(),
            "{key} accepted"
        );
    }
    assert!(mark_ids(&conn).is_empty());
}

#[test]
fn a_marks_context_is_kept_to_the_characters_nearest_the_quote() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let long: String = "一二三四五六七八".repeat(20);
    commit_events_inner(
        &mut conn,
        &[ev(
            "m1",
            2_000,
            "aiMessage.marked",
            json!({ "markId": "k1", "conversationId": CONVERSATION, "messageId": "a1", "quote": "answer",
                    "prefix": format!("{long}前"), "suffix": format!("后{long}"), "start": 0, "color": "blue" }),
        )],
    )
    .unwrap();
    let mark = chat::ai_chat_marks_inner(&conn, CONVERSATION)
        .unwrap()
        .remove(0);
    assert_eq!(
        mark.prefix.chars().count(),
        apply::ANSWER_MARK_CONTEXT_CHARS
    );
    assert!(mark.prefix.ends_with('前'));
    assert_eq!(
        mark.suffix.chars().count(),
        apply::ANSWER_MARK_CONTEXT_CHARS
    );
    assert!(mark.suffix.starts_with('后'));
}

#[test]
fn the_notes_read_a_library_books_conversation_without_its_rendering_or_failed_turns() {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[book(CONVERSATION, 900), book("b2", 901)]).unwrap();
    first_exchange(&mut conn);
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[asked_in("e4", 1_003, "u2", 2, "ch1.xhtml")],
        &[
            shown("u1", 0, None),
            shown("a1", 1, Some(r#"[{"type":"text","text":"answer"}]"#)),
            shown("u2", 2, None),
        ],
        &[stub("x1", 3, "provider down")],
    )
    .unwrap();
    commit_events_inner(&mut conn, &[marked("m1", 2_000, "k1", "a1", "answer")]).unwrap();
    // A global thread is no book's note.
    ai_chat_commit_inner(
        &mut conn,
        "thread-1",
        &[ev(
            "g1",
            3_000,
            "aiMessage.appended",
            json!({ "messageId": "g-u1", "conversationId": "thread-1", "role": "user", "seq": 0, "content": "hi" }),
        )],
        &[shown("g-u1", 0, None)],
        &[],
    )
    .unwrap();

    let all = chat::ai_chat_book_threads_inner(&conn, None).unwrap();
    let ids: Vec<&str> = all.messages.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, vec!["u1", "a1", "u2"]);
    assert!(all.messages.iter().all(|m| m.parts_json.is_none()));
    assert_eq!(all.marks.len(), 1);
    assert!(chat::ai_chat_book_threads_inner(&conn, Some("b2"))
        .unwrap()
        .messages
        .is_empty());

    // A removed book's conversation stays in the store, but is no note.
    commit_events_inner(
        &mut conn,
        &[ev(
            "rm",
            4_000,
            "book.removed",
            json!({ "bookId": CONVERSATION }),
        )],
    )
    .unwrap();
    let after = chat::ai_chat_book_threads_inner(&conn, None).unwrap();
    assert!(after.messages.is_empty() && after.marks.is_empty());
}

#[test]
fn an_upgrade_gives_questions_the_chapters_their_logged_appends_carry() {
    let mut conn = migrated_conn();
    // An old build applied a newer device's question without its chapter.
    commit_events_inner(&mut conn, &[asked_in("e1", 1_000, "u1", 0, "ch3.xhtml")]).unwrap();
    conn.execute_batch("UPDATE ai_messages SET chapter_href = NULL;")
        .unwrap();
    conn.execute("DELETE FROM schema_migrations WHERE version >= 80", [])
        .unwrap();
    run_migrations(&mut conn).unwrap();
    let loaded = chat::ai_chat_load_inner(&conn, CONVERSATION).unwrap();
    assert_eq!(loaded[0].chapter_href.as_deref(), Some("ch3.xhtml"));
    assert_replay_matches_live(&mut conn);
}

/// The answer `id` to `question`, as a save logs it.
fn answers(event: &str, wall: i64, id: &str, question: &str, seq: i64) -> EventRow {
    ev(
        event,
        wall,
        "aiMessage.appended",
        json!({ "messageId": id, "conversationId": CONVERSATION, "role": "assistant", "seq": seq,
                "content": format!("about {question}"), "questionId": question }),
    )
}

fn transcript(conn: &Connection) -> Vec<String> {
    chat::ai_chat_load_inner(conn, CONVERSATION)
        .unwrap()
        .into_iter()
        .map(|message| message.id)
        .collect()
}

#[test]
fn two_devices_asking_at_once_keep_each_answer_with_its_question() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    // Both number what they add from the same transcript, and this device's
    // answer comes last: by `seq` and time alone it would be the other's.
    let mine = [
        asked_in("e4", 2_000, "u2", 2, "ch1.xhtml"),
        answers("e5", 2_009, "a2", "u2", 3),
    ];
    let theirs = [
        asked_in("p1", 2_001, "u3", 2, "ch2.xhtml"),
        answers("p2", 2_002, "a3", "u3", 3),
    ];
    commit_events_inner(&mut conn, &mine).unwrap();
    commit_events_inner(&mut conn, &theirs).unwrap();
    assert_eq!(transcript(&conn), ["u1", "a1", "u2", "a2", "u3", "a3"]);
    let threads = chat::ai_chat_book_threads_inner(&conn, None).unwrap();
    assert!(threads.messages.is_empty(), "no such book in the library");
    let all: Vec<String> = chat::ai_chat_load_all_inner(&conn)
        .unwrap()
        .into_iter()
        .map(|message| message.id)
        .collect();
    assert_eq!(all, transcript(&conn));
    assert_replay_matches_live(&mut conn);
}

#[test]
fn an_answer_to_a_question_deleted_elsewhere_is_no_part_of_the_transcript() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(&mut conn, &[asked_in("e4", 2_000, "u2", 2, "ch1.xhtml")]).unwrap();
    // The other device deletes the question while this one writes its answer.
    commit_events_inner(
        &mut conn,
        &[ev(
            "p1",
            2_001,
            "aiMessage.removed",
            json!({ "messageId": "u2", "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    commit_events_inner(&mut conn, &[answers("e5", 2_002, "a2", "u2", 3)]).unwrap();
    assert_eq!(transcript(&conn), ["u1", "a1"]);
    assert_replay_matches_live(&mut conn);
}

#[test]
fn an_upgrade_gives_answers_the_questions_their_logged_appends_name() {
    let mut conn = migrated_conn();
    // An old build applied a newer device's answer without its question.
    commit_events_inner(
        &mut conn,
        &[
            asked_in("e1", 1_000, "u1", 0, "ch1.xhtml"),
            answers("e2", 1_001, "a1", "u1", 1),
        ],
    )
    .unwrap();
    conn.execute_batch("ALTER TABLE ai_messages DROP COLUMN question_id;")
        .unwrap();
    conn.execute("DELETE FROM schema_migrations WHERE version >= 85", [])
        .unwrap();
    run_migrations(&mut conn).unwrap();
    let loaded = chat::ai_chat_load_inner(&conn, CONVERSATION).unwrap();
    assert_eq!(loaded[1].question_id.as_deref(), Some("u1"));
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_mark_changes_its_color_and_style_and_one_taken_back_stays_gone() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let changed = |id: &str, wall: i64, color: &str, style: &str| {
        ev(
            id,
            wall,
            "aiMessage.markChanged",
            json!({ "markId": "k1", "conversationId": CONVERSATION, "messageId": "a1",
                    "color": color, "style": style }),
        )
    };
    let look = |conn: &Connection| {
        chat::ai_chat_marks_inner(conn, CONVERSATION)
            .unwrap()
            .into_iter()
            .map(|mark| (mark.color, mark.style))
            .collect::<Vec<_>>()
    };
    // An event from before underlines carries no style: a highlight.
    commit_events_inner(&mut conn, &[marked("m1", 2_000, "k1", "a1", "answer")]).unwrap();
    assert_eq!(look(&conn), vec![("yellow".into(), "highlight".into())]);
    commit_events_inner(&mut conn, &[changed("m2", 2_001, "blue", "underline")]).unwrap();
    assert_eq!(look(&conn), vec![("blue".into(), "underline".into())]);
    assert_replay_matches_live(&mut conn);
    assert!(commit_events_inner(&mut conn, &[changed("m3", 2_002, "blue", "wavy")]).is_err());

    // A peer took the mark back; this device's change arrives after it.
    commit_events_inner(
        &mut conn,
        &[
            ev(
                "m4",
                2_003,
                "aiMessage.unmarked",
                json!({ "markId": "k1", "conversationId": CONVERSATION, "messageId": "a1" }),
            ),
            changed("m5", 2_004, "green", "highlight"),
        ],
    )
    .unwrap();
    assert!(look(&conn).is_empty());
    assert_replay_matches_live(&mut conn);
}

fn quoting(id: &str, wall: i64, message: &str, seq: i64) -> EventRow {
    ev(
        id,
        wall,
        "aiMessage.appended",
        json!({ "messageId": message, "conversationId": CONVERSATION, "role": "user", "seq": seq,
                "content": "why so?", "attachments": [
                    { "attachmentId": "q", "kind": "quote", "text": "the answer", "messageId": "a1" }] }),
    )
}

#[test]
fn a_question_keeps_the_words_of_the_reply_it_quotes() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(&mut conn, &[quoting("q1", 2_000, "u2", 2)]).unwrap();
    let loaded = chat::ai_chat_load_inner(&conn, CONVERSATION).unwrap();
    let attachments: serde_json::Value =
        serde_json::from_str(loaded[2].attachments_json.as_deref().unwrap()).unwrap();
    assert_eq!(
        attachments,
        json!([{ "kind": "quote", "text": "the answer", "messageId": "a1" }])
    );
    assert_replay_matches_live(&mut conn);
}

#[test]
fn an_upgrade_adds_the_mark_style_and_replays_what_an_older_build_could_not_apply() {
    // Nothing logged that the older build did not know: no rebuild.
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let downgrade = |conn: &Connection| {
        conn.execute_batch(
            "ALTER TABLE ai_message_marks DROP COLUMN style;
             DELETE FROM schema_migrations WHERE version >= 81;",
        )
        .unwrap();
    };
    let stale = |conn: &Connection| projections_stale_conn(conn).unwrap();
    downgrade(&conn);
    run_migrations(&mut conn).unwrap();
    assert!(!stale(&conn));

    commit_events_inner(&mut conn, &[quoting("q1", 2_000, "u2", 2)]).unwrap();
    downgrade(&conn);
    run_migrations(&mut conn).unwrap();
    assert!(stale(&conn));
}

#[test]
fn a_deleted_exchange_comes_back_with_its_marks_and_presentation_and_replays() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    commit_events_inner(&mut conn, &[marked("m1", 2_000, "k1", "a1", "the answer")]).unwrap();
    let before = rows(&conn);
    let removed = |id: &str, wall: i64, message: &str| {
        ev(
            id,
            wall,
            "aiMessage.removed",
            json!({ "messageId": message, "conversationId": CONVERSATION }),
        )
    };
    ai_chat_commit_inner(
        &mut conn,
        CONVERSATION,
        &[removed("r1", 3_000, "u1"), removed("r2", 3_001, "a1")],
        &[],
        &[],
    )
    .unwrap();
    assert!(rows(&conn).is_empty());

    ai_chat_restore_inner(
        &mut conn,
        CONVERSATION,
        &[
            started("b0", 4_000),
            appended("b1", 4_001, "u1", "user", 0, "question"),
            appended("b2", 4_002, "a1", "assistant", 1, "answer"),
            marked("b3", 4_003, "k1", "a1", "the answer"),
        ],
        &[
            shown("u1", 0, None),
            shown("a1", 1, Some(r#"[{"type":"text","text":"answer"}]"#)),
        ],
        &[],
        None,
    )
    .unwrap();
    assert_eq!(rows(&conn), before);
    assert_eq!(mark_ids(&conn), vec!["k1"]);
    assert_replay_matches_live(&mut conn);
}

#[test]
fn a_deleted_thread_comes_back_with_its_title_where_it_was_in_the_list() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let titled = |id: &str, wall: i64| {
        ev(
            id,
            wall,
            "aiConversation.titled",
            json!({ "conversationId": CONVERSATION, "title": "On tides", "messageId": "u1" }),
        )
    };
    commit_events_inner(&mut conn, &[titled("t1", 2_000)]).unwrap();
    commit_events_inner(
        &mut conn,
        &[ev(
            "c1",
            3_000,
            "aiConversation.cleared",
            json!({ "conversationId": CONVERSATION }),
        )],
    )
    .unwrap();
    assert!(chat::ai_chat_list_inner(&conn).unwrap().is_empty());

    ai_chat_restore_inner(
        &mut conn,
        CONVERSATION,
        &[
            started("b0", 4_000),
            appended("b1", 4_001, "u1", "user", 0, "question"),
            titled("b2", 4_002),
        ],
        &[shown("u1", 0, None)],
        &[stub("x1", 1, "offline")],
        Some("2026-09-27T08:00:00.000Z"),
    )
    .unwrap();
    let list = chat::ai_chat_list_inner(&conn).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].title.as_deref(), Some("On tides"));
    assert_eq!(list[0].updated_at, "2026-09-27T08:00:00.000Z");
    assert_eq!(list[0].message_count, 2);
    assert_replay_matches_live(&mut conn);
}

#[test]
fn restoring_removes_nothing_and_a_save_still_marks_nothing() {
    let mut conn = migrated_conn();
    first_exchange(&mut conn);
    let before = rows(&conn);
    let removal = ev(
        "r1",
        2_000,
        "aiMessage.removed",
        json!({ "messageId": "a1", "conversationId": CONVERSATION }),
    );
    assert!(ai_chat_restore_inner(&mut conn, CONVERSATION, &[removal], &[], &[], None).is_err());
    let mark = marked("m1", 2_001, "k1", "a1", "the answer");
    assert!(ai_chat_commit_inner(&mut conn, CONVERSATION, &[mark], &[], &[]).is_err());
    assert_eq!(rows(&conn), before);
}

#[test]
fn a_search_gives_each_conversation_once_by_the_newest_message_with_the_words() {
    let mut conn = migrated_conn();
    let said = |id: &str, at: i64, conversation: &str, seq: i64, content: &str| {
        ev(
            id,
            at,
            "aiMessage.appended",
            json!({ "messageId": id, "conversationId": conversation, "role": "user", "seq": seq, "content": content }),
        )
    };
    let events = [
        ev(
            "s1",
            1,
            "aiConversation.started",
            json!({ "conversationId": "b1", "bookId": "b1" }),
        ),
        ev(
            "s2",
            2,
            "aiConversation.started",
            json!({ "conversationId": "thread-1" }),
        ),
        said("m1", 10, "b1", 0, "Who is Zosima?"),
        said("m2", 20, "b1", 1, "What does ZOSIMA teach?"),
        said("m3", 30, "b1", 2, "Thanks."),
        said("m4", 40, "thread-1", 0, "养成习惯要多久？"),
        ev(
            "t1",
            50,
            "aiConversation.titled",
            json!({ "conversationId": "thread-1", "title": "Istanbul and habits", "messageId": "m4" }),
        ),
    ];
    commit_events_inner(&mut conn, &events).unwrap();
    let found = |query: &str| {
        chat::ai_chat_search_inner(&conn, query, 10)
            .unwrap()
            .into_iter()
            .map(|one| (one.conversation_id, one.message_id))
            .collect::<Vec<_>>()
    };
    let one = |conversation: &str, message: &str| vec![(conversation.into(), message.into())];
    assert_eq!(found("zosima"), one("b1", "m2"));
    assert_eq!(found("习惯"), one("thread-1", "m4"));
    // By its name, also with the Turkish capital.
    assert_eq!(found("İstanbul"), one("thread-1", "m4"));
    assert_eq!(found("%"), vec![]);
    assert_eq!(found("  "), vec![]);
    assert_eq!(chat::ai_chat_search_inner(&conn, "a", 1).unwrap().len(), 1);
}
