use super::*;
use serde_json::{json, Value};

fn summaries(conn: &Connection, value: &Value) {
    conn.execute("INSERT INTO app_kv(key,value_json,updated_at) VALUES('read-aware-agent-insights',?1,'now') ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", [value.to_string()]).unwrap();
}
fn thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO ai_conversations(id,created_at,updated_at) VALUES(?1,'old','old')",
        [id],
    )
    .unwrap();
}
fn seeded() -> Connection {
    let mut conn = migrated_conn();
    commit_events_inner(&mut conn, &[imported("book", 100, "b", "Book")]).unwrap();
    for id in ["b", "__global__", "thread-other"] {
        thread(&conn, id);
    }
    conn
}
fn of(conn: &Connection, which: SummaryOf<'_>) -> Option<String> {
    conversation_summary_inner(conn, which).unwrap()
}

#[test]
fn a_summary_belongs_to_one_conversation_and_the_oldest_one_keeps_its_early_name() {
    let conn = seeded();
    assert_eq!(of(&conn, SummaryOf::Book("b")), None);
    summaries(
        &conn,
        &json!({"global":"early", "book:b":"读到 😀", "global:thread-other":""}),
    );
    assert_eq!(of(&conn, SummaryOf::Book("b")).as_deref(), Some("读到 😀"));
    assert_eq!(
        of(&conn, SummaryOf::Thread("thread-other")).as_deref(),
        Some("")
    );
    assert_eq!(
        of(&conn, SummaryOf::Thread("__global__")).as_deref(),
        Some("early")
    );
    summaries(
        &conn,
        &json!({"global":"early", "global:__global__":"later"}),
    );
    assert_eq!(
        of(&conn, SummaryOf::Thread("__global__")).as_deref(),
        Some("later")
    );
}

#[test]
fn a_cleared_conversation_and_a_removed_book_give_no_summary() {
    let conn = seeded();
    summaries(&conn, &json!({"book:b":"old", "global:__global__":"old"}));
    conn.execute(
        "UPDATE ai_conversations SET cleared_at='now' WHERE id='__global__'",
        [],
    )
    .unwrap();
    assert_eq!(of(&conn, SummaryOf::Thread("__global__")), None);
    conn.execute("DELETE FROM books WHERE id='b'", []).unwrap();
    assert_eq!(of(&conn, SummaryOf::Book("b")), None);
}

#[test]
fn unreadable_summaries_are_an_error_not_an_absence() {
    let conn = seeded();
    for raw in [json!([]), json!({"book:b": 42})] {
        summaries(&conn, &raw);
        assert_eq!(
            conversation_summary_inner(&conn, SummaryOf::Book("b"))
                .unwrap_err()
                .code,
            "db/error"
        );
    }
}
