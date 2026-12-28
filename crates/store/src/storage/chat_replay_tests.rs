//! What the chat shows survives every replay of the projections.
//!
//! The log records a conversation's facts (which messages exist, their role,
//! content and attachments). The rest of what the chat shows is this device's
//! presentation on those rows (`DIFF_SPECS` local columns and rows): the
//! assistant's rendered parts (tool calls with their outcomes, reasoning,
//! citations), the display order, the failed-turn stubs with their codes, and
//! the conversation's activity time. A replay rebuilds the rows from the log;
//! each path that replaces the projections — a rebuild, a replay left for the
//! next boot, a merge replayed from a checkpoint, a bootstrap from another
//! device's checkpoint and the backfill behind it — must put this device's
//! presentation back on the rows the log still has, and only on those.
use super::*;
use chat::{
    ai_chat_commit_inner, ai_chat_list_inner, ai_chat_load_inner, AiMessage, AiMessagePresentation,
};
use serde_json::{json, Value};

/// 2026-01-01T00:00:00Z.
const START: i64 = 1_767_225_600_000;
const BOOK_CHAT: &str = "b1";

/// A finished turn: two tool calls (one done, one the turn stopped before it
/// finished), the reasoning, and the answer.
const ANSWER_PARTS: &str = r#"[{"type":"tool","id":"call-1","tool":"search_book","detail":"gate","state":"done","output":"3 passages"},{"type":"tool","id":"call-2","tool":"open_chapter","detail":"ch. 4","state":"interrupted"},{"type":"thinking","text":"The gate recurs at each threshold."},{"type":"text","text":"It marks the threshold."}]"#;
/// The same turn as an earlier save showed it, before its calls settled.
const ANSWER_PARTS_EARLIER: &str =
    r#"[{"type":"tool","id":"call-1","tool":"search_book","detail":"gate","state":"running"}]"#;
/// A turn whose tool call failed with a code the chat renders.
const RETRY_PARTS: &str = r#"[{"type":"tool","id":"call-3","tool":"search_web","state":"error","errorCode":"tool/network"},{"type":"text","text":"The river is the passage of time."}]"#;

fn at(offset: i64) -> String {
    apply::iso_from_millis(START + offset)
}

fn event(id: &str, offset: i64, device: &str, kind: &str, payload: Value) -> EventRow {
    let mut row = ev(id, START + offset, kind, payload);
    row.hlc.device_id = device.into();
    row
}

fn started(id: &str, offset: i64, device: &str, conversation: &str) -> EventRow {
    event(
        id,
        offset,
        device,
        "aiConversation.started",
        json!({ "conversationId": conversation }),
    )
}

fn said(
    id: &str,
    offset: i64,
    device: &str,
    conversation: &str,
    message: (&str, &str, i64, &str),
) -> EventRow {
    let (message, role, seq, content) = message;
    event(
        id,
        offset,
        device,
        "aiMessage.appended",
        json!({ "messageId": message, "conversationId": conversation, "role": role, "seq": seq, "content": content }),
    )
}

fn shown(id: &str, seq: i64, parts: Option<&str>) -> AiMessagePresentation {
    AiMessagePresentation {
        id: id.into(),
        seq,
        parts_json: parts.map(Into::into),
    }
}

fn failed(conversation: &str, id: &str, seq: i64, offset: i64) -> AiMessage {
    AiMessage {
        id: id.into(),
        conversation_id: conversation.into(),
        role: "assistant".into(),
        seq,
        content: String::new(),
        created_at: at(offset),
        attachments_json: None,
        parts_json: None,
        error: Some("The model provider timed out.".into()),
        error_code: Some("ai/timeout".into()),
        chapter_href: None,
        question_id: None,
    }
}

fn save(
    conn: &mut Connection,
    conversation: &str,
    events: &[EventRow],
    presentation: &[AiMessagePresentation],
    stubs: &[AiMessage],
) {
    ai_chat_commit_inner(conn, conversation, events, presentation, stubs).unwrap();
}

/// A question, an answer with its tool calls, a second question whose turn
/// failed: what the chat of `conversation` shows on `device`, saved the way
/// the conversation store saves it.
fn conversation(conn: &mut Connection, device: &str, conversation: &str, offset: i64) {
    let id = |n: u8| format!("{conversation}-{device}-e{n}");
    let message = |n: &str| format!("{conversation}-{n}");
    let (u1, a1, u2, s1) = (message("u1"), message("a1"), message("u2"), message("s1"));
    save(
        conn,
        conversation,
        &[
            started(&id(1), offset, device, conversation),
            said(
                &id(2),
                offset + 1,
                device,
                conversation,
                (&u1, "user", 0, "What does the gate stand for?"),
            ),
        ],
        &[shown(&u1, 0, None)],
        &[],
    );
    save(
        conn,
        conversation,
        &[said(
            &id(3),
            offset + 2,
            device,
            conversation,
            (&a1, "assistant", 1, "It marks the threshold."),
        )],
        &[shown(&u1, 0, None), shown(&a1, 1, Some(ANSWER_PARTS))],
        &[],
    );
    save(
        conn,
        conversation,
        &[said(
            &id(4),
            offset + 3,
            device,
            conversation,
            (&u2, "user", 2, "And the river?"),
        )],
        &[
            shown(&u1, 0, None),
            shown(&a1, 1, Some(ANSWER_PARTS)),
            shown(&u2, 2, None),
        ],
        &[failed(conversation, &s1, 3, offset + 4)],
    );
}

/// What the chat reads: each conversation's transcript (`ai_chat_load`) and
/// the thread list with its activity order (`ai_chat_list`).
fn chat_view(conn: &Connection) -> Value {
    let ids: Vec<String> = conn
        .prepare("SELECT DISTINCT conversation_id FROM ai_messages ORDER BY 1")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let transcripts: serde_json::Map<String, Value> = ids
        .into_iter()
        .map(|id| {
            let rows = ai_chat_load_inner(conn, &id).unwrap();
            (id, serde_json::to_value(rows).unwrap())
        })
        .collect();
    json!({
        "transcripts": transcripts,
        "list": serde_json::to_value(ai_chat_list_inner(conn).unwrap()).unwrap(),
    })
}

fn transcript(conn: &Connection, conversation: &str) -> Value {
    serde_json::to_value(ai_chat_load_inner(conn, conversation).unwrap()).unwrap()
}

/// The live projections still equal a replay of the log (local state aside).
fn assert_consistent(conn: &mut Connection) {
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
            "{} drifted from a replay of the log",
            spec.table
        );
    }
    tx.rollback().unwrap();
}

fn log_of(conn: &mut Connection) -> Vec<EventRow> {
    let tx = conn.transaction().unwrap();
    let mut out = Vec::new();
    for_each_event_after(&tx, None, |ev| {
        out.push(ev.clone());
        Ok(())
    })
    .unwrap();
    tx.rollback().unwrap();
    out
}

/// Values this device holds for a replay still to come (`local_layer.rs`).
fn held(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM projection_local_layer", [], |r| {
        r.get(0)
    })
    .unwrap()
}

fn imported_by(id: &str, offset: i64, device: &str, book: &str) -> EventRow {
    let mut row = imported(id, START + offset, book, "Siddhartha");
    row.hlc.device_id = device.into();
    row
}

#[test]
fn a_rebuild_keeps_what_the_chat_shows() {
    let mut conn = migrated_conn();
    conversation(&mut conn, "device-a", BOOK_CHAT, 0);
    let before = chat_view(&conn);
    assert_eq!(
        before["transcripts"][BOOK_CHAT][1]["partsJson"], ANSWER_PARTS,
        "the scenario shows the answer's tool calls"
    );
    rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(chat_view(&conn), before);
    assert_eq!(held(&conn), 0, "a settled replay holds nothing back");
    assert_consistent(&mut conn);
}

#[test]
fn a_replay_left_for_the_next_boot_keeps_what_the_chat_shows() {
    // Migrations (v53/v54, v65–v67, v77) and an interrupted staged merge mark
    // the projections stale; the boot's finalize replays them from empty
    // when no checkpoint of this schema is left.
    let (mut conn, dir) = conn_with_dir();
    conversation(&mut conn, "device-a", BOOK_CHAT, 0);
    let before = chat_view(&conn);
    set_projections_stale_conn(&conn, true).unwrap();
    let report = super::super::events::finalize_staged_events_inner(&mut conn, &dir)
        .unwrap()
        .expect("the stale projections are replayed");
    assert_eq!(report.checkpoint, None, "from an empty base");
    assert_eq!(chat_view(&conn), before);
    assert_consistent(&mut conn);
}

#[test]
fn a_merge_replayed_from_a_checkpoint_shows_this_devices_latest_presentation() {
    let (mut conn, dir) = conn_with_dir();
    let device = "device-a";
    save(
        &mut conn,
        BOOK_CHAT,
        &[
            started("e1", 0, device, BOOK_CHAT),
            said(
                "e2",
                1,
                device,
                BOOK_CHAT,
                ("u1", "user", 0, "What does the gate stand for?"),
            ),
            said(
                "e3",
                2,
                device,
                BOOK_CHAT,
                ("a1", "assistant", 1, "It marks the threshold."),
            ),
            said(
                "e4",
                3,
                device,
                BOOK_CHAT,
                ("u2", "user", 2, "And the river?"),
            ),
        ],
        &[
            shown("u1", 0, None),
            shown("a1", 1, Some(ANSWER_PARTS_EARLIER)),
            shown("u2", 2, None),
        ],
        &[failed(BOOK_CHAT, "s1", 3, 4)],
    );
    // The checkpoint holds the presentation as it was then.
    create_checkpoint(&mut conn, &dir, "local", None).unwrap();
    // The retry succeeds: the stub goes, the answer settles, a new turn lands.
    save(
        &mut conn,
        BOOK_CHAT,
        &[said(
            "e5",
            20,
            device,
            BOOK_CHAT,
            ("a2", "assistant", 3, "The river is the passage of time."),
        )],
        &[
            shown("u1", 0, None),
            shown("a1", 1, Some(ANSWER_PARTS)),
            shown("u2", 2, None),
            shown("a2", 3, Some(RETRY_PARTS)),
        ],
        &[],
    );
    let before = chat_view(&conn);
    // A peer's event sorts between the checkpoint and the newest local one:
    // the merge restores the checkpoint and replays the tail.
    let report = super::super::events::apply_remote_events_inner(
        &mut conn,
        &dir,
        &[imported_by("r1", 10, "device-b", "bk")],
        None,
    )
    .unwrap();
    assert!(report.replayed, "the merge replayed");
    assert_eq!(
        list_checkpoints(&conn).unwrap().len(),
        1,
        "from the checkpoint, which stays valid"
    );
    assert_eq!(chat_view(&conn), before);
    assert_consistent(&mut conn);
}

#[test]
fn what_the_log_removes_takes_its_presentation_along() {
    let mut conn = migrated_conn();
    conversation(&mut conn, "device-a", BOOK_CHAT, 0);
    conversation(&mut conn, "device-a", "thread-2", 100);
    // A later local write, so the peer's events below merge out of order.
    commit_events_inner(
        &mut conn,
        &[event(
            "late",
            1_000,
            "device-a",
            "book.imported",
            imported("x", 0, "bk", "Siddhartha").payload,
        )],
    )
    .unwrap();
    let before = chat_view(&conn);
    let report = apply_remote_events_inner(
        &mut conn,
        &[
            // Another device cleared the book chat after its failed turn …
            event(
                "clear",
                50,
                "device-b",
                "aiConversation.cleared",
                json!({ "conversationId": BOOK_CHAT }),
            ),
            // … and removed the answer from the thread.
            event(
                "remove",
                150,
                "device-b",
                "aiMessage.removed",
                json!({ "messageId": "thread-2-a1", "conversationId": "thread-2" }),
            ),
        ],
    )
    .unwrap();
    assert!(report.replayed);
    // The cleared conversation shows nothing, its stub included, and leaves
    // the thread list.
    assert_eq!(transcript(&conn, BOOK_CHAT), json!([]));
    let list = serde_json::to_value(ai_chat_list_inner(&conn).unwrap()).unwrap();
    assert_eq!(
        list.as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["thread-2"]
    );
    // The thread keeps every presentation but the removed answer's; its
    // failed turn still follows the question it answered.
    let mut expected = before["transcripts"]["thread-2"].clone();
    expected
        .as_array_mut()
        .unwrap()
        .retain(|m| m["id"] != "thread-2-a1");
    assert_eq!(transcript(&conn, "thread-2"), expected);
    assert_consistent(&mut conn);
}

#[test]
fn a_peer_message_merged_by_a_replay_still_moves_the_conversation_up() {
    let mut conn = migrated_conn();
    conversation(&mut conn, "device-a", BOOK_CHAT, 0);
    commit_events_inner(
        &mut conn,
        &[event(
            "late",
            1_000,
            "device-a",
            "book.imported",
            imported("x", 0, "bk", "Siddhartha").payload,
        )],
    )
    .unwrap();
    // This device last touched the thread before the peer's message.
    conn.execute(
        "UPDATE ai_conversations SET updated_at = ?1 WHERE id = ?2",
        params![at(5), BOOK_CHAT],
    )
    .unwrap();
    apply_remote_events_inner(
        &mut conn,
        &[said(
            "peer",
            500,
            "device-b",
            BOOK_CHAT,
            ("p1", "user", 4, "One more thing."),
        )],
    )
    .unwrap();
    let list = ai_chat_list_inner(&conn).unwrap();
    assert_eq!(list[0].updated_at, at(500), "the later activity stands");
    // While this device's own later activity is not moved back by a replay.
    conn.execute(
        "UPDATE ai_conversations SET updated_at = ?1 WHERE id = ?2",
        params![at(900), BOOK_CHAT],
    )
    .unwrap();
    rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(ai_chat_list_inner(&conn).unwrap()[0].updated_at, at(900));
}

/// Device A's account history, published as the checkpoint a new device
/// bootstraps from; returns its log and the snapshot.
fn published_by_a() -> (Vec<EventRow>, String, Vec<u8>) {
    let (mut a, dir_a) = conn_with_dir();
    sync_adopt_account_inner(&mut a, "acc").unwrap();
    commit_events_inner(&mut a, &[imported_by("a-book", 0, "device-a", "bk")]).unwrap();
    conversation(&mut a, "device-a", "thread-a", 10);
    let log = log_of(&mut a);
    let pushed: Vec<(String, i64)> = log
        .iter()
        .enumerate()
        .map(|(i, ev)| (ev.id.clone(), i as i64 + 1))
        .collect();
    sync_mark_events_pushed_inner(&mut a, &pushed).unwrap();
    sync_cursor_set_inner(
        &a,
        &SyncCursor {
            feed_name: "events".into(),
            remote_cursor: Some(log.len().to_string()),
            hlc: None,
        },
    )
    .unwrap();
    let published = create_publish_checkpoint(&mut a, &dir_a).unwrap();
    let bytes = get_blob_inner(&a, &dir_a, &published.blob_key).unwrap();
    (log, published.blob_key, bytes)
}

#[test]
fn a_bootstrap_keeps_this_devices_chats_and_takes_no_error_stub_of_the_publisher() {
    let (_, key, bytes) = published_by_a();
    // B chatted before connecting; its events sort after A's frontier.
    let (mut b, dir_b) = conn_with_dir();
    conversation(&mut b, "device-b", "thread-b", 1_000);
    let mine = transcript(&b, "thread-b");
    put_blob_inner(&b, &dir_b, &key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut b, &dir_b, &key).unwrap();
    assert!(!projections_stale_conn(&b).unwrap());
    assert_eq!(transcript(&b, "thread-b"), mine);
    // A's conversation arrives with its facts; A's failed turn was A's own.
    let theirs = transcript(&b, "thread-a");
    let ids: Vec<&str> = theirs
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["thread-a-u1", "thread-a-a1", "thread-a-u2"]);
}

#[test]
fn a_bootstrap_behind_the_frontier_keeps_the_chat_until_the_backfill_replays_it() {
    let (log, key, bytes) = published_by_a();
    // B chatted before connecting, but its clock sorts that before A's
    // frontier: the checkpoint is invalidated and B's projections wait,
    // stale, for the backfill.
    let (mut b, dir_b) = conn_with_dir();
    conversation(&mut b, "device-b", "thread-b", 5);
    let mine = transcript(&b, "thread-b");
    put_blob_inner(&b, &dir_b, &key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut b, &dir_b, &key).unwrap();
    assert!(projections_stale_conn(&b).unwrap());
    assert_eq!(
        transcript(&b, "thread-b"),
        json!([]),
        "hidden until the backfill"
    );
    assert!(held(&b) > 0, "its presentation waits for it");
    let seqs: Vec<i64> = (1..=log.len() as i64).collect();
    let report = backfill_remote_events(&mut b, &dir_b, &log, &seqs).unwrap();
    assert!(report.complete && report.replayed);
    assert_eq!(transcript(&b, "thread-b"), mine);
    assert_eq!(held(&b), 0);
    assert_eq!(
        transcript(&b, "thread-a")
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m.get("error").is_some())
            .count(),
        0,
        "no failed turn of the publisher"
    );
    assert_consistent(&mut b);
}

#[test]
fn a_save_while_the_chat_waits_for_the_backfill_states_its_failed_turns() {
    let (log, key, bytes) = published_by_a();
    let (mut b, dir_b) = conn_with_dir();
    conversation(&mut b, "device-b", "thread-b", 5);
    put_blob_inner(&b, &dir_b, &key, None, &bytes).unwrap();
    restore_bootstrap_checkpoint(&mut b, &dir_b, &key).unwrap();
    assert!(projections_stale_conn(&b).unwrap());
    // The open chat retries its failed turn, which now succeeds: the save
    // carries no failed turn any more.
    save(
        &mut b,
        "thread-b",
        &[said(
            "thread-b-retry",
            2_000,
            "device-b",
            "thread-b",
            (
                "thread-b-a2",
                "assistant",
                3,
                "The river is the passage of time.",
            ),
        )],
        &[
            shown("thread-b-u1", 0, None),
            shown("thread-b-a1", 1, Some(ANSWER_PARTS)),
            shown("thread-b-u2", 2, None),
            shown("thread-b-a2", 3, Some(RETRY_PARTS)),
        ],
        &[],
    );
    let seqs: Vec<i64> = (1..=log.len() as i64).collect();
    backfill_remote_events(&mut b, &dir_b, &log, &seqs).unwrap();
    let shown: Vec<(String, Option<String>)> = ai_chat_load_inner(&b, "thread-b")
        .unwrap()
        .into_iter()
        .map(|m| (m.id, m.parts_json))
        .collect();
    assert_eq!(
        shown,
        vec![
            ("thread-b-u1".into(), None),
            ("thread-b-a1".into(), Some(ANSWER_PARTS.into())),
            ("thread-b-u2".into(), None),
            ("thread-b-a2".into(), Some(RETRY_PARTS.into())),
        ],
        "the retried turn replaced the failed one"
    );
    assert_eq!(held(&b), 0);
}
