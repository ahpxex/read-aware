//! Classification is conditional state, not an unconditional late LLM write.
use super::revision::{content_revision, is_content_revision};
use super::{events::commit_events_in_transaction, EventRow};
use crate::error::CommandError;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use schemars::JsonSchema;
use serde::Serialize;

#[cfg(test)]
#[path = "book_classification_tests.rs"]
mod tests;

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookClassificationSnapshot {
    pub book_id: String,
    pub narrativity: Option<String>,
    pub spoiler_sensitive: Option<bool>,
    pub revision: String,
}
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookClassificationReceipt {
    pub snapshot: BookClassificationSnapshot,
    pub changed: bool,
}
fn invalid() -> CommandError {
    CommandError::new(
        "memory/invalid-input",
        "Invalid conditional book classification",
    )
}
fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && id.encode_utf16().count() <= 256
}
pub fn read_snapshot(
    conn: &Connection,
    id: &str,
) -> Result<Option<BookClassificationSnapshot>, CommandError> {
    let Some((narrativity, spoiler_sensitive)) = conn
        .query_row(
            "SELECT narrativity,spoiler_sensitive FROM books WHERE id=?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<bool>>(1)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    if narrativity
        .as_deref()
        .is_some_and(|value| !matches!(value, "narrative" | "expository"))
    {
        return Err(CommandError::new(
            "db/error",
            "Invalid book classification projection",
        ));
    }
    // Ignore unrelated reading/metadata writes; include event identity to reject ABA.
    let event: Option<String> = conn.query_row(
        "SELECT id FROM domain_events WHERE aggregate_type='book' AND aggregate_id=?1 AND type IN ('book.imported','book.narrativityClassified','book.spoilerProtectionSet','book.merged','book.removed') ORDER BY rowid DESC LIMIT 1",
        [id], |row| row.get(0),
    ).optional()?;
    let revision = content_revision("bcl1", &(id, &narrativity, spoiler_sensitive, event))
        .map_err(|e| CommandError::internal(e.to_string()))?;
    Ok(Some(BookClassificationSnapshot {
        book_id: id.into(),
        narrativity,
        spoiler_sensitive,
        revision,
    }))
}
pub fn book_classification_inspect_inner(
    conn: &mut Connection,
    id: &str,
) -> Result<Option<BookClassificationSnapshot>, CommandError> {
    if !valid_id(id) {
        return Err(invalid());
    }
    let tx = conn.transaction()?;
    let result = read_snapshot(&tx, id)?;
    tx.commit()?;
    Ok(result)
}
pub fn book_classification_commit_inner(
    conn: &mut Connection,
    event: &EventRow,
    expected_revision: Option<&str>,
) -> Result<BookClassificationReceipt, CommandError> {
    if event.event_type == "book.spoilerProtectionSet" {
        return commit_spoiler_protection(conn, event, expected_revision);
    }
    let p = event.payload.as_object().ok_or_else(invalid)?;
    let id = p
        .get("bookId")
        .and_then(|v| v.as_str())
        .ok_or_else(invalid)?;
    let flavor = p
        .get("narrativity")
        .and_then(|v| v.as_str())
        .ok_or_else(invalid)?;
    let automatic = p.get("onlyIfUnclassified") == Some(&serde_json::Value::Bool(true));
    let spoiler_sensitive = p
        .get("spoilerSensitive")
        .map(|v| v.as_bool().ok_or_else(invalid))
        .transpose()?;
    if !valid_id(id)
        || !matches!(flavor, "narrative" | "expository")
        || event.id.is_empty()
        || event.event_type != "book.narrativityClassified"
        || event.aggregate_type.as_deref() != Some("book")
        || event.aggregate_id.as_deref() != Some(id)
        || p.len() != (if automatic { 3 } else { 2 }) + usize::from(spoiler_sensitive.is_some())
        || p.keys().any(|key| {
            key != "bookId"
                && key != "narrativity"
                && key != "spoilerSensitive"
                && !(automatic && key == "onlyIfUnclassified")
        })
    {
        return Err(invalid());
    }
    if automatic {
        if expected_revision.is_some() || event.origin.as_deref() != Some("agent") {
            return Err(invalid());
        }
    } else if !expected_revision.is_some_and(|value| is_content_revision(value, "bcl1")) {
        return Err(invalid());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let snapshot = read_snapshot(&tx, id)?
        .ok_or_else(|| CommandError::new("reader/book-not-found", "Book not found"))?;
    if automatic
        && snapshot.narrativity.is_some()
        && (spoiler_sensitive.is_none() || snapshot.spoiler_sensitive.is_some())
    {
        tx.commit()?;
        return Ok(BookClassificationReceipt {
            snapshot,
            changed: false,
        });
    }
    if !automatic && Some(snapshot.revision.as_str()) != expected_revision {
        return Err(CommandError::new(
            "memory/conflict",
            "Book classification changed since it was read",
        ));
    }
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM domain_events WHERE id=?1)",
        [&event.id],
        |row| row.get(0),
    )?;
    if exists {
        return Err(invalid());
    }
    // Automatic backfills fill each missing field independently; never rewrite a user's flavor.
    let expected_flavor = if automatic {
        snapshot.narrativity.as_deref().unwrap_or(flavor)
    } else {
        flavor
    }
    .to_owned();
    let expected_spoilers = if automatic {
        snapshot.spoiler_sensitive.or(spoiler_sensitive)
    } else {
        spoiler_sensitive.or(snapshot.spoiler_sensitive)
    };
    let report = commit_events_in_transaction(&tx, std::slice::from_ref(event))?;
    if report.appended != 1 || report.applied != 1 {
        return Err(CommandError::internal("Incomplete classification commit"));
    }
    let snapshot = read_snapshot(&tx, id)?
        .ok_or_else(|| CommandError::internal("Classification target disappeared"))?;
    if snapshot.narrativity.as_deref() != Some(expected_flavor.as_str())
        || snapshot.spoiler_sensitive != expected_spoilers
    {
        return Err(CommandError::new(
            "memory/conflict",
            "Classification was superseded during ordered replay",
        ));
    }
    tx.commit()?;
    Ok(BookClassificationReceipt {
        snapshot,
        changed: true,
    })
}

/// The reader turning a book's spoiler protection on or off. It is their
/// standing instruction, not a verdict that could go stale, so it carries no
/// revision: the latest word wins. Unlike a classification it never touches
/// the book's narrativity, so an unclassified book stays unclassified.
fn commit_spoiler_protection(
    conn: &mut Connection,
    event: &EventRow,
    expected_revision: Option<&str>,
) -> Result<BookClassificationReceipt, CommandError> {
    let p = event.payload.as_object().ok_or_else(invalid)?;
    let id = p
        .get("bookId")
        .and_then(|v| v.as_str())
        .ok_or_else(invalid)?;
    let enabled = p
        .get("spoilerSensitive")
        .and_then(|v| v.as_bool())
        .ok_or_else(invalid)?;
    if !valid_id(id)
        || p.len() != 2
        || expected_revision.is_some()
        || event.id.is_empty()
        || event.aggregate_type.as_deref() != Some("book")
        || event.aggregate_id.as_deref() != Some(id)
        || event.origin.as_deref().is_none_or(str::is_empty)
    {
        return Err(invalid());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let snapshot = read_snapshot(&tx, id)?
        .ok_or_else(|| CommandError::new("reader/book-not-found", "Book not found"))?;
    if snapshot.spoiler_sensitive == Some(enabled) {
        tx.commit()?;
        return Ok(BookClassificationReceipt {
            snapshot,
            changed: false,
        });
    }
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM domain_events WHERE id=?1)",
        [&event.id],
        |row| row.get(0),
    )?;
    if exists {
        return Err(invalid());
    }
    let report = commit_events_in_transaction(&tx, std::slice::from_ref(event))?;
    if report.appended != 1 || report.applied != 1 {
        return Err(CommandError::internal(
            "Incomplete spoiler protection commit",
        ));
    }
    let snapshot = read_snapshot(&tx, id)?
        .ok_or_else(|| CommandError::internal("Spoiler protection target disappeared"))?;
    if snapshot.spoiler_sensitive != Some(enabled) {
        return Err(CommandError::new(
            "memory/conflict",
            "Spoiler protection was superseded during ordered replay",
        ));
    }
    tx.commit()?;
    Ok(BookClassificationReceipt {
        snapshot,
        changed: true,
    })
}
