//! Conversation transcripts: one row per message. The conversation facts
//! (role/content/attachments, which messages exist) are event-owned and only
//! `apply_event` writes them; a save commits its events and the
//! presentation-only state in ONE transaction (`ai_chat_commit`). Clear is an
//! `aiConversation.cleared` event that leaves a tombstone.
//!
//! Split out of `storage/mod.rs`; `use super::*` keeps the shared types in
//! scope, so this is a move rather than a rewrite.
use super::*;
use crate::error::CommandError;
use schemars::JsonSchema;

// --- AI chat transcripts (per-book conversations + the global thread) ---

/// Mirrors `ChatMessage` in apps/web (…/ai/lib/chat-types.ts); attachments and
/// the assistant part timeline ride as opaque JSON strings until the
/// event-sourced normalization lands.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiMessage {
    pub id: String,
    pub conversation_id: String,
    pub role: String,
    pub seq: i64,
    pub content: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parts_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The failure's stable code (`ChatMessage.errorCode`), on error stubs only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    /// The chapter the reader was in when asking (a book conversation's user
    /// turns, logged since v80): where a question without a passage belongs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter_href: Option<String>,
    /// The question an assistant message answers (logged since v85).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question_id: Option<String>,
}

pub fn row_to_ai_message(row: &rusqlite::Row) -> rusqlite::Result<AiMessage> {
    Ok(AiMessage {
        id: row.get("id")?,
        conversation_id: row.get("conversation_id")?,
        role: row.get("role")?,
        seq: row.get("seq")?,
        content: row.get("content")?,
        created_at: row.get("created_at")?,
        attachments_json: row.get("attachments_json")?,
        parts_json: row.get("parts_json")?,
        error: row.get("error")?,
        error_code: row.get("error_code")?,
        chapter_href: row.get("chapter_href")?,
        question_id: row.get("question_id")?,
    })
}

/// Transcripts as every reader of them has them (`m`), up to the reader's own
/// conditions. An answer comes with the question it answers: when two devices
/// ask in one conversation before they sync, each answer keeps its question
/// in the merged transcript, and one whose question was deleted meanwhile on
/// the other device belongs nowhere, so it is not part of it.
const TRANSCRIPT: &str = "SELECT m.* FROM ai_messages m
     LEFT JOIN ai_messages q ON q.id = m.question_id AND q.conversation_id = m.conversation_id
     WHERE (m.question_id IS NULL OR q.id IS NOT NULL)";

/// Display order. `seq` alone is not unique across devices (each device
/// numbers its own transcript); `created_at` then `id` break ties
/// deterministically so merged conversations interleave the same way
/// everywhere. An answer from before v85 names no question and keeps the
/// place its `seq` gives it.
const IN_TRANSCRIPT_ORDER: &str = "ORDER BY m.conversation_id,
     COALESCE(q.seq, m.seq), COALESCE(q.created_at, m.created_at), COALESCE(q.id, m.id),
     q.id IS NOT NULL, m.seq, m.created_at, m.id";

/// One conversation's transcript as the chat reads it, in display order.
pub fn ai_chat_load_inner(
    conn: &Connection,
    conversation_id: &str,
) -> Result<Vec<AiMessage>, CommandError> {
    let mut stmt = conn.prepare(&format!(
        "{TRANSCRIPT} AND m.conversation_id = ?1 {IN_TRANSCRIPT_ORDER}"
    ))?;
    let rows = stmt.query_map(params![conversation_id], row_to_ai_message)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Every transcript (the agent's conversation search), grouped by conversation
/// in display order.
pub fn ai_chat_load_all_inner(conn: &Connection) -> Result<Vec<AiMessage>, CommandError> {
    let mut stmt = conn.prepare(&format!("{TRANSCRIPT} {IN_TRANSCRIPT_ORDER}"))?;
    let rows = stmt.query_map([], row_to_ai_message)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn ai_chat_replace_inner(
    conn: &mut Connection,
    conversation_id: &str,
    messages: &[AiMessage],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO ai_conversations (id, created_at, updated_at, cleared_at)
         VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL)
         ON CONFLICT(id) DO UPDATE SET
            updated_at = excluded.updated_at, cleared_at = NULL",
        params![conversation_id],
    )?;
    tx.execute(
        "DELETE FROM ai_messages WHERE conversation_id = ?1 AND error IS NOT NULL",
        params![conversation_id],
    )?;
    super::local_layer::forget_held_rows(&tx, "ai_messages", "conversation_id", conversation_id)?;
    for (seq, message) in messages.iter().enumerate() {
        tx.execute(
            "INSERT INTO ai_messages
                (id, conversation_id, role, seq, content, created_at,
                 attachments_json, parts_json, error, error_code, chapter_href,
                 question_id)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
             ON CONFLICT(id) DO UPDATE SET
                role=excluded.role, seq=excluded.seq, content=excluded.content,
                created_at=excluded.created_at,
                attachments_json=excluded.attachments_json,
                parts_json=excluded.parts_json, error=excluded.error,
                error_code=excluded.error_code, chapter_href=excluded.chapter_href,
                question_id=excluded.question_id",
            params![
                message.id,
                conversation_id,
                message.role,
                seq as i64,
                message.content,
                message.created_at,
                message.attachments_json,
                message.parts_json,
                message.error,
                message.error_code,
                message.chapter_href,
                message.question_id,
            ],
        )?;
    }
    Ok(tx.commit()?)
}

/// Presentation state of one event-backed message in the saved transcript.
/// Only the columns `DIFF_SPECS` marks device-local for `ai_messages`:
/// `parts_json` (the assistant's rendered structure) and `seq` (the saving
/// device's display order).
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiMessagePresentation {
    pub id: String,
    pub seq: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parts_json: Option<String>,
}

/// The event types a conversation save may carry. A clear is its own
/// `commit_events` write; everything else belongs to other aggregates.
const SAVE_EVENT_TYPES: &[&str] = &[
    "aiConversation.started",
    "aiMessage.appended",
    "aiMessage.removed",
];

/// What putting a deleted message, exchange or thread back may carry: its
/// messages again, with the marks and the title that went with them.
const RESTORE_EVENT_TYPES: &[&str] = &[
    "aiConversation.started",
    "aiMessage.appended",
    "aiMessage.marked",
    "aiConversation.titled",
];

fn validate_chat_commit(
    conversation_id: &str,
    vocabulary: &[&str],
    events: &[EventRow],
    presentation: &[AiMessagePresentation],
    error_stubs: &[AiMessage],
) -> Result<(), CommandError> {
    // The web store composes these batches; a violation is a programming
    // error, never user input, so it is reported as internal.
    let invalid = |what: &str| CommandError::internal(format!("Invalid conversation save: {what}"));
    if conversation_id.trim().is_empty() {
        return Err(invalid("empty conversation id"));
    }
    for event in events {
        if !vocabulary.contains(&event.event_type.as_str()) {
            return Err(invalid("event outside the conversation save vocabulary"));
        }
        if event.payload.get("conversationId").and_then(Value::as_str) != Some(conversation_id) {
            return Err(invalid("event for another conversation"));
        }
    }
    if presentation.iter().any(|row| row.id.is_empty()) {
        return Err(invalid("presentation row without an id"));
    }
    for stub in error_stubs {
        if stub.id.is_empty() || stub.conversation_id != conversation_id {
            return Err(invalid("error stub for another conversation"));
        }
        // A row without `error` would be an event-free fact in the projection.
        if !matches!(stub.error.as_deref(), Some(error) if !error.is_empty()) {
            return Err(invalid("error stub without an error"));
        }
    }
    Ok(())
}

pub fn ai_chat_commit_inner(
    conn: &mut Connection,
    conversation_id: &str,
    events: &[EventRow],
    presentation: &[AiMessagePresentation],
    error_stubs: &[AiMessage],
) -> Result<CommitReport, CommandError> {
    commit_transcript(
        conn,
        conversation_id,
        SAVE_EVENT_TYPES,
        events,
        presentation,
        error_stubs,
        None,
    )
}

/// Put back what a delete took out of a conversation, with the presentation
/// of the transcript that leaves. A thread that comes back whole keeps its
/// place in the list (`updated_at`); without one, this is activity in it now.
pub fn ai_chat_restore_inner(
    conn: &mut Connection,
    conversation_id: &str,
    events: &[EventRow],
    presentation: &[AiMessagePresentation],
    error_stubs: &[AiMessage],
    updated_at: Option<&str>,
) -> Result<CommitReport, CommandError> {
    commit_transcript(
        conn,
        conversation_id,
        RESTORE_EVENT_TYPES,
        events,
        presentation,
        error_stubs,
        updated_at,
    )
}

fn commit_transcript(
    conn: &mut Connection,
    conversation_id: &str,
    vocabulary: &[&str],
    events: &[EventRow],
    presentation: &[AiMessagePresentation],
    error_stubs: &[AiMessage],
    updated_at: Option<&str>,
) -> Result<CommitReport, CommandError> {
    validate_chat_commit(
        conversation_id,
        vocabulary,
        events,
        presentation,
        error_stubs,
    )?;
    let tx = conn.transaction()?;
    let report = commit_events_in_transaction(&tx, events)?;
    // The save states this conversation's failed turns: those on the rows
    // and those a replay holds for later (`local_layer.rs`) give way.
    tx.execute(
        "DELETE FROM ai_messages WHERE conversation_id = ?1 AND error IS NOT NULL",
        params![conversation_id],
    )?;
    super::local_layer::forget_held_rows(&tx, "ai_messages", "conversation_id", conversation_id)?;
    for row in presentation {
        tx.execute(
            "UPDATE ai_messages SET seq = ?3, parts_json = ?4
             WHERE id = ?1 AND conversation_id = ?2 AND error IS NULL",
            params![row.id, conversation_id, row.seq, row.parts_json],
        )?;
    }
    for stub in error_stubs {
        tx.execute(
            "INSERT INTO ai_messages
                (id, conversation_id, role, seq, content, created_at,
                 attachments_json, parts_json, error, error_code, question_id)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
             ON CONFLICT(id) DO NOTHING",
            params![
                stub.id,
                conversation_id,
                stub.role,
                stub.seq,
                stub.content,
                stub.created_at,
                stub.attachments_json,
                stub.parts_json,
                stub.error,
                stub.error_code,
                stub.question_id,
            ],
        )?;
    }
    tx.execute(
        "UPDATE ai_conversations
            SET updated_at = COALESCE(?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          WHERE id = ?1",
        params![conversation_id, updated_at],
    )?;
    tx.commit()?;
    Ok(report)
}

/// One row per non-empty conversation, newest-activity first: id, activity
/// timestamp, message count, the first user message as a preview, and the
/// generated title once the thread has one.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiChatSummary {
    pub id: String,
    pub updated_at: String,
    pub message_count: i64,
    pub preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

pub fn ai_chat_list_inner(conn: &Connection) -> Result<Vec<AiChatSummary>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.updated_at, COUNT(m.id) AS message_count,
                (SELECT content FROM ai_messages
                 WHERE conversation_id = c.id AND role = 'user'
                 ORDER BY seq, created_at, id LIMIT 1) AS preview,
                c.title
         FROM ai_conversations c
         LEFT JOIN ai_messages m ON m.conversation_id = c.id
         GROUP BY c.id, c.title
         HAVING COUNT(m.id) > 0
         ORDER BY c.updated_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(AiChatSummary {
            id: row.get(0)?,
            updated_at: row.get(1)?,
            message_count: row.get(2)?,
            preview: row.get(3)?,
            title: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// One conversation with words the reader searches for: the newest of its
/// messages that has them, and what the thread is called once it has a name.
#[derive(Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMatch {
    pub conversation_id: String,
    pub message_id: String,
    pub content: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Letters as `foldCase` of packages/core/src/search-fold.ts has them: the
/// Turkish i's are one letter, and case makes no difference.
fn fold_case(text: &str) -> String {
    text.replace(['I', 'İ', 'ı'], "i").to_lowercase()
}

/// The conversations in which `query` was said, or that are called so, the
/// one it was last said in first. Every transcript is read: there is no index
/// of them, and a reader's own are few enough not to need one.
pub fn ai_chat_search_inner(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<AiChatMatch>, CommandError> {
    let needle = fold_case(query.trim());
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT m.conversation_id, m.id, m.content, m.created_at, c.title
         FROM ai_messages m
         JOIN ai_conversations c ON c.id = m.conversation_id
         LEFT JOIN ai_messages q ON q.id = m.question_id AND q.conversation_id = m.conversation_id
         WHERE (m.question_id IS NULL OR q.id IS NOT NULL)
         ORDER BY m.created_at DESC, m.seq DESC, m.id DESC",
    )?;
    let mut rows = stmt.query([])?;
    // Each conversation found, and whether its message has the words: one that is
    // only called so stands for its newest message until an older one has them.
    let mut found: Vec<(AiChatMatch, bool)> = Vec::new();
    let mut places = std::collections::HashMap::<String, usize>::new();
    while let Some(row) = rows.next()? {
        let conversation_id: String = row.get(0)?;
        let place = places.get(&conversation_id).copied();
        if place.is_some_and(|place| found[place].1) {
            continue;
        }
        let content: String = row.get(2)?;
        let has = fold_case(&content).contains(&needle);
        let title: Option<String> = row.get(4)?;
        let called = || {
            title
                .as_deref()
                .is_some_and(|title| fold_case(title).contains(&needle))
        };
        if !has && (place.is_some() || !called()) {
            continue;
        }
        let one = AiChatMatch {
            conversation_id: conversation_id.clone(),
            message_id: row.get(1)?,
            content,
            created_at: row.get(3)?,
            title,
        };
        match place {
            Some(place) => found[place] = (one, true),
            None => {
                places.insert(conversation_id, found.len());
                found.push((one, has));
            }
        }
    }
    found.truncate(limit);
    Ok(found.into_iter().map(|(one, _)| one).collect())
}

/// v80: `ai_messages.chapter_href`, with the chapters the log already holds.
/// A build before v80 that received a newer device's questions applied them
/// without their `chapterHref`; the rule `apply_event` uses (a message keeps
/// its last logged append's value) gives them theirs, so a replay agrees with
/// the upgraded rows. Adding the column only when it is missing keeps the
/// step safe to run again.
pub fn add_question_chapters(tx: &Transaction<'_>) -> Result<(), CommandError> {
    add_logged_message_column(tx, "chapter_href", "$.chapterHref")
}

/// v85: `ai_messages.question_id`, the question an answer is to, with what a
/// newer device's answers already in the log say of it.
pub fn add_answered_questions(tx: &Transaction<'_>) -> Result<(), CommandError> {
    add_logged_message_column(tx, "question_id", "$.questionId")
}

/// Add a text column of `ai_messages` that `aiMessage.appended` carries at
/// `path`, filled in from each message's last logged append.
fn add_logged_message_column(
    tx: &Transaction<'_>,
    column: &str,
    path: &str,
) -> Result<(), CommandError> {
    let present: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_messages') WHERE name = ?1)",
        params![column],
        |row| row.get(0),
    )?;
    if !present {
        tx.execute_batch(&format!(
            "ALTER TABLE ai_messages ADD COLUMN {column} TEXT;"
        ))?;
    }
    tx.execute(
        &format!(
            "UPDATE ai_messages SET {column} = (
                SELECT NULLIF(json_extract(e.payload_json, ?1), '')
                  FROM domain_events e
                 WHERE e.type = 'aiMessage.appended'
                   AND json_extract(e.payload_json, '$.messageId') = ai_messages.id
                 ORDER BY e.hlc_wall_ms DESC, e.hlc_counter DESC, e.hlc_device DESC
                 LIMIT 1)
              WHERE error IS NULL"
        ),
        params![path],
    )?;
    Ok(())
}

/// v81: `ai_message_marks.style`. Marks from before it are highlights. Adding
/// the column only when it is missing keeps the step safe to run again.
pub fn add_answer_mark_style(tx: &Transaction<'_>) -> Result<(), CommandError> {
    let present: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_message_marks') WHERE name = 'style')",
        [],
        |row| row.get(0),
    )?;
    if !present {
        tx.execute_batch(
            "ALTER TABLE ai_message_marks ADD COLUMN style TEXT NOT NULL DEFAULT 'highlight';",
        )?;
    }
    Ok(())
}

/// The reader's mark on an answer's text (`aiMessage.marked`): the marked
/// words, anchored by the text around them, never by the answer's markup.
#[derive(Debug, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiMessageMark {
    pub id: String,
    pub conversation_id: String,
    pub message_id: String,
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    pub start: i64,
    pub color: String,
    /// `highlight` or `underline`.
    pub style: String,
    pub created_at: String,
}

fn row_to_ai_message_mark(row: &rusqlite::Row) -> rusqlite::Result<AiMessageMark> {
    Ok(AiMessageMark {
        id: row.get("id")?,
        conversation_id: row.get("conversation_id")?,
        message_id: row.get("message_id")?,
        quote: row.get("quote")?,
        prefix: row.get("prefix")?,
        suffix: row.get("suffix")?,
        start: row.get("start")?,
        color: row.get("color")?,
        style: row.get("style")?,
        created_at: row.get("created_at")?,
    })
}

/// One conversation's answer marks, oldest first.
pub fn ai_chat_marks_inner(
    conn: &Connection,
    conversation_id: &str,
) -> Result<Vec<AiMessageMark>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT * FROM ai_message_marks WHERE conversation_id = ?1 ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![conversation_id], row_to_ai_message_mark)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Book conversations as the notes read them: every saved message of one
/// book's conversation (`book_id`) or of every book in the library (none),
/// with the reader's marks on their answers, from one read. A note shows the
/// question and the answer's prose, so the rendered structure (`parts_json`)
/// stays behind, as do failed-turn stubs, which are no answer. A removed
/// book's conversation is not among the library's notes.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiBookThreads {
    pub messages: Vec<AiMessage>,
    pub marks: Vec<AiMessageMark>,
}

pub fn ai_chat_book_threads_inner(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<AiBookThreads, CommandError> {
    let tx = conn.unchecked_transaction()?;
    let scope = "conversation_id IN (SELECT id FROM books WHERE ?1 IS NULL OR id = ?1)";
    let messages = {
        let mut stmt = tx.prepare(&format!(
            "{TRANSCRIPT} AND m.{scope} AND m.error IS NULL {IN_TRANSCRIPT_ORDER}"
        ))?;
        let rows = stmt.query_map(params![book_id], |row| {
            let mut message = row_to_ai_message(row)?;
            message.parts_json = None;
            Ok(message)
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let marks = {
        let mut stmt = tx.prepare(&format!(
            "SELECT * FROM ai_message_marks WHERE {scope} ORDER BY created_at, id"
        ))?;
        let rows = stmt.query_map(params![book_id], row_to_ai_message_mark)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    tx.commit()?;
    Ok(AiBookThreads { messages, marks })
}
