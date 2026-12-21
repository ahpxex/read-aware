//! Keeping a book another device removed: `book.restored`.
//!
//! A book open on one device can be removed on another. The reader keeps
//! showing it — its file is still here until this device releases it — and
//! the reader may keep it. Keeping is a fact like any other, an event every
//! device applies: a `book.restored` voids the removals of its book before it
//! (`apply.rs`, the `book.removed` arm), so the book and everything it held
//! (annotations, bookmarks, tags, metadata, covers, digests, a reminder's
//! link) come back on every device, as though the removal never happened.
//!
//! The effect reaches back to before the removal, which no incremental apply
//! can produce: whoever applies a restore replays from the removal it voids
//! (`apply::restore_reach`). Here that is this command; a merge, a staged
//! backlog and a dormant restore that an update can now read do the same
//! (`events.rs`, `dormant.rs`). That is why the generic `commit_events`
//! refuses the event.
//!
//! A removal after the restore stands: removing the book again later is
//! another decision. Book ids are never reused (a re-import is a new record),
//! so a restore answers every removal of its book before it.
use super::{apply, checkpoints, events, local_event_guard, EventRow};
use crate::error::CommandError;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use schemars::JsonSchema;
use serde::Serialize;
use std::path::Path;

/// The removal of a book that is gone from the library, as the reader that
/// still shows it needs to know it.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookRemoval {
    pub book_id: String,
    /// When the removal was made (the event's time).
    pub removed_at: String,
    /// Whether another device removed it (not this one, nor the CLI on it).
    pub removed_elsewhere: bool,
}

/// What keeping a book did.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookRestoreReceipt {
    /// False when there was nothing to keep: the book is in the library
    /// again already (another device kept it first, and that arrived).
    pub restored: bool,
}

fn invalid() -> CommandError {
    CommandError::new("library/invalid-input", "Invalid book restore")
}

fn validate_id(book_id: &str) -> Result<(), CommandError> {
    if book_id.trim().is_empty() || book_id.encode_utf16().count() > 256 {
        return Err(invalid());
    }
    Ok(())
}

fn book_present(conn: &Connection, book_id: &str) -> Result<bool, CommandError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
        [book_id],
        |row| row.get(0),
    )?)
}

/// The removal that took `book_id` out of the library, while it is out: the
/// book has no row, no merge folded it into another, and the last word on it
/// in the log is a removal in effect. None otherwise (it is in the library,
/// was merged away, or never existed here).
pub fn book_removal(conn: &Connection, book_id: &str) -> Result<Option<BookRemoval>, CommandError> {
    validate_id(book_id)?;
    if book_present(conn, book_id)? {
        return Ok(None);
    }
    let merged: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM book_aliases WHERE merged_id = ?1)",
        [book_id],
        |row| row.get(0),
    )?;
    if merged {
        return Ok(None);
    }
    let last: Option<(String, i64, Option<String>, String)> = conn
        .query_row(
            "SELECT d.type, d.hlc_wall_ms, d.created_at, d.hlc_device FROM domain_events d
              WHERE d.type IN ('book.imported', 'book.removed', 'book.restored')
                AND json_extract(d.payload_json, '$.bookId') = ?1
                AND NOT EXISTS (SELECT 1 FROM dormant_events z WHERE z.event_id = d.id)
              ORDER BY d.hlc_wall_ms DESC, d.hlc_counter DESC, d.hlc_device DESC LIMIT 1",
            [book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((kind, wall_ms, created_at, device)) = last else {
        return Ok(None);
    };
    if kind != "book.removed" {
        return Ok(None);
    }
    let local: Option<String> = conn
        .query_row(
            "SELECT device_id FROM local_device WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(Some(BookRemoval {
        book_id: book_id.to_string(),
        removed_at: created_at.unwrap_or_else(|| apply::iso_from_millis(wall_ms)),
        removed_elsewhere: local.as_deref() != Some(device.as_str()),
    }))
}

/// Keep a removed book: append `event` (a `book.restored` of `book_id` this
/// device minted) and replay the projections from the removal it voids, in
/// one transaction. The book's files that are still here are asked after on
/// the relay again (another device may have released them there).
pub fn restore_book(
    conn: &mut Connection,
    data_dir: &Path,
    book_id: &str,
    event: &EventRow,
) -> Result<BookRestoreReceipt, CommandError> {
    validate_id(book_id)?;
    let payload = event.payload.as_object().ok_or_else(invalid)?;
    if event.event_type != "book.restored"
        || payload.len() != 1
        || payload.get("bookId").and_then(|v| v.as_str()) != Some(book_id)
        || event.aggregate_type.as_deref() != Some("book")
        || event.aggregate_id.as_deref() != Some(book_id)
    {
        return Err(invalid());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if events::projections_stale_conn(&tx)? {
        return Err(unavailable());
    }
    if book_present(&tx, book_id)? {
        return Ok(BookRestoreReceipt { restored: false });
    }
    if book_removal(&tx, book_id)?.is_none() {
        return Err(CommandError::new(
            "library/book-not-found",
            "Only a removed book can be kept",
        ));
    }
    local_event_guard::validate_new_event(&tx, event)?;
    events::insert_event_row(&tx, event, events::EventSource::Local)?;
    let reach = apply::restore_reach(&tx, event)?.ok_or_else(unavailable)?;
    checkpoints::invalidate_checkpoints_from(&tx, data_dir, &reach)?;
    // No base before the removal and a log still backfilling: the book cannot
    // be rebuilt yet. Nothing is kept; the reader may try again once it is.
    if events::replay_projections(&tx, data_dir)?.is_none() {
        return Err(unavailable());
    }
    if !book_present(&tx, book_id)? {
        return Err(unavailable());
    }
    crate::covers::sweep_image_covers(&tx, data_dir, None)?;
    reverify_book_files(&tx, book_id)?;
    tx.commit()?;
    Ok(BookRestoreReceipt { restored: true })
}

fn unavailable() -> CommandError {
    CommandError::new(
        "library/restore-unavailable",
        "The book cannot be rebuilt until this device's log is complete",
    )
}

/// The removing device may have released the book's files on the relay. The
/// ones this device holds go back to verification, which uploads whatever
/// the relay no longer has; rows already owed a push stay as they are.
fn reverify_book_files(tx: &Transaction<'_>, book_id: &str) -> Result<(), CommandError> {
    let mut keys = vec![
        format!("bookfile:{book_id}"),
        crate::covers::cover_blob_key(book_id),
    ];
    keys.extend(crate::covers::image_cover_keys_of(tx, book_id)?);
    for key in keys {
        tx.execute(
            "INSERT INTO blob_sync_state (blob_key, push_state, updated_at)
                SELECT key, 'unverified', strftime('%Y-%m-%dT%H:%M:%fZ','now')
                  FROM blob_objects
                 WHERE key = ?1 AND deleted_at IS NULL AND storage_uri IS NOT NULL
                   AND sync_required = 1
             ON CONFLICT(blob_key) DO UPDATE SET
                push_state = 'unverified', pushed_at = NULL, last_error = NULL,
                updated_at = excluded.updated_at
              WHERE blob_sync_state.push_state = 'synced'",
            params![key],
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "book_restore_tests.rs"]
mod tests;
