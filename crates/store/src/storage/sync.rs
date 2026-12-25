//! The sync engine's local seams: outbox reads and acknowledgements, the
//! single-row `sync_profile`, and per-feed `sync_cursors`.
//!
//! The TS sync loop (apps/web/src/platform/sync/) drives everything; this
//! module only answers "what still owes the relay a push" and records what the
//! relay has confirmed. Nothing here talks to the network, and nothing here
//! writes a projection — the pull path lands through `apply_remote_events`.
use super::*;
use crate::error::CommandError;
use schemars::JsonSchema;

/// The engine's stable code for "the account is out of blob room"
/// (`ERR_SYNC_QUOTA` in @read-aware/core) — what a quota refusal leaves in
/// `blob_sync_state.last_error`, and what the re-queue below matches on.
pub const CODE_SYNC_QUOTA: &str = "sync/quota";

// ── sync_profile (single row) ────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncProfile {
    pub sync_enabled: bool,
    pub remote_account_id: Option<String>,
    /// Name of the secret-store slot holding the E2E master key — never the
    /// key itself (docs/archive/designs/sqlite-schema.sql: SQLite holds no key material).
    pub encryption_key_ref: Option<String>,
    pub last_push_at: Option<String>,
    pub last_pull_at: Option<String>,
}

pub fn sync_profile_get_inner(conn: &Connection) -> Result<SyncProfile, CommandError> {
    conn.query_row(
        "SELECT sync_enabled, remote_account_id, encryption_key_ref, last_push_at, last_pull_at
           FROM sync_profile WHERE id = 1",
        [],
        |row| {
            Ok(SyncProfile {
                sync_enabled: row.get::<_, i64>(0)? != 0,
                remote_account_id: row.get(1)?,
                encryption_key_ref: row.get(2)?,
                last_push_at: row.get(3)?,
                last_pull_at: row.get(4)?,
            })
        },
    )
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(SyncProfile::default()),
        other => Err(other.into()),
    })
}

pub fn sync_profile_set_inner(
    conn: &Connection,
    profile: &SyncProfile,
) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO sync_profile
            (id, sync_enabled, remote_account_id, encryption_key_ref,
             last_push_at, last_pull_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET
            sync_enabled = excluded.sync_enabled,
            remote_account_id = excluded.remote_account_id,
            encryption_key_ref = excluded.encryption_key_ref,
            last_push_at = excluded.last_push_at,
            last_pull_at = excluded.last_pull_at,
            updated_at = excluded.updated_at",
        params![
            profile.sync_enabled as i64,
            profile.remote_account_id,
            profile.encryption_key_ref,
            profile.last_push_at,
            profile.last_pull_at,
        ],
    )?;
    Ok(())
}

// ── sync_cursors (per feed) ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncCursor {
    pub feed_name: String,
    /// The relay's opaque cursor — for the "events" feed, the last merged
    /// server_seq as a string.
    pub remote_cursor: Option<String>,
    /// Highest HLC confirmed merged, for diagnostics and recovery.
    pub hlc: Option<Hlc>,
}

pub fn sync_cursor_get_inner(
    conn: &Connection,
    feed: &str,
) -> Result<Option<SyncCursor>, CommandError> {
    conn.query_row(
        "SELECT remote_cursor, hlc_wall_ms, hlc_counter, hlc_device
           FROM sync_cursors WHERE feed_name = ?1",
        params![feed],
        |row| {
            let wall: Option<i64> = row.get(1)?;
            Ok(SyncCursor {
                feed_name: feed.to_string(),
                remote_cursor: row.get(0)?,
                hlc: match wall {
                    Some(wall_ms) => Some(Hlc {
                        wall_ms,
                        counter: row.get(2)?,
                        device_id: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    }),
                    None => None,
                },
            })
        },
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(other.into()),
    })
}

pub fn sync_cursor_set_inner(conn: &Connection, cursor: &SyncCursor) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO sync_cursors
            (feed_name, remote_cursor, hlc_wall_ms, hlc_counter, hlc_device, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(feed_name) DO UPDATE SET
            remote_cursor = excluded.remote_cursor,
            hlc_wall_ms = excluded.hlc_wall_ms,
            hlc_counter = excluded.hlc_counter,
            hlc_device = excluded.hlc_device,
            updated_at = excluded.updated_at",
        params![
            cursor.feed_name,
            cursor.remote_cursor,
            cursor.hlc.as_ref().map(|h| h.wall_ms),
            cursor.hlc.as_ref().map(|h| h.counter),
            cursor.hlc.as_ref().map(|h| h.device_id.clone()),
        ],
    )?;
    Ok(())
}

// ── Event outbox ─────────────────────────────────────────────────────────────

/// Pushable events in HLC order. A live file-backed book must not appear on
/// another device before its original has a complete upload (or a verified
/// remote copy). Hold its import and book-scoped changes together, before
/// LIMIT, so unrelated work can drain even behind a quota refusal. The rows
/// still count as pending and prevent publishing a snapshot of the local shelf.
/// Retired books have no file left to upload; their history must drain through
/// the removal/merge. An already published book never blocks subsequent edits.
///
/// `after` pages the outbox by stamp: only events ordered after it. The push
/// pass passes the last stamp of each batch, so an event the relay refused
/// (still `failed`, still owed) cannot fill every page and hide the rest.
pub fn sync_outbox_events_inner(
    conn: &Connection,
    limit: i64,
    after: Option<&Hlc>,
) -> Result<Vec<EventRow>, CommandError> {
    let mut stmt = conn.prepare(
        "WITH missing_sources(book_id) AS MATERIALIZED (
             SELECT b.id FROM domain_events i
             JOIN event_sync_state s ON s.event_id = i.id
             JOIN books b ON b.id = json_extract(i.payload_json, '$.bookId')
             LEFT JOIN blob_sync_state bs ON bs.blob_key = 'bookfile:' || b.id
             WHERE i.type = 'book.imported' AND s.push_state <> 'synced'
               AND b.format <> 'virtual' AND bs.push_state IS NOT 'synced'
         ), waiting(book_id) AS MATERIALIZED (
             SELECT book_id FROM missing_sources
             UNION ALL
             -- A merged-away import would otherwise escape ahead of its
             -- blocked merge, exposing a second book with no original.
             SELECT merged_id FROM book_aliases
              WHERE keep_id IN (SELECT book_id FROM missing_sources)
         )
         SELECT de.* FROM domain_events de
             JOIN event_sync_state es ON es.event_id = de.id
             WHERE es.push_state IN ('pending','failed')
               AND (NOT EXISTS (SELECT 1 FROM waiting) OR
                    COALESCE(json_extract(de.payload_json, '$.bookId'),
                             json_extract(de.payload_json, '$.conversationId'),
                             CASE WHEN de.type = 'book.merged'
                                  THEN json_extract(de.payload_json, '$.keepId') END,
                             '') NOT IN (SELECT book_id FROM waiting))
               AND (?2 IS NULL OR
                    (de.hlc_wall_ms, de.hlc_counter, de.hlc_device) > (?2, ?3, ?4))
             ORDER BY de.hlc_wall_ms, de.hlc_counter, de.hlc_device
             LIMIT ?1",
    )?;
    let iter = stmt.query_map(
        params![
            limit,
            after.map(|h| h.wall_ms),
            after.map(|h| h.counter),
            after.map(|h| h.device_id.as_str()),
        ],
        events::row_to_event,
    )?;
    let mut out = Vec::new();
    for row in iter {
        out.push(row?);
    }
    Ok(out)
}

/// The relay confirmed these ids (with their assigned server_seq).
pub fn sync_mark_events_pushed_inner(
    conn: &mut Connection,
    assigned: &[(String, i64)],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for (event_id, seq) in assigned {
        tx.execute(
            "UPDATE event_sync_state
                SET push_state = 'synced', remote_id = ?2, last_error = NULL,
                    pushed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE event_id = ?1",
            params![event_id, seq.to_string()],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn sync_mark_events_failed_inner(
    conn: &mut Connection,
    event_ids: &[String],
    error: &str,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for event_id in event_ids {
        tx.execute(
            "UPDATE event_sync_state
                SET push_state = 'failed', last_error = ?2,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE event_id = ?1",
            params![event_id, error],
        )?;
    }
    tx.commit()?;
    Ok(())
}

// ── Blob outbox ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncBlobTask {
    pub key: String,
    pub byte_size: Option<i64>,
    pub mime_type: Option<String>,
    /// The digest recorded for the bytes; `None` on an old row without one.
    pub sha256: Option<String>,
}

fn blob_task(row: &rusqlite::Row) -> rusqlite::Result<SyncBlobTask> {
    Ok(SyncBlobTask {
        key: row.get(0)?,
        byte_size: row.get(1)?,
        mime_type: row.get(2)?,
        sha256: row.get(3)?,
    })
}

/// The content an answer from the relay is about. The reader can replace a
/// file while its bytes travel or the relay is being asked, and the answer
/// says nothing about the new ones (specs/sync/device-blobs.qnt).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlobVersion {
    pub key: String,
    pub sha256: Option<String>,
}

/// Blobs still owing the relay their bytes. `storage_uri IS NOT NULL` — a
/// manifest row from replay ("known remotely, not fetched") has nothing to
/// push; `sync_required = 1` — derivable caches never cross the wire.
///
/// Covers go first. They are tiny and they are what another device's shelf
/// paints; queued behind a multi-hundred-megabyte book file they would land
/// minutes after the book's row did, and the peer shelf would sit coverless
/// exactly that long.
pub fn sync_outbox_blobs_inner(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<SyncBlobTask>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT bo.key, bo.byte_size, bo.mime_type, bo.sha256 FROM blob_objects bo
             JOIN blob_sync_state bs ON bs.blob_key = bo.key
             WHERE bs.push_state IN ('pending','failed')
               AND bo.sync_required = 1
               AND bo.deleted_at IS NULL
               AND bo.storage_uri IS NOT NULL
             ORDER BY CASE WHEN bo.kind = 'cover_image' THEN 0 ELSE 1 END,
                      bs.updated_at
             LIMIT ?1",
    )?;
    let iter = stmt.query_map(params![limit], blob_task)?;
    let mut out = Vec::new();
    for row in iter {
        out.push(row?);
    }
    Ok(out)
}

/// Record what the relay answered about the bytes of `blobs`. A blob that
/// holds other bytes by now keeps the state its own write gave it.
pub fn sync_settle_blobs_inner(
    conn: &mut Connection,
    blobs: &[BlobVersion],
    state: &str,
    error: Option<&str>,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for blob in blobs {
        if holds_version(&tx, blob)? {
            write_blob_state(&tx, &blob.key, state, error)?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn holds_version(conn: &Connection, blob: &BlobVersion) -> Result<bool, CommandError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM blob_objects
                        WHERE key = ?1 AND deleted_at IS NULL AND sha256 IS ?2)",
        params![blob.key, blob.sha256],
        |row| row.get(0),
    )?)
}

/// Set the state of `keys`, whatever bytes they hold.
pub fn sync_mark_blobs_inner(
    conn: &mut Connection,
    keys: &[String],
    state: &str,
    error: Option<&str>,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for key in keys {
        write_blob_state(&tx, key, state, error)?;
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn write_blob_state(
    conn: &Connection,
    key: &str,
    state: &str,
    error: Option<&str>,
) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO blob_sync_state (blob_key, push_state, last_error, pushed_at, updated_at)
         VALUES (?1, ?2, ?3,
                 CASE WHEN ?2 = 'synced' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END,
                 strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(blob_key) DO UPDATE SET
            push_state = excluded.push_state,
            last_error = excluded.last_error,
            pushed_at = COALESCE(excluded.pushed_at, blob_sync_state.pushed_at),
            updated_at = excluded.updated_at",
        params![key, state, error],
    )?;
    Ok(())
}

/// Blobs the relay turned away for lack of ROOM (`rejected` with
/// `sync/quota`), in outbox order — covers first, then oldest first. A quota
/// refusal is a fact about the account at that moment, not about the blob:
/// once the account has headroom again (a book deleted, a tier bought) the
/// engine re-enqueues whatever now fits. Only blobs with local bytes: a
/// manifest row has nothing to push whatever the quota says.
pub fn sync_quota_rejected_blobs_inner(
    conn: &Connection,
) -> Result<Vec<SyncBlobTask>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT bo.key, bo.byte_size, bo.mime_type, bo.sha256 FROM blob_objects bo
             JOIN blob_sync_state bs ON bs.blob_key = bo.key
             WHERE bs.push_state = 'rejected'
               AND bs.last_error = ?1
               AND bo.sync_required = 1
               AND bo.deleted_at IS NULL
               AND bo.storage_uri IS NOT NULL
             ORDER BY CASE WHEN bo.kind = 'cover_image' THEN 0 ELSE 1 END,
                      bs.updated_at",
    )?;
    let iter = stmt.query_map(params![CODE_SYNC_QUOTA], blob_task)?;
    let mut out = Vec::new();
    for row in iter {
        out.push(row?);
    }
    Ok(out)
}

/// What still owes the relay a push — the backlog numbers the sync-progress
/// surfaces show. Includes events waiting for their book file. COUNT-only:
/// the UI asks on every popover open, and shipping full rows to count them
/// would read the whole outbox each time.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutboxCounts {
    pub events: i64,
    pub blobs: i64,
    /// Rows whose mailbox status is unknown (after an account adoption); the
    /// engine's verify phase settles them into `synced` or `pending`.
    #[serde(default)]
    pub unverified_events: i64,
    #[serde(default)]
    pub unverified_blobs: i64,
}

pub fn sync_outbox_counts_inner(conn: &Connection) -> Result<SyncOutboxCounts, CommandError> {
    let events: i64 = conn.query_row(
        "SELECT COUNT(*) FROM event_sync_state WHERE push_state IN ('pending','failed')",
        [],
        |row| row.get(0),
    )?;
    let unverified_events: i64 = conn.query_row(
        "SELECT COUNT(*) FROM event_sync_state WHERE push_state = 'unverified'",
        [],
        |row| row.get(0),
    )?;
    let blobs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM blob_objects bo
             JOIN blob_sync_state bs ON bs.blob_key = bo.key
             WHERE bs.push_state IN ('pending','failed')
               AND bo.sync_required = 1
               AND bo.deleted_at IS NULL
               AND bo.storage_uri IS NOT NULL",
        [],
        |row| row.get(0),
    )?;
    let unverified_blobs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM blob_objects bo
             JOIN blob_sync_state bs ON bs.blob_key = bo.key
             WHERE bs.push_state = 'unverified'
               AND bo.sync_required = 1
               AND bo.deleted_at IS NULL
               AND bo.storage_uri IS NOT NULL",
        [],
        |row| row.get(0),
    )?;
    Ok(SyncOutboxCounts {
        events,
        blobs,
        unverified_events,
        unverified_blobs,
    })
}

// ── Verification (the `unverified` state) ────────────────────────────────────

/// Event ids whose mailbox status is unknown, oldest bookkeeping first.
pub fn sync_unverified_events_inner(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<String>, CommandError> {
    let mut stmt = conn.prepare(
        // Index order only: a reset stamps every row with the same
        // updated_at, and a tie-breaker would sort the whole backlog per page
        // (measured: 1M rows settled in 115 s with `, event_id`).
        "SELECT event_id FROM event_sync_state
          WHERE push_state = 'unverified'
          ORDER BY updated_at
          LIMIT ?1",
    )?;
    let ids = stmt
        .query_map(params![limit], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

/// The relay's answer for a batch of unverified ids: `known` ones are settled
/// as synced at their seq; `missing` ones owe a push and go `pending`. One
/// transaction, so a crash between the two halves cannot leave a batch half
/// settled against a stale answer.
pub fn sync_resolve_events_inner(
    conn: &mut Connection,
    known: &[(String, i64)],
    missing: &[String],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for (event_id, seq) in known {
        tx.execute(
            "UPDATE event_sync_state
                SET push_state = 'synced', remote_id = ?2, last_error = NULL,
                    pushed_at = COALESCE(pushed_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE event_id = ?1 AND push_state = 'unverified'",
            params![event_id, seq.to_string()],
        )?;
    }
    for event_id in missing {
        tx.execute(
            "UPDATE event_sync_state
                SET push_state = 'pending', remote_id = NULL, pushed_at = NULL,
                    last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE event_id = ?1 AND push_state = 'unverified'",
            params![event_id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Blobs whose mailbox status is unknown and that this device could push
/// (bytes present, user data). Same shape as the outbox so the engine can
/// HEAD them with the byte size in hand.
pub fn sync_unverified_blobs_inner(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<SyncBlobTask>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT bo.key, bo.byte_size, bo.mime_type, bo.sha256 FROM blob_objects bo
           JOIN blob_sync_state bs ON bs.blob_key = bo.key
          WHERE bs.push_state = 'unverified'
            AND bo.sync_required = 1
            AND bo.deleted_at IS NULL
            AND bo.storage_uri IS NOT NULL
          ORDER BY bs.updated_at
          LIMIT ?1",
    )?;
    let rows = stmt
        .query_map(params![limit], blob_task)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Settle unverified blobs: `present` (the relay holds matching bytes) become
/// synced if they still hold the bytes asked about, `absent` go pending
/// whatever they hold. Manifest-only rows (no local bytes) that turn
/// out absent stay out of the outbox regardless — there is nothing to push.
pub fn sync_resolve_blobs_inner(
    conn: &mut Connection,
    present: &[BlobVersion],
    absent: &[String],
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    for blob in present {
        if !holds_version(&tx, blob)? {
            continue;
        }
        tx.execute(
            "UPDATE blob_sync_state
                SET push_state = 'synced', last_error = NULL,
                    pushed_at = COALESCE(pushed_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE blob_key = ?1 AND push_state = 'unverified'",
            params![blob.key],
        )?;
    }
    for key in absent {
        tx.execute(
            "UPDATE blob_sync_state
                SET push_state = 'pending', pushed_at = NULL, last_error = NULL,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE blob_key = ?1 AND push_state = 'unverified'",
            params![key],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// One book whose file the relay doesn't (yet) hold, for the Data & Sync
/// panel's per-book listing. `push_state` says why: `pending` waits its turn,
/// `failed` retries, `rejected` is the relay's final word (`last_error`
/// carries its reason — today that means the account quota). `local_bytes`
/// distinguishes "this device has the file and owes the upload" from a
/// manifest-only ghost that some OTHER device still owes.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncBookBacklogRow {
    pub book_id: String,
    pub title: String,
    pub byte_size: Option<i64>,
    pub push_state: String,
    pub last_error: Option<String>,
    pub local_bytes: bool,
}

// ── Account adoption (the bookkeeping ↔ account binding) ─────────────────────

/// Bind the local sync bookkeeping to `account_id`, resetting it first if it
/// belongs to a different account (or to none — a pre-v14 database that was
/// not connected when v26 backfilled the column).
///
/// Everything in `event_sync_state` / `blob_sync_state` / `sync_cursors` is
/// per-mailbox state: "what THIS account's relay has confirmed". A different
/// account's mailbox has confirmed nothing we know of, so on a mismatch every
/// event the log holds — locally authored AND merged from other devices under
/// the old account — and every syncable blob become `unverified`, and the
/// pull cursor rewinds to zero. `unverified` is not `pending`: the engine asks
/// the relay which ids / keys it already holds (`/v1/events/have`, blob HEAD)
/// and only what is genuinely absent is pushed — so a reconnect costs a few
/// index round-trips, never a re-upload of the library. One transaction: a
/// crash mid-reset must not leave half the log marked pushed against the
/// wrong account.
///
/// Returns whether a reset ran (same-account reconnects are a no-op).
pub fn sync_adopt_account_inner(
    conn: &mut Connection,
    account_id: &str,
) -> Result<bool, CommandError> {
    let current: Option<String> = conn
        .query_row(
            "SELECT bookkeeping_account_id FROM sync_profile WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(CommandError::from(other)),
        })?;
    if current.as_deref() == Some(account_id) {
        return Ok(false);
    }
    let tx = conn.transaction()?;
    tx.execute_batch(
        "INSERT OR IGNORE INTO event_sync_state (event_id, updated_at)
             SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM domain_events;
         UPDATE event_sync_state
            SET push_state = 'unverified', remote_id = NULL, pushed_at = NULL,
                last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
         INSERT OR IGNORE INTO blob_sync_state (blob_key, updated_at)
             SELECT key, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM blob_objects
              WHERE sync_required = 1 AND deleted_at IS NULL;
         UPDATE blob_sync_state
            SET push_state = 'unverified', remote_uri = NULL, pushed_at = NULL,
                last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
         DELETE FROM sync_cursors;",
    )?;
    tx.execute(
        "INSERT INTO sync_profile (id, bookkeeping_account_id, updated_at)
         VALUES (1, ?1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET
            bookkeeping_account_id = excluded.bookkeeping_account_id,
            last_push_at = NULL,
            last_pull_at = NULL,
            updated_at = excluded.updated_at",
        params![account_id],
    )?;
    tx.commit()?;
    Ok(true)
}
