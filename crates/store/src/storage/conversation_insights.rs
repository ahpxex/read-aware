//! ReadAware's own rolling summary of a conversation, kept apart from its messages.
use super::user_profile;
use crate::error::CommandError;
use rusqlite::{Connection, OptionalExtension};
use std::collections::BTreeMap;

const INSIGHTS_KEY: &str = "read-aware-agent-insights";

/// Which conversation: a book's one thread, or one of the reader's own.
#[derive(Clone, Copy)]
pub enum SummaryOf<'a> {
    Book(&'a str),
    Thread(&'a str),
}

/// The stored summary, or none: never written, of a conversation the reader
/// cleared, or of a book that left the shelf.
pub fn conversation_summary_inner(
    conn: &Connection,
    of: SummaryOf<'_>,
) -> Result<Option<String>, CommandError> {
    user_profile::require_initialized(conn)?;
    let (kind, id) = match of {
        SummaryOf::Book(id) => ("book", id),
        SummaryOf::Thread(id) => ("global", id),
    };
    let current: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM ai_conversations WHERE id=?1 AND cleared_at IS NULL)
            AND (?2<>'book' OR EXISTS(SELECT 1 FROM books WHERE id=?1))",
        [id, kind],
        |row| row.get(0),
    )?;
    if !current {
        return Ok(None);
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM app_kv WHERE key=?1",
            [INSIGHTS_KEY],
            |row| row.get(0),
        )
        .optional()?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let mut summaries: BTreeMap<String, String> = serde_json::from_str(&raw)
        .map_err(|_| CommandError::new("db/error", "Invalid stored conversation summaries"))?;
    Ok(summaries.remove(&format!("{kind}:{id}")).or_else(|| {
        // The first conversation had no id of its own in early versions.
        (id == "__global__")
            .then(|| summaries.remove("global"))
            .flatten()
    }))
}
