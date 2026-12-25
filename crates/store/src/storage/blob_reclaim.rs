//! Relay-space reclamation, the store's half (the engine's half is
//! apps/web/src/platform/sync/blob-reclaim.ts).
//!
//! The relay holds ciphertext under opaque keys and cannot tell which of them
//! the library still uses, so the decision is made here, from the projections
//! the event log derives. Two device-local inputs:
//!
//!  - `blob_remote_release`: keys this device tombstoned (the book, cover and
//!    font releases), queued by trigger (schema v70). A key revived here
//!    leaves the queue the same way.
//!  - The relay's deletion feed, which the engine hands to
//!    [`sync_apply_blob_deletions_inner`].
//!
//! A key is releasable only while no projection names it: a removed book's
//! file and covers stay pinned while a merge keeper holds them, a cover image
//! while a book shows or keeps it, a font file while the font exists. An
//! oversized event's body (`eventbody:`) is never released, and nothing is
//! while the log holds an event the projections do not reflect yet. Keys of
//! a kind this build does not know are never released — a newer build may
//! name them in events this one ignores.
use super::*;
use crate::covers::is_image_cover_key;
use crate::error::CommandError;
use rusqlite::OptionalExtension;

/// The deletion feed's row in `sync_cursors`; an account adoption rewinds it
/// with the event feed's.
pub const BLOB_DELETIONS_FEED: &str = "blob-deletions";

/// Whether the current projections name `key` (see the module docs).
pub(super) fn blob_key_referenced(conn: &Connection, key: &str) -> Result<bool, CommandError> {
    let named_as_cover = || -> Result<bool, CommandError> {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE cover_blob_key = ?1)
                 OR EXISTS(SELECT 1 FROM book_covers WHERE blob_key = ?1)",
            params![key],
            |row| row.get(0),
        )?)
    };
    // A book's own files live as long as it does — or, merged away, as long
    // as its keeper does (library_cleanup's rule).
    let book_pinned = |book_id: &str| -> Result<bool, CommandError> {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)
                 OR EXISTS(SELECT 1 FROM book_aliases a JOIN books b ON b.id = a.keep_id
                            WHERE a.merged_id = ?1)",
            params![book_id],
            |row| row.get(0),
        )?)
    };
    let Some((prefix, rest)) = key.split_once(':') else {
        return Ok(true);
    };
    match prefix {
        "bookfile" => book_pinned(rest),
        "cover" => {
            // An image cover (`cover:<bookId>:<sha256>`) lives while a source
            // keeps it; the file's cover (`cover:<bookId>`) while its book does.
            // Any other shape is not one this build writes: keep it.
            match rest.rsplit_once(':') {
                Some((book_id, _)) if is_image_cover_key(book_id, key) => named_as_cover(),
                Some(_) => Ok(true),
                None => Ok(book_pinned(rest)? || named_as_cover()?),
            }
        }
        "userfont" => Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM user_fonts WHERE blob_key = ?1)",
            params![key],
            |row| row.get(0),
        )?),
        // An oversized event's encrypted body: the mailbox's reference
        // record needs it for as long as the event exists, which is always.
        "eventbody" => Ok(true),
        _ => Ok(true),
    }
}

/// Whether the projections cannot yet say what the log names: a rebuild is
/// pending, or the log holds events they do not reflect (dormant.rs) — one
/// this build cannot apply, or one held back until its time comes, may name a
/// key that looks unreferenced now.
fn projections_incomplete(conn: &Connection) -> Result<bool, CommandError> {
    if events::projections_stale_conn(conn)? {
        return Ok(true);
    }
    Ok(
        conn.query_row("SELECT EXISTS(SELECT 1 FROM dormant_events)", [], |row| {
            row.get(0)
        })?,
    )
}

/// Up to `limit` queued keys the relay may delete. Keys named again, or live
/// on this device again, leave the queue: they are no longer this device's to
/// release. Nothing while the projections are incomplete — what looks
/// unreferenced may be named once the rest of the log has taken effect.
pub fn sync_released_blobs_inner(
    conn: &mut Connection,
    limit: i64,
) -> Result<Vec<String>, CommandError> {
    if projections_incomplete(conn)? {
        return Ok(Vec::new());
    }
    let tx = conn.transaction()?;
    let queued: Vec<(String, bool)> = {
        let mut stmt = tx.prepare(
            "SELECT r.blob_key,
                    EXISTS(SELECT 1 FROM blob_objects bo
                            WHERE bo.key = r.blob_key AND bo.deleted_at IS NULL)
               FROM blob_remote_release r
              ORDER BY r.released_at, r.blob_key",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    let mut releasable = Vec::new();
    for (key, live) in queued {
        if live || blob_key_referenced(&tx, &key)? {
            tx.execute(
                "DELETE FROM blob_remote_release WHERE blob_key = ?1",
                params![key],
            )?;
        } else if (releasable.len() as i64) < limit {
            releasable.push(key);
        }
    }
    tx.commit()?;
    Ok(releasable)
}

/// The relay deleted these keys (or never held them): they leave the queue.
pub fn sync_mark_blobs_released_inner(
    conn: &mut Connection,
    keys: &[String],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for key in keys {
        tx.execute(
            "DELETE FROM blob_remote_release WHERE blob_key = ?1",
            params![key],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Rows whose bytes this device holds and believed the relay held: `synced`,
/// `unverified`, or refused for a reason that may not apply now (a size
/// refusal still does). `?1` narrows to one key; NULL selects them all.
const HELD_ON_RELAY_SQL: &str = "SELECT bo.key FROM blob_objects bo
       JOIN blob_sync_state bs ON bs.blob_key = bo.key
      WHERE (?1 IS NULL OR bo.key = ?1) AND bo.deleted_at IS NULL
        AND bo.storage_uri IS NOT NULL AND bo.sync_required = 1
        AND (bs.push_state IN ('synced','unverified')
             OR (bs.push_state = 'rejected' AND bs.last_error IS NOT 'sync/file-too-large'))";

/// A page of the relay's deletion feed reached this device: settle the relay
/// bookkeeping of `keys` (rows outside [`HELD_ON_RELAY_SQL`] are left alone)
/// and move the feed's cursor to `cursor`, in one transaction. A download
/// landing between the two would otherwise read the new cursor, or the old
/// state, and take a deleted file for one the relay holds
/// (specs/sync/device-blobs.qnt). With `missed`, the relay pruned deletions
/// this device had not read (its feed is capped), so every key it believed
/// the relay held is settled as possibly deleted.
///
/// A key this device holds bytes for and believed the relay held goes back to
/// `unverified` while a projection still names it — another device deleted it
/// while this one named it again, and the verify phase re-uploads it if it is
/// really gone. A key nothing names here forgets its relay bookkeeping
/// instead: its bytes await this device's own release, and a later re-put of
/// the same content asks the relay before trusting it. Returns how many went
/// back to verification.
pub fn sync_apply_blob_deletions_inner(
    conn: &mut Connection,
    keys: &[String],
    missed: bool,
    cursor: i64,
) -> Result<i64, CommandError> {
    // Incomplete projections cannot say what is unreferenced: verify everything.
    let stale = projections_incomplete(conn)?;
    let tx = conn.transaction()?;
    let held: Vec<String> = if missed {
        let mut stmt = tx.prepare(HELD_ON_RELAY_SQL)?;
        let rows = stmt.query_map(params![Option::<String>::None], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    } else {
        let mut held = Vec::new();
        for key in keys {
            held.extend(
                tx.query_row(HELD_ON_RELAY_SQL, params![key], |row| row.get(0))
                    .optional()?,
            );
        }
        held
    };
    let mut reverified = 0;
    for key in &held {
        if stale || blob_key_referenced(&tx, key)? {
            tx.execute(
                "UPDATE blob_sync_state
                    SET push_state = 'unverified', pushed_at = NULL, last_error = NULL,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                  WHERE blob_key = ?1",
                params![key],
            )?;
            reverified += 1;
        } else {
            tx.execute(
                "DELETE FROM blob_sync_state WHERE blob_key = ?1",
                params![key],
            )?;
        }
    }
    sync_cursor_set_inner(
        &tx,
        &SyncCursor {
            feed_name: BLOB_DELETIONS_FEED.to_string(),
            remote_cursor: Some(cursor.to_string()),
            hlc: None,
        },
    )?;
    tx.commit()?;
    Ok(reverified)
}

#[cfg(test)]
#[path = "blob_reclaim_tests.rs"]
mod tests;
