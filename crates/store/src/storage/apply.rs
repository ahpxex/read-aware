//! Event → projection application: the "apply" half of event sourcing.
//!
//! Until this module existed the projections (books/collections/annotations/…)
//! were written DIRECTLY by the frontend and the event log was a best-effort
//! side-car appended next to them. That made the log unreplayable: nothing
//! could turn `domain_events` back into the tables the app reads, so the log
//! could drift from the projections with no way to detect or repair it.
//!
//! `apply_event` is now the only thing that writes a projection row in normal
//! operation (the single exception is listed below). Two callers share it,
//! which is what makes the log authoritative:
//!
//!   - `commit_events` — the live write path. Append + apply run in ONE
//!     transaction, so an event and the row it implies land together or not
//!     at all.
//!   - `rebuild_projections` — wipes the derived tables and replays the whole
//!     log through the same function. Also backs `verify_projections`, which
//!     replays into scratch tables and diffs against the live ones.
//!
//! The exception: the legacy-migration projection writers `library_put_book`,
//! `library_put_collection`, `annotation_put`, `memory_put` and
//! `reading_time_import`. Only the one-time, flag-gated migrations of
//! pre-SQLite webview data (`apps/web/src/platform/desktop-import.ts`) and
//! interim `app_kv` data (`apps/web/src/platform/interim-projections.ts`) call
//! them; boot-time genesis reconciliation (`event-genesis.ts`,
//! `reading_time_genesis`) then synthesizes the events those rows lack. No
//! other path may write a projection row directly.
//!
//! Rules every arm here follows:
//!   - **Idempotent.** Upsert or delete; never blind INSERT, never read-modify-
//!     write in Rust. Replaying the same event twice must be a no-op. The one
//!     accumulating projection (reading_time) is protected upstream instead:
//!     `commit_events` only applies events the log actually accepted as new.
//!   - **Order-tolerant.** A mutation for a row that does not exist is a silent
//!     no-op (`UPDATE … WHERE id = ?`), not an error — a book with no
//!     `book.imported` should not exist, and rebuild must reach that same state.
//!     The same holds for the rows a book owns (annotations, bookmarks, tags,
//!     metadata, covers, chapter digests): they land only while the book
//!     exists (`INSERT … SELECT … WHERE EXISTS`), so a device that wrote for a
//!     book another device had removed brings back no part of it; a
//!     reminder keeps its own row and links no book, as on `book.removed`.
//!   - **Forward-compatible.** An unknown event type is ignored, so a log
//!     written by a newer build still replays on an older one.
//!
//! Two axes stay separate, and this module only owns one of them:
//!   - **Domain facts** (title, author, progress, highlights, memories) are
//!     event-sourced. That is everything below.
//!   - **Book content** — the original file and anything extracted from it
//!     (covers) — travels as a blob through object storage, never through the
//!     log. `book.coverExtracted` records the VERDICT of an extraction — a
//!     `cover:` blob exists (`ready`), or the book has none (`none`) — and
//!     projects it to `books.cover_status` / `cover_blob_key`, so every device
//!     knows whether artwork exists before any bytes arrive and never probes
//!     for a cover the importing device already ruled out. The bytes stay in
//!     the device-local blob registry (`blob_objects`), outside rebuild's wipe.
//!
//! Profile patches and entity identity decisions are projected by the child
//! modules below; they never infer new facts from names or chat text.

pub mod backup_restore;
mod context_bundles;
mod entities;
mod onboarding;
mod profile;

use crate::error::CommandError;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;
use std::collections::HashMap;

use super::EventRow;

// ─── Time helpers ────────────────────────────────────────────────────────────

/// ISO-8601 UTC with millisecond precision — byte-identical to the format
/// SQLite's `strftime('%Y-%m-%dT%H:%M:%fZ', …)` produces, which is what the
/// projection columns already hold.
pub fn iso_from_millis(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let mut rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let hour = rem / 3_600_000;
    rem %= 3_600_000;
    let min = rem / 60_000;
    rem %= 60_000;
    let sec = rem / 1_000;
    let milli = rem % 1_000;
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{milli:03}Z")
}

/// Days since 1970-01-01 → (year, month, day). Howard Hinnant's `civil_from_days`
/// (chrono-compatible, no dependency, valid across the whole i64 range we care
/// about).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// When the fact happened: the envelope's `createdAt` if the producer stamped
/// one (genesis backfill carries historical time there), else the HLC wall time.
fn event_time(ev: &EventRow) -> String {
    ev.created_at
        .clone()
        .unwrap_or_else(|| iso_from_millis(ev.hlc.wall_ms))
}

/// `ai_messages.attachments_json` for an `aiMessage.appended` payload. Event
/// attachments use `anchor`; the projection column has always held the
/// reader's `cfiRange` spelling. Translate, don't leak.
fn message_attachments_json(p: &Value) -> Option<String> {
    p.get("attachments").and_then(Value::as_array).map(|list| {
        let mapped: Vec<Value> = list
            .iter()
            .map(|a| {
                if a.get("kind").and_then(Value::as_str) == Some("image") {
                    return serde_json::json!({ "kind": "image", "cacheKey": a.get("cacheKey"), "name": a.get("name") });
                }
                // Words of a reply the reader quoted to answer them (since v81).
                if a.get("kind").and_then(Value::as_str) == Some("quote") {
                    return serde_json::json!({
                        "kind": "quote",
                        "text": a.get("text").and_then(Value::as_str).unwrap_or_default(),
                        "messageId": a.get("messageId").cloned().unwrap_or(Value::Null),
                    });
                }
                serde_json::json!({
                    "kind": "selection",
                    "text": a.get("text").and_then(Value::as_str).unwrap_or_default(),
                    "cfiRange": a.get("anchor").cloned().unwrap_or(Value::Null),
                    "chapterHref": a.get("chapterHref").cloned().unwrap_or(Value::Null),
                })
            })
            .collect();
        Value::Array(mapped).to_string()
    })
}

/// The longest passage of an answer one `aiMessage.marked` may mark, in
/// characters (a reader marks sentences; this only bounds a bad writer).
pub const MAX_ANSWER_MARK_CHARS: usize = 20_000;
/// The context kept either side of a marked quote, in characters.
pub const ANSWER_MARK_CONTEXT_CHARS: usize = 64;
/// The mark colors a reader picks from (`HighlightColor` in core).
const HIGHLIGHT_COLORS: &[&str] = &["yellow", "green", "blue", "pink"];
/// How a mark is drawn (`HighlightStyle` in core); an event without one, from
/// before underlines, is a highlight.
const MARK_STYLES: &[&str] = &["highlight", "underline"];

/// The color and style an answer-mark event carries, checked.
fn answer_mark_look(p: &Value, t: &str) -> Result<(String, String), CommandError> {
    let color = require(p, "color", t)?;
    if !HIGHLIGHT_COLORS.contains(&color.as_str()) {
        return Err(CommandError::internal(format!(
            "event {t}: unknown mark color"
        )));
    }
    let style = str_of(p, "style").unwrap_or_else(|| "highlight".into());
    if !MARK_STYLES.contains(&style.as_str()) {
        return Err(CommandError::internal(format!(
            "event {t}: unknown mark style"
        )));
    }
    Ok((color, style))
}

/// A marked quote's context on one side, bounded: a longer one is cut to the
/// characters nearest the quote.
fn bounded_context(p: &Value, key: &str) -> String {
    let text = str_of(p, key).unwrap_or_default();
    let count = text.chars().count();
    if count <= ANSWER_MARK_CONTEXT_CHARS {
        return text;
    }
    if key == "prefix" {
        text.chars()
            .skip(count - ANSWER_MARK_CONTEXT_CHARS)
            .collect()
    } else {
        text.chars().take(ANSWER_MARK_CONTEXT_CHARS).collect()
    }
}

/// The longest conversation title `aiConversation.titled` may carry, in
/// characters (the agent writes a few words; this only bounds a bad writer).
pub const MAX_CONVERSATION_TITLE_CHARS: usize = 120;

// ─── Payload accessors ───────────────────────────────────────────────────────

fn str_of(p: &Value, key: &str) -> Option<String> {
    p.get(key).and_then(Value::as_str).map(str::to_string)
}
fn i64_of(p: &Value, key: &str) -> Option<i64> {
    p.get(key).and_then(Value::as_i64)
}
fn f64_of(p: &Value, key: &str) -> Option<f64> {
    p.get(key).and_then(Value::as_f64)
}
fn bool_of(p: &Value, key: &str) -> Option<bool> {
    p.get(key).and_then(Value::as_bool)
}

/// Encode a number the way JavaScript's `JSON.stringify` would: a whole value
/// serializes without a fractional part (`1`, not `1.0`).
///
/// `progress_json` is read back by the reader as an ordinary JSON object, so
/// either spelling parses — but the two must not DISAGREE, or every row would
/// look like drift to `verify_projections` purely over formatting.
fn json_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9e15 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

/// A payload field a projection column needs and cannot default. Missing means
/// the event is malformed; the caller decides whether that aborts a commit or
/// merely skips one row during a rebuild.
fn require(p: &Value, key: &str, event_type: &str) -> Result<String, CommandError> {
    str_of(p, key).ok_or_else(|| {
        CommandError::internal(format!(
            "event {event_type}: missing required field `{key}`"
        ))
    })
}

// ─── The mapping ─────────────────────────────────────────────────────────────

/// Apply one event to the projections inside `tx`.
///
/// Returns `Ok(false)` when the event type has no projection (forward-compatible
/// unknowns or decisions that leave an equivalence class unchanged), `Ok(true)` when
/// it was handled.
/// `merged_id → keep_id`, single hop (merge flattens chains at write time).
pub(crate) fn resolve_book_alias(
    tx: &Transaction<'_>,
    id: &str,
) -> Result<Option<String>, CommandError> {
    tx.query_row(
        "SELECT keep_id FROM book_aliases WHERE merged_id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(other.into()),
    })
}

/// Whether `key` is an image cover of the book a cover event names: the book
/// it applies to, or — re-routed after a merge another device had not seen —
/// the merged-away book the event was written for, whose images the keeper
/// now holds.
fn cover_key_of_event_book(ev: &EventRow, applied_to: &str, key: &str) -> bool {
    crate::covers::is_image_cover_key(applied_to, key)
        || ev
            .payload
            .get("bookId")
            .and_then(Value::as_str)
            .is_some_and(|written_for| crate::covers::is_image_cover_key(written_for, key))
}

/// Whether `removal` (a `book.removed` of `book_id`) is void: a later
/// `book.restored` of the same book, in effect here, kept it. Book ids are
/// never reused (a re-import is a new record), so a restore answers every
/// removal of its book before it; a removal after it stands.
fn removal_voided(
    tx: &Transaction<'_>,
    removal: &EventRow,
    book_id: &str,
) -> Result<bool, CommandError> {
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM domain_events r
            WHERE r.type = 'book.restored'
              AND json_extract(r.payload_json, '$.bookId') = ?1
              AND (r.hlc_wall_ms, r.hlc_counter, r.hlc_device) > (?2, ?3, ?4)
              AND NOT EXISTS (SELECT 1 FROM dormant_events z WHERE z.event_id = r.id))",
        params![
            book_id,
            removal.hlc.wall_ms,
            removal.hlc.counter,
            removal.hlc.device_id
        ],
        |row| row.get(0),
    )?)
}

/// The earliest stamp a `book.restored` changes the projections from: the
/// first removal of its book before it, which it voids. Projections (and
/// checkpoints) settled from there on removed what is now kept, so whoever
/// applies the restore replays from there. A log still backfilling behind a
/// bootstrap checkpoint may not hold that removal yet, though the checkpoint
/// already removed the book: then the reach is the whole log. None for any
/// other event, and for a restore with nothing to undo.
pub(crate) fn restore_reach(
    conn: &rusqlite::Connection,
    ev: &EventRow,
) -> Result<Option<super::checkpoints::HlcKey>, CommandError> {
    if ev.event_type != "book.restored" {
        return Ok(None);
    }
    let Some(book_id) = str_of(&ev.payload, "bookId") else {
        return Ok(None);
    };
    let removal: Option<super::checkpoints::HlcKey> = conn
        .query_row(
            "SELECT hlc_wall_ms, hlc_counter, hlc_device FROM domain_events
              WHERE type = 'book.removed'
                AND json_extract(payload_json, '$.bookId') = ?1
                AND (hlc_wall_ms, hlc_counter, hlc_device) < (?2, ?3, ?4)
              ORDER BY hlc_wall_ms, hlc_counter, hlc_device LIMIT 1",
            params![book_id, ev.hlc.wall_ms, ev.hlc.counter, ev.hlc.device_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if removal.is_some() {
        return Ok(removal);
    }
    if super::checkpoints::log_complete(conn)? {
        return Ok(None);
    }
    Ok(Some((i64::MIN, i64::MIN, String::new())))
}

pub fn apply_event(tx: &Transaction<'_>, ev: &EventRow) -> Result<bool, CommandError> {
    // A late event addressed to a merged-away book (progress from a device
    // that hadn't seen the merge yet) re-routes to the keeper. One central
    // rewrite of the payload's `bookId` — every handler below then applies
    // to the surviving row without knowing merges exist.
    // An annotation's source range names the book it was read in; written for
    // the merged-away record, it now names the keeper (same content, so the
    // same range), as `book.merged` rewrites the rows it moves.
    //
    // A removal is the exception: it names the record it removes, and a
    // merged-away record no longer exists. Re-routed, a device that deleted
    // its copy before it saw the merge would remove the keeper — the book
    // and everything folded into it — from every device. Applied as written
    // it removes nothing; if that copy was all the device had, the book is
    // back after the sync and can be removed again, now as the keeper.
    let reroutes = ev.event_type != "book.removed";
    let named = ev
        .payload
        .get("bookId")
        .and_then(Value::as_str)
        .filter(|_| reroutes);
    let rerouted: Option<Value> = match named {
        Some(id) => resolve_book_alias(tx, id)?.map(|keep| {
            let mut clone = ev.payload.clone();
            if let Some(range) = clone.get_mut("range").and_then(Value::as_object_mut) {
                if range.get("bookId").and_then(Value::as_str) == Some(id) {
                    range.insert("bookId".into(), Value::String(keep.clone()));
                }
            }
            clone["bookId"] = Value::String(keep);
            clone
        }),
        None => None,
    };
    let p = rerouted.as_ref().unwrap_or(&ev.payload);
    let at = event_time(ev);
    let t = ev.event_type.as_str();

    match t {
        "backup.restoreChunk" => return backup_restore::chunk(ev).map(|_| false),
        "backup.restored" => return backup_restore::apply(tx, ev).map(|_| true),
        // ── Books ───────────────────────────────────────────────────────────
        "book.imported" => {
            let id = require(p, "bookId", t)?;
            tx.execute(
                "INSERT INTO books
                    (id, title, author, format, file_name, mime_type, file_size,
                     created_at, updated_at, progress_percent, reading_status, starred)
                 VALUES (?1,?2,?3,?4,?5,?6,?7, ?8, ?8, 0, 'unread', 0)
                 ON CONFLICT(id) DO UPDATE SET
                    title=excluded.title, author=excluded.author,
                    format=excluded.format, file_name=excluded.file_name,
                    mime_type=excluded.mime_type, file_size=excluded.file_size,
                    updated_at=excluded.updated_at",
                params![
                    id,
                    require(p, "title", t)?,
                    str_of(p, "author").unwrap_or_default(),
                    require(p, "format", t)?,
                    require(p, "fileName", t)?,
                    str_of(p, "mimeType").unwrap_or_default(),
                    i64_of(p, "fileSize").unwrap_or(0),
                    at,
                ],
            )?;
            // Folder provenance only ever adds information: an import that
            // carries none (single files, genesis backfill) leaves a known
            // origin alone. Book merges keep the keeper's, like its metadata.
            if let Some(source_path) = str_of(p, "sourcePath") {
                tx.execute(
                    "UPDATE books SET source_path = ?2 WHERE id = ?1",
                    params![id, source_path],
                )?;
            }
            // Like sourcePath, this only ever adds information: an import that
            // carries no status (older devices, genesis backfill) leaves the
            // column alone, and only the two declared states are recorded.
            if let Some(status) = str_of(p, "metadataStatus")
                .filter(|status| status == "deferred" || status == "settled")
            {
                tx.execute(
                    "UPDATE books SET metadata_status = ?2 WHERE id = ?1",
                    params![id, status],
                )?;
            }
            // A virtual book (a plugin's feed) has no file: its import carries
            // an empty key, which names no blob.
            if let Some(key) = str_of(p, "sourceBlobKey").filter(|key| !key.is_empty()) {
                ensure_blob_manifest(
                    tx,
                    &key,
                    str_of(p, "mimeType").as_deref(),
                    i64_of(p, "fileSize"),
                    str_of(p, "sourceSha256").as_deref(),
                    &at,
                )?;
            }
        }
        "book.metadataSettled" => {
            let id = require(p, "bookId", t)?;
            tx.execute(
                "UPDATE books SET metadata_status = 'settled' WHERE id = ?1",
                params![id],
            )?;
        }
        "book.metadataEdited" => {
            let id = require(p, "bookId", t)?;
            let line_before: Option<String> = tx
                .query_row(
                    "SELECT author FROM books WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            let author_line_changed = str_of(p, "author")
                .is_some_and(|author| line_before.as_deref() != Some(author.as_str()));
            // COALESCE keeps a field the edit didn't touch (both are optional).
            tx.execute(
                "UPDATE books
                    SET title = COALESCE(?2, title),
                        author = COALESCE(?3, author),
                        updated_at = ?4
                  WHERE id = ?1",
                params![id, str_of(p, "title"), str_of(p, "author"), at],
            )?;
            super::book_metadata::apply_edited(tx, &id, p, &at, author_line_changed)?;
        }
        "book.metadataExtracted" => {
            let id = require(p, "bookId", t)?;
            super::book_metadata::apply_extracted(tx, &id, p, &at)?;
        }
        "book.metadataProvided" => {
            let id = require(p, "bookId", t)?;
            super::book_metadata::apply_provided(tx, &id, p, &at)?;
        }
        "book.tagsChanged" => {
            let id = require(p, "bookId", t)?;
            super::book_metadata::apply_tags_changed(tx, &id, p)?;
        }
        "tag.renamed" => super::book_metadata::apply_tag_renamed(tx, p)?,
        "tag.removed" => super::book_metadata::apply_tag_removed(tx, p)?,
        "book.rated" => {
            let id = require(p, "bookId", t)?;
            super::book_metadata::apply_rated(tx, &id, p)?;
        }
        "book.opened" => {
            let id = require(p, "bookId", t)?;
            tx.execute(
                "UPDATE books SET last_opened_at = ?2, updated_at = ?2 WHERE id = ?1",
                params![id, at],
            )?;
        }
        "book.starred" => {
            let id = require(p, "bookId", t)?;
            // Deliberately does NOT touch updated_at: the shelf orders by
            // `last_opened_at ?? updated_at`, so bumping it would shove a
            // never-opened book to the front just for being starred.
            tx.execute(
                "UPDATE books SET starred = ?2 WHERE id = ?1",
                params![id, bool_of(p, "starred").unwrap_or(false) as i64],
            )?;
        }
        "book.finished" => {
            let id = require(p, "bookId", t)?;
            // The reader's own verdict overrides the percentage-derived status.
            // Un-finishing falls back to whether there is progress to resume,
            // so the shelf doesn't strand the book in a state it can't leave.
            let finished = bool_of(p, "finished").unwrap_or(true);
            if finished {
                // The day it was finished, not the day it was said again.
                tx.execute(
                    "UPDATE books
                        SET reading_status = 'finished',
                            finished_at = CASE WHEN reading_status = 'finished'
                                               THEN COALESCE(finished_at, ?2) ELSE ?2 END,
                            updated_at = ?2
                      WHERE id = ?1",
                    params![id, at],
                )
            } else {
                tx.execute(
                    "UPDATE books
                        SET reading_status = CASE WHEN progress_percent > 0 THEN 'reading'
                                                 ELSE 'unread' END,
                            finished_at = NULL,
                            updated_at = ?2
                      WHERE id = ?1",
                    params![id, at],
                )
            }?;
        }
        "book.removed" => {
            let id = require(p, "bookId", t)?;
            // A device the book was open on kept it (`book.restored`): the
            // removal is void, and everything the book held stays with it.
            if removal_voided(tx, ev, &id)? {
                return Ok(false);
            }
            // The book's annotations go with it; their own `*.removed` events
            // are not emitted per-annotation on a book delete.
            tx.execute("DELETE FROM annotations WHERE book_id = ?1", params![id])?;
            tx.execute("DELETE FROM bookmarks WHERE book_id = ?1", params![id])?;
            // A reminder outlives the book it opened; it just opens nothing.
            tx.execute(
                "UPDATE reminders SET book_id = NULL WHERE book_id = ?1",
                params![id],
            )?;
            tx.execute(
                "DELETE FROM chapter_digests WHERE book_id = ?1",
                params![id],
            )?;
            super::book_metadata::remove(tx, &id)?;
            tx.execute("DELETE FROM book_covers WHERE book_id = ?1", params![id])?;
            tx.execute("DELETE FROM books WHERE id = ?1", params![id])?;
        }
        // A reader on another device kept a book this one removed. Its effect
        // is the voiding of the removals before it (the `book.removed` arm),
        // which reaches back to before them: whoever applies it replays from
        // there (`restore_reach`), so the arm itself changes nothing.
        "book.restored" => {
            require(p, "bookId", t)?;
            return Ok(false);
        }
        // Two records, one content (same source sha256): everything the merged
        // record accrued folds into the keeper, and the alias re-routes any
        // later event still addressed to the dead id. Provenance references
        // (vocabulary context, memory evidence) deliberately keep the original
        // id — they cite where something happened, not a live aggregate.
        "book.merged" => {
            let keep_raw = require(p, "keepId", t)?;
            let merged = require(p, "mergedId", t)?;
            // The chosen keeper may itself have been merged away by an earlier
            // event — follow the alias so chains always flatten to one hop.
            let keep = resolve_book_alias(tx, &keep_raw)?.unwrap_or(keep_raw);
            if keep == merged {
                return Ok(false);
            }
            // A merge joins two live records. Another device may have removed
            // one of them first (in log order): a removed keeper leaves
            // nothing to fold into, so the merged record stays as the one
            // copy with everything it holds; a removed merged record leaves
            // nothing to fold, and no alias either, so what was written for
            // it after its removal stays gone like any write for a removed
            // book rather than reappearing on the keeper.
            let both_exist: bool = tx.query_row(
                "SELECT COUNT(*) = 2 FROM books WHERE id IN (?1, ?2)",
                params![keep, merged],
                |row| row.get(0),
            )?;
            if !both_exist {
                return Ok(false);
            }
            tx.execute(
                "INSERT OR REPLACE INTO book_aliases (merged_id, keep_id) VALUES (?1, ?2)",
                params![merged, keep],
            )?;
            tx.execute(
                "UPDATE book_aliases SET keep_id = ?2 WHERE keep_id = ?1",
                params![merged, keep],
            )?;
            retarget_annotation_ranges(tx, &merged, &keep)?;
            tx.execute(
                "UPDATE annotations SET book_id = ?2 WHERE book_id = ?1",
                params![merged, keep],
            )?;
            tx.execute(
                "UPDATE bookmarks SET book_id = ?2 WHERE book_id = ?1",
                params![merged, keep],
            )?;
            tx.execute(
                "UPDATE reminders SET book_id = ?2 WHERE book_id = ?1",
                params![merged, keep],
            )?;
            super::plugin_docs_sync::apply_book_merged(tx, &merged, &keep)?;
            // Reading time is additive: same-key rows sum, then the old rows go.
            tx.execute(
                "INSERT INTO reading_time_totals (book_id, total_ms, first_started_at, last_read_at)
                    SELECT ?2, total_ms, first_started_at, last_read_at
                      FROM reading_time_totals WHERE book_id = ?1
                 ON CONFLICT(book_id) DO UPDATE SET
                    total_ms = reading_time_totals.total_ms + excluded.total_ms,
                    first_started_at = MIN(
                        COALESCE(reading_time_totals.first_started_at, excluded.first_started_at),
                        COALESCE(excluded.first_started_at, reading_time_totals.first_started_at)),
                    last_read_at = MAX(
                        COALESCE(reading_time_totals.last_read_at, excluded.last_read_at),
                        COALESCE(excluded.last_read_at, reading_time_totals.last_read_at))",
                params![merged, keep],
            )
            ?;
            tx.execute(
                "INSERT INTO reading_time_daily (book_id, local_day, ms)
                    SELECT ?2, local_day, ms FROM reading_time_daily WHERE book_id = ?1
                 ON CONFLICT(book_id, local_day) DO UPDATE SET
                    ms = reading_time_daily.ms + excluded.ms",
                params![merged, keep],
            )?;
            tx.execute(
                "INSERT INTO reading_time_hourly (book_id, local_hour, ms)
                    SELECT ?2, local_hour, ms FROM reading_time_hourly WHERE book_id = ?1
                 ON CONFLICT(book_id, local_hour) DO UPDATE SET
                    ms = reading_time_hourly.ms + excluded.ms",
                params![merged, keep],
            )?;
            tx.execute(
                "DELETE FROM reading_time_totals WHERE book_id = ?1",
                params![merged],
            )?;
            tx.execute(
                "DELETE FROM reading_time_daily WHERE book_id = ?1",
                params![merged],
            )?;
            tx.execute(
                "DELETE FROM reading_time_hourly WHERE book_id = ?1",
                params![merged],
            )?;
            // Same content, same artwork: a keeper still waiting on a cover
            // inherits the merged record's verdict instead of re-extracting.
            tx.execute(
                "UPDATE books SET
                    cover_status = (SELECT cover_status FROM books WHERE id = ?1),
                    cover_blob_key = (SELECT cover_blob_key FROM books WHERE id = ?1)
                  WHERE id = ?2 AND cover_status = 'unchecked'
                    AND (SELECT cover_status FROM books WHERE id = ?1) IN ('ready', 'none')",
                params![merged, keep],
            )?;
            // Chapter digests describe the same content on both records: the
            // keeper's own rows win per chapter, the merged record fills gaps.
            tx.execute(
                "INSERT OR IGNORE INTO chapter_digests
                    (book_id, chapter_index, chapter_href, summary,
                     characters_json, relations_json, digest_version, flavor, updated_at, content_version)
                    SELECT ?2, chapter_index, chapter_href, summary,
                           characters_json, relations_json, digest_version, flavor, updated_at, content_version
                      FROM chapter_digests WHERE book_id = ?1",
                params![merged, keep],
            )
            ?;
            tx.execute(
                "DELETE FROM chapter_digests WHERE book_id = ?1",
                params![merged],
            )?;
            // The keeper's metadata wins; reading STATE takes whichever record
            // was read LAST (the same last-observed rule as `apply_position`,
            // the progress trio moving together), stars are sticky, and an
            // unfiled keeper adopts the merged record's shelf.
            tx.execute(
                &format!(
                    "UPDATE books SET
                        starred = MAX(starred, COALESCE((SELECT starred FROM books WHERE id = ?1), 0)),
                        collection_id = COALESCE(collection_id, (SELECT collection_id FROM books WHERE id = ?1)),
                        narrativity = COALESCE(narrativity, (SELECT narrativity FROM books WHERE id = ?1)),
                        spoiler_sensitive = COALESCE(spoiler_sensitive, (SELECT spoiler_sensitive FROM books WHERE id = ?1)),
                        last_opened_at = COALESCE(
                            MAX(last_opened_at, (SELECT last_opened_at FROM books WHERE id = ?1)),
                            last_opened_at,
                            (SELECT last_opened_at FROM books WHERE id = ?1)),
                        progress_json = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT progress_json FROM books WHERE id = ?1) ELSE progress_json END,
                        progress_observed_at = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT progress_observed_at FROM books WHERE id = ?1) ELSE progress_observed_at END,
                        progress_observed_counter = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT progress_observed_counter FROM books WHERE id = ?1) ELSE progress_observed_counter END,
                        reading_status = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT reading_status FROM books WHERE id = ?1) ELSE reading_status END,
                        finished_at = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT finished_at FROM books WHERE id = ?1) ELSE finished_at END,
                        progress_percent = CASE WHEN {MERGED_POSITION_WINS}
                            THEN (SELECT progress_percent FROM books WHERE id = ?1) ELSE progress_percent END
                     WHERE id = ?2"
                ),
                params![merged, keep],
            )
            ?;
            super::book_metadata::merge(tx, &merged, &keep)?;
            // The keeper's own choice of cover wins per source; the merged
            // record's fills the sources the keeper has none for.
            tx.execute(
                "INSERT OR IGNORE INTO book_covers (book_id, source, blob_key, updated_at)
                    SELECT ?2, source, blob_key, updated_at FROM book_covers WHERE book_id = ?1",
                params![merged, keep],
            )?;
            tx.execute(
                "DELETE FROM book_covers WHERE book_id = ?1",
                params![merged],
            )?;
            tx.execute("DELETE FROM books WHERE id = ?1", params![merged])?;
        }
        // Membership changes leave updated_at alone for the same reason as
        // starring — regrouping a shelf is not reading activity.
        "book.addedToCollection" => {
            let id = require(p, "bookId", t)?;
            // Only into a collection that exists: another device may have
            // removed it before this filing (in log order), and a book filed
            // in a removed collection would be on no shelf at all. The book
            // stays where it was, as the removal had left it.
            tx.execute(
                "UPDATE books SET collection_id = ?2
                  WHERE id = ?1 AND EXISTS (SELECT 1 FROM collections WHERE id = ?2)",
                params![id, require(p, "collectionId", t)?],
            )?;
        }
        "book.removedFromCollection" => {
            let id = require(p, "bookId", t)?;
            // Guarded by collection id: a stale removal must not clear a
            // membership the book has since gained elsewhere.
            tx.execute(
                "UPDATE books SET collection_id = NULL
                  WHERE id = ?1 AND collection_id = ?2",
                params![id, require(p, "collectionId", t)?],
            )?;
        }

        // ── Collections ─────────────────────────────────────────────────────
        "collection.created" => {
            tx.execute(
                "INSERT INTO collections (id, name, created_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name",
                params![require(p, "collectionId", t)?, require(p, "name", t)?, at],
            )?;
        }
        "collection.renamed" => {
            tx.execute(
                "UPDATE collections SET name = ?2 WHERE id = ?1",
                params![require(p, "collectionId", t)?, require(p, "name", t)?],
            )?;
        }
        "collection.opened" => {
            // Latest wins whatever order the openings arrive in: a sync can
            // deliver an older opening after a newer one.
            tx.execute(
                "UPDATE collections SET last_opened_at = MAX(COALESCE(last_opened_at, ?2), ?2) WHERE id = ?1",
                params![require(p, "collectionId", t)?, at],
            )?;
        }
        "collection.removed" => {
            let id = require(p, "collectionId", t)?;
            tx.execute(
                "UPDATE books SET collection_id = NULL WHERE collection_id = ?1",
                params![id],
            )?;
            tx.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
        }

        // ── User fonts (imported font files; bytes live in `userfont:` blobs) ──
        "userFont.imported" => {
            let id = require(p, "fontId", t)?;
            let blob_key = require(p, "blobKey", t)?;
            tx.execute(
                "INSERT INTO user_fonts
                    (id, name, format, file_name, mime_type, byte_size, sha256,
                     blob_key, weight, weight_max, italic, created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
                 ON CONFLICT(id) DO UPDATE SET
                    name=excluded.name, format=excluded.format,
                    file_name=excluded.file_name, mime_type=excluded.mime_type,
                    byte_size=excluded.byte_size, sha256=excluded.sha256,
                    blob_key=excluded.blob_key, weight=excluded.weight,
                    weight_max=excluded.weight_max, italic=excluded.italic",
                params![
                    id,
                    require(p, "name", t)?,
                    require(p, "format", t)?,
                    str_of(p, "fileName").unwrap_or_default(),
                    str_of(p, "mimeType").unwrap_or_default(),
                    i64_of(p, "byteSize").unwrap_or(0),
                    str_of(p, "sha256").unwrap_or_default(),
                    blob_key,
                    i64_of(p, "weight").unwrap_or(400),
                    i64_of(p, "weightMax"),
                    bool_of(p, "italic").unwrap_or(false) as i64,
                    at,
                ],
            )?;
            ensure_blob_manifest(
                tx,
                &blob_key,
                str_of(p, "mimeType").as_deref(),
                i64_of(p, "byteSize"),
                str_of(p, "sha256").as_deref(),
                &at,
            )?;
        }
        "userFont.removed" => {
            // The AFTER DELETE trigger enqueues the blob's release into
            // user_font_removal_cleanup — the importing device releases it
            // right after commit, others at boot / next release pass.
            tx.execute(
                "DELETE FROM user_fonts WHERE id = ?1",
                params![require(p, "fontId", t)?],
            )?;
        }

        // ── Reading ─────────────────────────────────────────────────────────
        "book.progressed" => {
            // Legacy positions participate in the same last-observed rule,
            // clocked by their own stamp.
            let id = require(p, "bookId", t)?;
            apply_position(tx, &id, p, observation(ev.hlc.wall_ms, None), &at)?;
        }
        "book.timeRecorded" => {
            // Legacy (pre-session) time event: a bucket's worth of reading.
            let id = require(p, "bookId", t)?;
            let ms = i64_of(p, "ms").unwrap_or(0);
            let at_epoch = i64_of(p, "atEpochMs").unwrap_or(ev.hlc.wall_ms);
            apply_reading_time(
                tx,
                &id,
                ms,
                at_epoch,
                at_epoch,
                str_of(p, "localDay"),
                i64_of(p, "localHour"),
            )?;
        }
        "book.sessionRecorded" => {
            // One closed reading bucket: the time read AND the position
            // reached, observed at `endedAt`.
            let id = require(p, "bookId", t)?;
            let ms = i64_of(p, "ms").unwrap_or(0);
            let ended_at = i64_of(p, "endedAt").unwrap_or(ev.hlc.wall_ms);
            let started_at = i64_of(p, "startedAt").unwrap_or(ended_at);
            apply_reading_time(
                tx,
                &id,
                ms,
                started_at,
                ended_at,
                str_of(p, "localDay"),
                i64_of(p, "localHour"),
            )?;
            if let Some(progress) = p.get("progress").filter(|v| v.is_object()) {
                // The position's own clock: a page turn's time, not the
                // session's last tick (see `position_at` in reading_time.rs).
                let observed = observation(
                    i64_of(progress, "observedAt").unwrap_or(ended_at),
                    i64_of(progress, "observedCounter"),
                );
                apply_position(tx, &id, progress, observed, &iso_from_millis(ended_at))?;
            }
        }

        // ── Annotations (highlights + notes + asks share one typed table) ────
        "highlight.created" => {
            upsert_annotation(
                tx,
                &require(p, "highlightId", t)?,
                &require(p, "bookId", t)?,
                "highlight",
                p,
                str_of(p, "text").unwrap_or_default(),
                None,
                &at,
            )?;
        }
        "highlight.recolored" => {
            tx.execute(
                "UPDATE annotations
                    SET color = COALESCE(?2, color), style = COALESCE(?3, style), updated_at = ?4
                  WHERE id = ?1",
                params![
                    require(p, "highlightId", t)?,
                    str_of(p, "color"),
                    str_of(p, "style"),
                    at
                ],
            )?;
        }
        "note.created" => {
            upsert_annotation(
                tx,
                &require(p, "noteId", t)?,
                &require(p, "bookId", t)?,
                "note",
                p,
                // A note quotes the passage in `text` and carries its body in
                // `content` — the shape annotation-db.ts reads back.
                str_of(p, "quotedText").unwrap_or_default(),
                Some(str_of(p, "body").unwrap_or_default()),
                &at,
            )?;
        }
        "note.updated" => {
            tx.execute(
                "UPDATE annotations SET content = ?2, updated_at = ?3 WHERE id = ?1",
                params![
                    require(p, "noteId", t)?,
                    str_of(p, "body").unwrap_or_default(),
                    at
                ],
            )?;
        }
        "ask.recorded" => {
            upsert_annotation(
                tx,
                &require(p, "askId", t)?,
                &require(p, "bookId", t)?,
                "ask",
                p,
                str_of(p, "text").unwrap_or_default(),
                None,
                &at,
            )?;
        }
        "highlight.removed" | "note.removed" | "ask.removed" => {
            let key = match t {
                "highlight.removed" => "highlightId",
                "note.removed" => "noteId",
                _ => "askId",
            };
            tx.execute(
                "DELETE FROM annotations WHERE id = ?1",
                params![require(p, key, t)?],
            )?;
        }

        // ── Bookmarks (named reading targets; see bookmarks.rs) ──────────────
        "bookmark.created" => {
            super::bookmarks::apply_created(
                tx,
                &require(p, "bookmarkId", t)?,
                &require(p, "bookId", t)?,
                p,
                &at,
            )?;
        }
        "bookmark.renamed" => {
            super::bookmarks::apply_renamed(tx, &require(p, "bookmarkId", t)?, p, &at)?;
        }
        "bookmark.removed" => {
            tx.execute(
                "DELETE FROM bookmarks WHERE id = ?1",
                params![require(p, "bookmarkId", t)?],
            )?;
        }

        // ── Plugin documents that sync (see plugin_docs_sync.rs) ─────────────
        super::plugin_docs_sync::EVENT_PUT => {
            return super::plugin_docs_sync::apply_put(tx, ev, &at);
        }
        super::plugin_docs_sync::EVENT_REMOVED => {
            return super::plugin_docs_sync::apply_removed(tx, ev);
        }

        // ── Reminders (notifications and alarms; see reminders.rs) ───────────
        "reminder.created" => {
            super::reminders::apply_created(
                tx,
                &require(p, "reminderId", t)?,
                p,
                ev.origin.as_deref().unwrap_or("user"),
                &at,
            )?;
        }
        "reminder.updated" => {
            super::reminders::apply_updated(tx, &require(p, "reminderId", t)?, p, &at)?;
        }
        "reminder.enabledSet" => {
            super::reminders::apply_enabled_set(tx, &require(p, "reminderId", t)?, p, &at)?;
        }
        "reminder.removed" => {
            tx.execute(
                "DELETE FROM reminders WHERE id = ?1",
                params![require(p, "reminderId", t)?],
            )?;
        }

        // ── AI conversations ────────────────────────────────────────────────
        "aiConversation.started" => {
            tx.execute(
                "INSERT INTO ai_conversations (id, created_at, updated_at)
                 VALUES (?1, ?2, ?2)
                 ON CONFLICT(id) DO NOTHING",
                params![require(p, "conversationId", t)?, at],
            )?;
        }
        "aiMessage.appended" => {
            let conversation_id = require(p, "conversationId", t)?;
            // A message can arrive before its conversation row on a partial log.
            tx.execute(
                "INSERT INTO ai_conversations (id, created_at, updated_at)
                 VALUES (?1, ?2, ?2) ON CONFLICT(id) DO NOTHING",
                params![conversation_id, at],
            )?;
            let attachments = message_attachments_json(p);
            // Where the reader was when asking (a book conversation's user
            // turns, since v80): the chapter a question without a passage
            // belongs to.
            let chapter_href = str_of(p, "chapterHref").filter(|href| !href.is_empty());
            // The question an answer is to (since v85): the transcript keeps
            // them together whatever else is merged in (`chat::TRANSCRIPT`).
            let question_id = str_of(p, "questionId").filter(|id| !id.is_empty());
            tx.execute(
                "INSERT INTO ai_messages
                    (id, conversation_id, role, seq, content, created_at, attachments_json,
                     chapter_href, question_id)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
                 ON CONFLICT(id) DO UPDATE SET
                    role=excluded.role, seq=excluded.seq, content=excluded.content,
                    attachments_json=excluded.attachments_json,
                    chapter_href=excluded.chapter_href, question_id=excluded.question_id",
                params![
                    require(p, "messageId", t)?,
                    conversation_id,
                    str_of(p, "role").unwrap_or_else(|| "user".into()),
                    i64_of(p, "seq").unwrap_or(0),
                    str_of(p, "content").unwrap_or_default(),
                    at,
                    attachments,
                    chapter_href,
                    question_id,
                ],
            )?;
            // A message after a clear reactivates the conversation: the
            // tombstone describes the cleared history, not the new one. (The
            // save path used to reset this outside the log, so live and
            // replayed projections disagreed.)
            tx.execute(
                "UPDATE ai_conversations SET updated_at = ?2, cleared_at = NULL WHERE id = ?1",
                params![conversation_id, at],
            )?;
        }
        "aiMessage.removed" => {
            let message_id = require(p, "messageId", t)?;
            tx.execute("DELETE FROM ai_messages WHERE id = ?1", params![message_id])?;
            // The reader's marks on a message are on its text: they go with it.
            tx.execute(
                "DELETE FROM ai_message_marks WHERE message_id = ?1",
                params![message_id],
            )?;
        }
        "aiConversation.cleared" => {
            let id = require(p, "conversationId", t)?;
            tx.execute(
                "DELETE FROM ai_messages WHERE conversation_id = ?1",
                params![id],
            )?;
            tx.execute(
                "DELETE FROM ai_message_marks WHERE conversation_id = ?1",
                params![id],
            )?;
            // Tombstone, not a row delete — the sync semantics in
            // docs/archive/designs/sqlite-schema.sql keep the conversation with a cleared_at.
            // The title described the cleared history: a reused thread (the
            // default global id) earns a new one from its next exchange.
            tx.execute(
                "UPDATE ai_conversations SET cleared_at = ?2, updated_at = ?2, title = NULL WHERE id = ?1",
                params![id, at],
            )?;
        }
        "aiMessage.marked" => {
            let message_id = require(p, "messageId", t)?;
            let conversation_id = require(p, "conversationId", t)?;
            let quote = require(p, "quote", t)?;
            if quote.trim().is_empty() || quote.chars().count() > MAX_ANSWER_MARK_CHARS {
                return Err(CommandError::internal(format!(
                    "event {t}: quote must be 1–{MAX_ANSWER_MARK_CHARS} characters"
                )));
            }
            let start = i64_of(p, "start")
                .filter(|start| *start >= 0)
                .ok_or_else(|| {
                    CommandError::internal(format!(
                        "event {t}: start must be a non-negative integer"
                    ))
                })?;
            let (color, style) = answer_mark_look(p, t)?;
            // A mark lands only on a message still in its conversation: one
            // made on a message a peer removed, or cleared away, marks nothing.
            tx.execute(
                "INSERT INTO ai_message_marks
                    (id, conversation_id, message_id, quote, prefix, suffix, start, color, style,
                     created_at)
                 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10
                  WHERE EXISTS (SELECT 1 FROM ai_messages
                                 WHERE id = ?3 AND conversation_id = ?2 AND error IS NULL)
                 ON CONFLICT(id) DO NOTHING",
                params![
                    require(p, "markId", t)?,
                    conversation_id,
                    message_id,
                    quote,
                    bounded_context(p, "prefix"),
                    bounded_context(p, "suffix"),
                    start,
                    color,
                    style,
                    at,
                ],
            )?;
        }
        "aiMessage.markChanged" => {
            // Only a mark still there changes: one a peer took back stays gone.
            let (color, style) = answer_mark_look(p, t)?;
            tx.execute(
                "UPDATE ai_message_marks SET color = ?2, style = ?3 WHERE id = ?1",
                params![require(p, "markId", t)?, color, style],
            )?;
        }
        "aiMessage.unmarked" => {
            tx.execute(
                "DELETE FROM ai_message_marks WHERE id = ?1",
                params![require(p, "markId", t)?],
            )?;
        }
        "aiConversation.titled" => {
            let id = require(p, "conversationId", t)?;
            let title = require(p, "title", t)?;
            let title = title.trim();
            if title.is_empty() || title.chars().count() > MAX_CONVERSATION_TITLE_CHARS {
                return Err(CommandError::internal(format!(
                    "event {t}: title must be 1–{MAX_CONVERSATION_TITLE_CHARS} characters"
                )));
            }
            // A title names the history it was written from, identified by its
            // first user message: once that message is gone (a clear, then a new
            // exchange on the same thread) a late title has nothing to name.
            let message_id = require(p, "messageId", t)?;
            // Only the title: naming a thread is not activity, so `updated_at`
            // (the list's order and date groups) stays where its messages put it.
            tx.execute(
                "UPDATE ai_conversations SET title = ?2
                 WHERE id = ?1
                   AND EXISTS (SELECT 1 FROM ai_messages WHERE id = ?3 AND conversation_id = ?1)",
                params![id, title, message_id],
            )?;
        }

        // ── Memory ──────────────────────────────────────────────────────────
        "memory.promoted" => {
            let id = require(p, "memoryId", t)?;
            // The column stores the scope FLAT: "global" | "user" | "book:<id>".
            let scope = match str_of(p, "scope").as_deref() {
                Some("book") => format!("book:{}", str_of(p, "bookId").unwrap_or_default()),
                Some(other) => other.to_string(),
                None => "user".to_string(),
            };
            let evidence_count = p
                .get("evidence")
                .and_then(Value::as_array)
                .map(|list| list.len() as i64)
                .unwrap_or(1)
                .max(1);
            tx.execute(
                "INSERT INTO memories
                    (id, scope, kind, content, importance, evidence_count, pinned,
                     status, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,0,'active',?7,?7)
                 ON CONFLICT(id) DO UPDATE SET
                    scope=excluded.scope, kind=excluded.kind, content=excluded.content,
                    importance=excluded.importance, evidence_count=excluded.evidence_count,
                    updated_at=excluded.updated_at",
                params![
                    id,
                    scope,
                    str_of(p, "kind").unwrap_or_else(|| "fact".into()),
                    require(p, "content", t)?,
                    f64_of(p, "importance").unwrap_or(0.5),
                    evidence_count,
                    at,
                ],
            )?;
        }
        "memory.revised" => {
            let id = require(p, "memoryId", t)?;
            let scope = match str_of(p, "scope").as_deref() {
                Some("book") => Some(format!("book:{}", str_of(p, "bookId").unwrap_or_default())),
                Some(other) => Some(other.to_string()),
                None => None,
            };
            tx.execute(
                "UPDATE memories
                    SET content = COALESCE(?2, content),
                        importance = COALESCE(?3, importance),
                        evidence_count = COALESCE(?4, evidence_count),
                        scope = COALESCE(?5, scope),
                        updated_at = ?6
                  WHERE id = ?1",
                params![
                    id,
                    str_of(p, "content"),
                    f64_of(p, "importance"),
                    i64_of(p, "evidenceCount"),
                    scope,
                    at
                ],
            )?;
        }
        "memory.superseded" => {
            tx.execute(
                "UPDATE memories SET status = 'superseded', updated_at = ?2 WHERE id = ?1",
                params![require(p, "memoryId", t)?, at],
            )?;
        }
        "memory.forgotten" => {
            tx.execute(
                "UPDATE memories SET status = 'forgotten', updated_at = ?2 WHERE id = ?1",
                params![require(p, "memoryId", t)?, at],
            )?;
        }
        "memory.feedback" => {
            let id = require(p, "memoryId", t)?;
            match str_of(p, "signal").as_deref() {
                Some("pin") => {
                    tx.execute(
                        "UPDATE memories SET pinned = 1, updated_at = ?2 WHERE id = ?1",
                        params![id, at],
                    )?;
                }
                Some("unpin") => {
                    tx.execute(
                        "UPDATE memories SET pinned = 0, updated_at = ?2 WHERE id = ?1",
                        params![id, at],
                    )?;
                }
                // "useful" / "not_useful" nudge ranking; the importance model
                // that consumes them lands with the consolidation pipeline.
                _ => return Ok(false),
            }
        }

        // Roaming preferences: key-level last-writer-wins. Events apply in
        // HLC order (merge replays behind the frontier), so a plain upsert IS
        // the LWW rule — no timestamps to compare here.
        "preference.changed" => {
            if let (Some(key), Some(value)) = (str_of(p, "key"), p.get("value")) {
                tx.execute(
                    "INSERT INTO synced_preferences (key, value_json, updated_at)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at",
                    params![key, value.to_string(), at],
                )?;
            }
        }

        // coverExtracted: the verdict of a cover extraction. `ready` names the
        // synced blob (and leaves a manifest row so a fresh device knows the
        // cover exists remotely before any bytes arrive); `none` closes the
        // question for every device. Anything else ('failed' from older
        // builds) leaves the row unchecked so the engine job may retry.
        "book.coverExtracted" => {
            let id = require(p, "bookId", t)?;
            let status = str_of(p, "status").unwrap_or_default();
            let key = str_of(p, "coverBlobKey");
            match (status.as_str(), key) {
                ("ready", Some(key)) => {
                    ensure_blob_manifest(tx, &key, None, None, None, &at)?;
                    tx.execute(
                        "UPDATE books SET cover_status = 'ready', cover_blob_key = ?2 WHERE id = ?1",
                        params![id, key],
                    )?;
                }
                ("none", _) => {
                    tx.execute(
                        "UPDATE books SET cover_status = 'none', cover_blob_key = NULL WHERE id = ?1",
                        params![id],
                    )?;
                }
                _ => return Ok(false),
            }
        }
        // coverChosen: the reader's own cover (a `cover:<bookId>:<sha256>`
        // blob, uploaded before or with the event), or null to go back to
        // the automatic one. The bytes travel like any cover blob.
        "book.coverChosen" => {
            let id = require(p, "bookId", t)?;
            match str_of(p, "coverBlobKey") {
                Some(key) => {
                    if !cover_key_of_event_book(ev, &id, &key) {
                        return Err(format!("{t}: {key} is not a cover of {id}").into());
                    }
                    ensure_cover_manifest(tx, &key, &at)?;
                    tx.execute(
                        "INSERT INTO book_covers (book_id, source, blob_key, updated_at)
                            SELECT ?1, 'user', ?2, ?3 WHERE EXISTS (SELECT 1 FROM books WHERE id = ?1)
                         ON CONFLICT(book_id, source) DO UPDATE SET
                            blob_key = excluded.blob_key, updated_at = excluded.updated_at",
                        params![id, key, at],
                    )?;
                }
                None => {
                    tx.execute(
                        "DELETE FROM book_covers WHERE book_id = ?1 AND source = 'user'",
                        params![id],
                    )?;
                }
            }
        }
        // coverProvided: what a metadata provider found for the book's cover
        // (one of its `cover:<bookId>:<sha256>` images), or null when it
        // found none, which clears that provider's earlier cover.
        "book.coverProvided" => {
            let id = require(p, "bookId", t)?;
            let provider = str_of(p, "providerId")
                .filter(|provider| crate::plugin_id::valid_plugin_id(provider))
                .ok_or_else(|| format!("{t}: invalid providerId"))?;
            let source = format!("plugin:{provider}");
            match str_of(p, "coverBlobKey") {
                Some(key) => {
                    if !cover_key_of_event_book(ev, &id, &key) {
                        return Err(format!("{t}: {key} is not a cover of {id}").into());
                    }
                    ensure_cover_manifest(tx, &key, &at)?;
                    tx.execute(
                        "INSERT INTO book_covers (book_id, source, blob_key, updated_at)
                            SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM books WHERE id = ?1)
                         ON CONFLICT(book_id, source) DO UPDATE SET
                            blob_key = excluded.blob_key, updated_at = excluded.updated_at",
                        params![id, source, key, at],
                    )?;
                }
                None => {
                    tx.execute(
                        "DELETE FROM book_covers WHERE book_id = ?1 AND source = ?2",
                        params![id, source],
                    )?;
                }
            }
        }
        // 章节读毕提炼：LLM 产物不可确定性重算，因此以事件为准物化整行；
        // 同章后到的事件（管线升版重算）整行覆盖。
        "book.chapterDigested" => {
            let id = require(p, "bookId", t)?;
            let chapter_index =
                i64_of(p, "chapterIndex").ok_or_else(|| format!("{t}: missing chapterIndex"))?;
            let characters_json = p
                .get("characters")
                .map(|value| value.to_string())
                .unwrap_or_else(|| "[]".to_string());
            let relations_json = p
                .get("relations")
                .map(|value| value.to_string())
                .unwrap_or_else(|| "[]".to_string());
            tx.execute(
                "INSERT INTO chapter_digests
                    (book_id, chapter_index, chapter_href, summary,
                     characters_json, relations_json, digest_version, flavor, updated_at, content_version)
                 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10
                  WHERE EXISTS (SELECT 1 FROM books WHERE id = ?1)
                 ON CONFLICT(book_id, chapter_index) DO UPDATE SET
                    chapter_href=excluded.chapter_href, summary=excluded.summary,
                    characters_json=excluded.characters_json,
                    relations_json=excluded.relations_json,
                    digest_version=excluded.digest_version,
                    flavor=excluded.flavor,
                    updated_at=excluded.updated_at, content_version=excluded.content_version",
                params![
                    id,
                    chapter_index,
                    str_of(p, "chapterHref"),
                    require(p, "summary", t)?,
                    characters_json,
                    relations_json,
                    i64_of(p, "digestVersion").unwrap_or(1),
                    str_of(p, "flavor"),
                    at,
                    str_of(p, "contentVersion"),
                ],
            )
            ?;
        }
        // Independent digest flavor and spoiler sensitivity; persisted LLM verdicts
        // 与 chapterDigested 同理入事件——不可确定性重算，重放可复原。
        "book.narrativityClassified" => {
            let id = require(p, "bookId", t)?;
            let narrativity = require(p, "narrativity", t)?;
            if !matches!(narrativity.as_str(), "narrative" | "expository") {
                return Err(format!("{t}: invalid narrativity").into());
            }
            // A late automatic verdict must not override a classification already
            // established by a user or another device, including during replay.
            let automatic = match p.get("onlyIfUnclassified") {
                None => false,
                Some(Value::Bool(true)) => true,
                _ => return Err(format!("{t}: invalid automatic classification guard").into()),
            };
            let spoiler_sensitive = match p.get("spoilerSensitive") {
                None => None,
                Some(Value::Bool(value)) => Some(*value),
                _ => return Err(format!("{t}: invalid spoiler sensitivity").into()),
            };
            tx.execute(
                "UPDATE books SET
                   narrativity = CASE WHEN ?4 THEN COALESCE(narrativity, ?2) ELSE ?2 END,
                   spoiler_sensitive = CASE WHEN ?4 THEN COALESCE(spoiler_sensitive, ?5) ELSE COALESCE(?5, spoiler_sensitive) END,
                   updated_at = ?3
                 WHERE id = ?1 AND (?4 = 0 OR narrativity IS NULL OR (spoiler_sensitive IS NULL AND ?5 IS NOT NULL))",
                params![id, narrativity, at, automatic, spoiler_sensitive],
            )
            ?;
        }
        // The reader's own word on spoilers for one book, apart from the
        // narrativity verdict: it sets the flag outright and touches nothing
        // else, so a later automatic verdict (which only fills what is unset)
        // leaves it alone in any order.
        "book.spoilerProtectionSet" => {
            let id = require(p, "bookId", t)?;
            let Some(Value::Bool(spoiler_sensitive)) = p.get("spoilerSensitive") else {
                return Err(format!("{t}: invalid spoiler sensitivity").into());
            };
            tx.execute(
                "UPDATE books SET spoiler_sensitive = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, spoiler_sensitive, at],
            )?;
        }
        "profile.updated" => return profile::apply(tx, p, &at, &ev.id),
        "profile.onboarded" => return onboarding::apply(tx, ev),
        "context.bundlePublished" => return context_bundles::publish(tx, p, &at, &ev.id),
        "entity.resolved" => return entities::resolve(tx, p, &at, &ev.id),
        "entity.merged" => return entities::merge(tx, p, &at, &ev.id),

        // ── Forward compatibility ───────────────────────────────────────────
        // An older build must accept a newer log, so the event is accepted —
        // and noted as dormant, so the build that knows the type applies it
        // in log order once it runs here (`dormant::settle_in`). The log
        // line tells "a newer device wrote data this version cannot project"
        // apart from data loss.
        other => {
            log::warn!(
                "event type {other:?} is unknown to this app version; it waits for an update"
            );
            super::dormant::record(
                tx,
                ev,
                super::dormant::REASON_UNSUPPORTED,
                "unknown event type",
            )?;
            return Ok(false);
        }
    }

    Ok(true)
}

/// `book.merged`: the merged record (`?1`) supplies the keeper's (`?2`)
/// position when it was observed later, or at the same instant and further —
/// the merge-side twin of `apply_position`'s rule. A row without a clock
/// counts as older than any clocked one, a clock without a counter as older
/// than any counted reading of the same millisecond.
const MERGED_POSITION_WINS: &str = "
    ((SELECT COALESCE(progress_observed_at, -1), COALESCE(progress_observed_counter, -1) FROM books WHERE id = ?1)
        > (COALESCE(progress_observed_at, -1), COALESCE(progress_observed_counter, -1))
     OR ((SELECT COALESCE(progress_observed_at, -1), COALESCE(progress_observed_counter, -1) FROM books WHERE id = ?1)
            = (COALESCE(progress_observed_at, -1), COALESCE(progress_observed_counter, -1))
         AND ra_progress_compare(
                (SELECT COALESCE(progress_json, json_object('progressPercent', progress_percent)) FROM books WHERE id = ?1),
                COALESCE(progress_json, json_object('progressPercent', progress_percent))) > 0))";

/// When a position was observed: a hybrid logical clock reading. `wall` is
/// the reading's wall part (`progress.observedAt`), `counter` its counter
/// (`progress.observedCounter`) — absent on observations recorded before
/// v72 and on legacy `book.progressed`, which then compare by wall time alone
/// exactly as they always did.
#[derive(Debug, Clone, Copy)]
struct Observation {
    wall: i64,
    counter: Option<i64>,
}

fn observation(wall: i64, counter: Option<i64>) -> Observation {
    Observation { wall, counter }
}

/// The resume position is the LAST OBSERVED one: a page turn's own clock
/// (`observedAt`, `observedCounter`) decides, never the event's upload or
/// replay order, so every device converges on where the reader actually was —
/// including when they turned BACK to reread. A rule that kept the furthest
/// position instead (0.6.0 to 0.6.2) made backward jumps unrecoverable: the
/// book reopened at the old page every time. The clock is the observing
/// device's hybrid logical clock (`observation_stamp` in reading_time.rs), so
/// a turn made after seeing another device's page wins over it whatever the
/// two wall clocks say. Equal clocks fall back to the furthest position so
/// replays stay deterministic; a pre-v27 row without a clock yields to any
/// logged observation.
fn apply_position(
    tx: &Transaction<'_>,
    book_id: &str,
    p: &Value,
    observed: Observation,
    at: &str,
) -> Result<(), CommandError> {
    let locator = str_of(p, "locator").unwrap_or_default();
    let chapter_href = str_of(p, "chapterHref");
    // The projection stores ReaderProgress verbatim as JSON; `cfi` and
    // `href` are the two anchor shapes the reader understands.
    let mut progress = serde_json::json!({
        "currentLocation": i64_of(p, "currentLocation").unwrap_or(0),
        "totalLocations": i64_of(p, "totalLocations").unwrap_or(0),
        "progressPercent": json_number(f64_of(p, "progressPercent").unwrap_or(0.0)),
        "cfi": if locator.is_empty() { Value::Null } else { Value::String(locator) },
        "href": chapter_href.map_or(Value::Null, Value::String),
    });
    // The reading mode's resting unit travels with the position it was
    // observed with, so whichever observation wins also decides where the
    // mode resumes. Absent stays absent: an older build's observation says
    // nothing about the mode.
    if let Some(mode) = super::reading_progress::reading_mode(p) {
        progress["readingMode"] = mode;
    }
    // last_opened_at moves with progress too: the shelf orders by it, and
    // making progress IS reading the book. `book.opened` covers the case
    // where a book is opened without any progress landing. `reading_status`
    // here is DERIVED from the percentage, so it must not overwrite a reader
    // who declared the book finished — turning one more page is not
    // un-finishing it. Only `book.finished(false)` clears that verdict, and it
    // holds: arriving at the end finishes a book, still being there after the
    // reader said they are not done does not finish it again.
    tx.execute(
        "UPDATE books
            SET progress_json = ?2,
                progress_percent = COALESCE(?3, progress_percent),
                reading_status = CASE WHEN reading_status = 'finished' THEN 'finished'
                                      WHEN ?4 = 'finished' AND progress_percent >= 100 THEN reading_status
                                      ELSE COALESCE(?4, reading_status) END,
                finished_at = CASE WHEN reading_status = 'finished' THEN finished_at
                                   WHEN ?4 = 'finished' AND progress_percent < 100 THEN ?5
                                   ELSE NULL END,
                last_opened_at = MAX(COALESCE(last_opened_at, ?5), ?5),
                updated_at = MAX(updated_at, ?5),
                progress_observed_at = ?6,
                progress_observed_counter = ?7
          WHERE id = ?1
            AND (progress_observed_at IS NULL
                OR (progress_observed_at, COALESCE(progress_observed_counter, -1)) < (?6, COALESCE(?7, -1))
                OR ((progress_observed_at, COALESCE(progress_observed_counter, -1)) = (?6, COALESCE(?7, -1))
                    AND ra_progress_compare(?2, COALESCE(progress_json, json_object('progressPercent', progress_percent))) >= 0))",
        params![
            book_id,
            progress.to_string(),
            f64_of(p, "progressPercent"),
            str_of(p, "status"),
            at,
            observed.wall,
            observed.counter,
        ],
    )?;
    Ok(())
}

/// Upgrade only reading positions. Replaying entire session events here would
/// count time twice, and rebuilding every projection would discard legacy rows.
/// Start with existing positions and let the logged observations settle them
/// under the current rule (v54: a later observation replaces the furthest
/// page v53 had kept). An incomplete bootstrap remains stale until its normal
/// backfill/full replay.
pub fn recover_logged_progress(tx: &Transaction<'_>) -> Result<(), CommandError> {
    super::events::for_each_event_after(tx, None, |ev| apply_logged_position(tx, ev))?;
    Ok(())
}

/// The position part of one logged event, and nothing else of it.
fn apply_logged_position(tx: &Transaction<'_>, ev: &EventRow) -> Result<(), CommandError> {
    let (position, observed, at) = match ev.event_type.as_str() {
        "book.progressed" => (
            &ev.payload,
            observation(ev.hlc.wall_ms, None),
            event_time(ev),
        ),
        "book.sessionRecorded" => {
            let Some(progress) = ev.payload.get("progress").filter(|p| p.is_object()) else {
                return Ok(());
            };
            let ended = i64_of(&ev.payload, "endedAt").unwrap_or(ev.hlc.wall_ms);
            (
                progress,
                observation(
                    i64_of(progress, "observedAt").unwrap_or(ended),
                    i64_of(progress, "observedCounter"),
                ),
                iso_from_millis(ended),
            )
        }
        _ => return Ok(()),
    };
    let id = require(&ev.payload, "bookId", &ev.event_type)?;
    let id = resolve_book_alias(tx, &id)?.unwrap_or(id);
    apply_position(tx, &id, position, observed, &at)
}

/// Find the day each finished book was finished (v86) by the rules that keep
/// it from now on: the logged positions and verdicts are applied to books that
/// start unread, the days they leave are read, and the replay is undone. Only
/// the days are taken from it, so a row the log cannot fully account for keeps
/// everything else; one whose log no longer goes back that far has no day. Two
/// records later merged replay as the one book they became.
pub fn recover_finished_days(tx: &Transaction<'_>) -> Result<(), CommandError> {
    tx.execute_batch(
        "SAVEPOINT finished_days;
         UPDATE books SET progress_json = NULL, progress_percent = 0, reading_status = 'unread',
                          progress_observed_at = NULL, progress_observed_counter = NULL;",
    )?;
    super::events::for_each_event_after(tx, None, |ev| {
        if ev.event_type == "book.finished" {
            apply_event(tx, ev).map(|_| ())
        } else {
            apply_logged_position(tx, ev)
        }
    })?;
    let days = tx
        .prepare("SELECT id, finished_at FROM books WHERE finished_at IS NOT NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
    tx.execute_batch("ROLLBACK TO finished_days; RELEASE finished_days;")?;
    let mut keep = tx.prepare(
        "UPDATE books SET finished_at = ?2 WHERE id = ?1 AND reading_status = 'finished'",
    )?;
    for (book, day) in days {
        keep.execute([book, day])?;
    }
    Ok(())
}

/// Settle the chat rows builds before `ai_chat_commit` (v0.6.4 and earlier)
/// wrote outside the log, on their logged events (v74).
///
/// Those builds committed each message's event and then replaced the
/// conversation's rows from the webview's own copy (`ai_chat_replace`), and
/// cleared a conversation by committing the event and then stamping the row
/// with SQLite's clock (`ai_chat_clear`). So two event-owned columns of an
/// old library hold what the webview wrote, not what the event says:
/// `ai_messages.attachments_json`, serialized in the webview's key order
/// (and without keys it left undefined), and `ai_conversations.cleared_at`,
/// a few milliseconds after the event's time. A replay — on this device after
/// a restore, or on every other device — derives both from the log, so the
/// live rows disagreed with the history they claim to project.
///
/// This applies the rules `apply_event` uses to exactly those two columns:
/// each message takes its last logged append's attachments, and each cleared
/// conversation the time of its last logged clear, or none when a message was
/// appended after it. Rows without a logged event (error stubs, which are
/// device-local) and every other column are left alone.
pub fn recover_logged_chat_rows(tx: &Transaction<'_>) -> Result<(), CommandError> {
    let mut attachments: HashMap<String, Option<String>> = HashMap::new();
    let mut cleared: HashMap<String, Option<String>> = HashMap::new();
    super::events::for_each_event_after(tx, None, |ev| {
        let p = &ev.payload;
        match ev.event_type.as_str() {
            "aiMessage.appended" => {
                if let Some(message) = str_of(p, "messageId") {
                    attachments.insert(message, message_attachments_json(p));
                }
                if let Some(conversation) = str_of(p, "conversationId") {
                    cleared.insert(conversation, None);
                }
            }
            "aiConversation.cleared" => {
                if let Some(conversation) = str_of(p, "conversationId") {
                    cleared.insert(conversation, Some(event_time(ev)));
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    for (message, json) in &attachments {
        tx.execute(
            "UPDATE ai_messages SET attachments_json = ?2
              WHERE id = ?1 AND error IS NULL AND attachments_json IS NOT ?2",
            params![message, json],
        )?;
    }
    for (conversation, at) in &cleared {
        tx.execute(
            "UPDATE ai_conversations SET cleared_at = ?2
              WHERE id = ?1 AND cleared_at IS NOT NULL AND cleared_at IS NOT ?2",
            params![conversation, at],
        )?;
    }
    Ok(())
}

/// Accumulating reading-time projection. Safe because `commit_events` applies
/// only events the log accepted as NEW, and rebuild starts from empty tables —
/// the same event can never be added twice. `localDay` / `localHour` are
/// stamped by the RECORDING device; deriving them here would shift history
/// when a rebuild runs in another timezone (see the event contract in
/// @read-aware/core).
fn apply_reading_time(
    tx: &Transaction<'_>,
    book_id: &str,
    ms: i64,
    started_at: i64,
    ended_at: i64,
    local_day: Option<String>,
    local_hour: Option<i64>,
) -> Result<(), CommandError> {
    tx.execute(
        "INSERT INTO reading_time_totals (book_id, total_ms, first_started_at, last_read_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(book_id) DO UPDATE SET
            total_ms = total_ms + excluded.total_ms,
            first_started_at = MIN(COALESCE(first_started_at, excluded.first_started_at),
                                   excluded.first_started_at),
            last_read_at = MAX(COALESCE(last_read_at, excluded.last_read_at),
                               excluded.last_read_at)",
        params![book_id, ms, started_at, ended_at],
    )?;
    if let Some(day) = local_day {
        tx.execute(
            "INSERT INTO reading_time_daily (book_id, local_day, ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(book_id, local_day) DO UPDATE SET ms = ms + excluded.ms",
            params![book_id, day, ms],
        )?;
    }
    if let Some(hour) = local_hour {
        tx.execute(
            "INSERT INTO reading_time_hourly (book_id, local_hour, ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(book_id, local_hour) DO UPDATE SET ms = ms + excluded.ms",
            params![book_id, hour, ms],
        )?;
    }
    Ok(())
}

/// Blob bootstrap contract (docs/architecture/data-model.md): an event that references a
/// blob key must leave a `blob_objects` manifest row behind, so a fresh device
/// replaying the log learns the blob exists remotely before any bytes arrive.
/// `storage_uri` stays NULL — "known, not fetched" — which readers treat as a
/// cache miss, never an error; the blob fetcher fills in the bytes lazily.
///
/// `INSERT OR IGNORE`, deliberately: on the device that already holds the
/// bytes, the registry row (with its real `storage_uri`, size, and hash) was
/// written by `put_blob` and must not be touched. `blob_objects` is
/// [device-local], excluded from rebuild's wipe and from the drift check, so
/// replaying this upsert over an existing row is always a no-op.
/// The registry row of a chosen or provided cover image. Unlike other
/// manifests, a tombstone left by this device's cleanup (the image was
/// replaced here) comes back when an event names the image again: the key
/// is on record once more, so sync fetches it and a backup must hold it.
fn ensure_cover_manifest(tx: &Transaction<'_>, key: &str, at: &str) -> Result<(), CommandError> {
    ensure_blob_manifest(tx, key, None, None, None, at)?;
    tx.execute(
        "UPDATE blob_objects SET deleted_at = NULL
          WHERE key = ?1 AND deleted_at IS NOT NULL AND storage_uri IS NULL",
        params![key],
    )?;
    Ok(())
}

fn ensure_blob_manifest(
    tx: &Transaction<'_>,
    key: &str,
    mime_type: Option<&str>,
    byte_size: Option<i64>,
    sha256: Option<&str>,
    at: &str,
) -> Result<(), CommandError> {
    let (kind, sync_required) = super::blob_kind(key);
    tx.execute(
        "INSERT OR IGNORE INTO blob_objects
            (key, kind, mime_type, byte_size, sha256, storage_uri, sync_required, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7)",
        params![
            key,
            kind,
            mime_type,
            byte_size,
            sha256,
            sync_required as i64,
            at
        ],
    )?;
    Ok(())
}

/// When an annotation was made, for one imported from another reading app:
/// the payload's `createdAt` when it is a UTC timestamp in the form
/// `toISOString` writes and not later than the event; the event's own time
/// otherwise. The event keeps its own time either way.
fn recorded_time(payload: &Value, at: &str) -> String {
    let Some(value) = payload.get("createdAt").and_then(Value::as_str) else {
        return at.to_string();
    };
    let b = value.as_bytes();
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        b.get(range.clone())
            .filter(|part| part.iter().all(u8::is_ascii_digit))
            .map(|_| value[range].parse().unwrap_or(u32::MAX))
    };
    let shaped = b.len() == 24
        && [
            (4, b'-'),
            (7, b'-'),
            (10, b'T'),
            (13, b':'),
            (16, b':'),
            (19, b'.'),
            (23, b'Z'),
        ]
        .iter()
        .all(|(i, c)| b[*i] == *c);
    let valid = shaped
        && digits(0..4).is_some_and(|y| y >= 1990)
        && digits(5..7).is_some_and(|m| (1..=12).contains(&m))
        && digits(8..10).is_some_and(|d| (1..=31).contains(&d))
        && digits(11..13).is_some_and(|h| h < 24)
        && digits(14..16).is_some_and(|m| m < 60)
        && digits(17..19).is_some_and(|s| s < 60)
        && digits(20..23).is_some();
    // Both are fixed-width UTC timestamps, so they compare as text.
    if valid && at.len() == 24 && at.ends_with('Z') && value <= at {
        value.to_string()
    } else {
        at.to_string()
    }
}

/// Point the source ranges of `merged`'s annotations at `keep`, the record
/// they move to. A range names the book its annotation belongs to
/// (`annotation_range::source_json` admits no other), and a merge joins two
/// records of one content, so the range itself still holds.
fn retarget_annotation_ranges(
    tx: &Transaction<'_>,
    merged: &str,
    keep: &str,
) -> Result<(), CommandError> {
    let rows = {
        let mut stmt = tx.prepare(
            "SELECT id, range_json FROM annotations
              WHERE book_id = ?1 AND range_json IS NOT NULL",
        )?;
        let rows = stmt
            .query_map(params![merged], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    for (id, json) in rows {
        let mut range: Value = serde_json::from_str(&json)?;
        let Some(object) = range.as_object_mut() else {
            continue;
        };
        if object.get("bookId").and_then(Value::as_str) != Some(merged) {
            continue;
        }
        object.insert("bookId".into(), Value::String(keep.to_string()));
        tx.execute(
            "UPDATE annotations SET range_json = ?2 WHERE id = ?1",
            params![id, serde_json::to_string(&range)?],
        )?;
    }
    Ok(())
}

/// Shared upsert for the three annotation kinds. `text` is the anchored passage;
/// `content` carries a note's body (None for highlights/asks).
#[allow(clippy::too_many_arguments)]
fn upsert_annotation(
    tx: &Transaction<'_>,
    id: &str,
    book_id: &str,
    kind: &str,
    payload: &Value,
    text: String,
    content: Option<String>,
    at: &str,
) -> Result<(), CommandError> {
    let range = super::annotation_range::source_json(payload, book_id)?;
    let created = if kind == "ask" {
        at.to_string()
    } else {
        recorded_time(payload, at)
    };
    tx.execute(
        "INSERT INTO annotations
            (id, book_id, type, cfi_range, chapter_href, text, color, style,
             content, created_at, updated_at, range_json)
         SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10,?11
          WHERE EXISTS (SELECT 1 FROM books WHERE id = ?2)
         ON CONFLICT(id) DO UPDATE SET
            book_id=excluded.book_id, type=excluded.type, cfi_range=excluded.cfi_range,
            chapter_href=excluded.chapter_href, text=excluded.text,
            color=excluded.color, style=excluded.style, content=excluded.content,
            updated_at=excluded.updated_at, range_json=excluded.range_json",
        params![
            id,
            book_id,
            kind,
            str_of(payload, "anchor"),
            str_of(payload, "chapterHref"),
            text,
            str_of(payload, "color"),
            str_of(payload, "style"),
            content,
            created,
            range,
        ],
    )?;
    Ok(())
}

/// How a projection table relates to the log: what a fresh replay must
/// reproduce, and what is this device's own state on its rows.
///
/// Not every column in a projection table is event-derived, and pretending
/// otherwise would make the consistency check cry wolf forever. Each spec names
/// the parts that SHOULD match, so drift means a real recording failure. The
/// rest — the local columns and the local-only rows — is the table's local
/// layer: nothing in the log describes it, so no replay can rebuild it, and
/// every path that replaces the projections keeps it across the replay
/// (`local_layer.rs`) by the rules below.
pub struct DiffSpec {
    pub table: &'static str,
    /// Columns excluded from the comparison because nothing in the log
    /// describes them (local caches and UI-only state). After a replay a row
    /// takes back this device's values, as long as the log still has it.
    pub local_columns: &'static [&'static str],
    /// Restricts the comparison to rows the log is supposed to describe. The
    /// rows outside it are local-only: a replay puts back this device's own,
    /// subject to `local_rows_kept_when`.
    pub domain_rows: Option<&'static str>,
    /// Of `local_columns`, the times of activity on the row: after a replay
    /// the later of this device's value and the replayed one stands, so a
    /// peer's newer activity the replay merged is not moved back.
    pub later_local_columns: &'static [&'static str],
    /// When a local-only row comes back after a replay: an SQL condition on
    /// the row (as `kept`) and the replayed tables. None: always.
    pub local_rows_kept_when: Option<&'static str>,
}

impl DiffSpec {
    /// A table every column and row of which the log describes.
    pub const fn derived(table: &'static str) -> Self {
        DiffSpec {
            table,
            local_columns: &[],
            domain_rows: None,
            later_local_columns: &[],
            local_rows_kept_when: None,
        }
    }

    /// Whether this device holds state of its own on the table's rows.
    pub fn has_local_layer(&self) -> bool {
        !self.local_columns.is_empty() || self.domain_rows.is_some()
    }
}

/// Projection tables `apply_event` owns, in a safe truncation order. A rebuild
/// clears exactly these — device-local state (app_kv, local_device, the blob
/// registry, plugins' local documents) is NOT derived from the log and must survive.
pub const DERIVED_TABLES: &[&str] = &[
    "onboarding_receipts",
    "context_bundle_items",
    "context_bundles",
    "entity_aliases",
    "entity_redirects",
    "entities",
    "user_profile",
    "annotations",
    "bookmarks",
    "reminders",
    "book_metadata",
    "book_tags",
    "book_covers",
    "books",
    "collections",
    "ai_message_marks",
    "ai_messages",
    "ai_conversations",
    "memories",
    "reading_time_totals",
    "reading_time_daily",
    "reading_time_hourly",
    "synced_preferences",
    "synced_plugin_documents",
    "book_aliases",
    "chapter_digests",
    "user_fonts",
];

pub const DIFF_SPECS: &[DiffSpec] = &[
    DiffSpec::derived("onboarding_receipts"),
    DiffSpec::derived("context_bundles"),
    DiffSpec::derived("context_bundle_items"),
    DiffSpec::derived("user_profile"),
    DiffSpec::derived("entities"),
    DiffSpec::derived("entity_aliases"),
    DiffSpec::derived("entity_redirects"),
    DiffSpec::derived("annotations"),
    DiffSpec::derived("bookmarks"),
    DiffSpec::derived("reminders"),
    DiffSpec::derived("book_metadata"),
    DiffSpec::derived("book_tags"),
    DiffSpec::derived("book_covers"),
    DiffSpec::derived("books"),
    DiffSpec::derived("collections"),
    DiffSpec {
        table: "ai_messages",
        // `parts_json` holds the assistant's rendered structure (tool calls
        // and their outcomes, reasoning, citations) and `error` (with its
        // `error_code`) marks a failed turn — presentation state layered on
        // the message, which the log records by role/content/attachments.
        // `seq` is a device-local display hint: events carry the saving
        // device's array index, but after a multi-device merge the next local
        // save renumbers the interleaved transcript (`ai_chat_commit`), so
        // live and replayed seq legitimately disagree. Those are the only
        // columns the save writes outside `apply_event`.
        local_columns: &["parts_json", "error", "error_code", "seq"],
        // Error stubs are this device's transient UX (a retry replaces them),
        // never a conversation fact, so a replay does not produce them.
        domain_rows: Some("error IS NULL"),
        later_local_columns: &[],
        // A failed turn follows the question it answered: it comes back while
        // its conversation still has a message from before it. A clear
        // (here or on a peer) takes every such message, and the stub with it.
        local_rows_kept_when: Some(
            "EXISTS (SELECT 1 FROM ai_messages m
                      WHERE m.conversation_id = kept.conversation_id
                        AND m.error IS NULL AND m.created_at <= kept.created_at)",
        ),
    },
    DiffSpec::derived("ai_message_marks"),
    DiffSpec {
        table: "ai_conversations",
        // Bumped by this device's saves (`ai_chat_commit`), which order the
        // thread list; the log's messages and clears move it too.
        local_columns: &["updated_at"],
        domain_rows: None,
        later_local_columns: &["updated_at"],
        local_rows_kept_when: None,
    },
    DiffSpec::derived("memories"),
    DiffSpec::derived("reading_time_totals"),
    DiffSpec::derived("reading_time_daily"),
    DiffSpec::derived("reading_time_hourly"),
    DiffSpec::derived("synced_preferences"),
    DiffSpec::derived("synced_plugin_documents"),
    DiffSpec::derived("book_aliases"),
    DiffSpec::derived("user_fonts"),
    DiffSpec::derived("chapter_digests"),
];
