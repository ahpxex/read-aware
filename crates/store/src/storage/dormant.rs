//! Dormant events: facts the log holds that the projections do not reflect
//! yet, and the rule that brings them in once they can be.
//!
//! An event enters the log whenever it arrives — it is a fact some device
//! recorded, and the relay or a transport has already moved past it. Whether
//! it can change the projections HERE is a separate question with two
//! answers that can only improve with time:
//!
//!   - **`unsupported`** — this build cannot apply it: a type it has never
//!     heard of, or a known type whose payload it cannot read (a field it
//!     requires is missing, an enum value it does not know, a value its schema
//!     refuses). A newer device wrote it. Refusing the whole pulled page over
//!     it would roll back every other event in the page and stall the pull
//!     cursor on it forever, so an older phone would stop syncing the day an
//!     updated desktop wrote a new variant. Instead the event stays in the log
//!     and the rest of the page lands; once an update can apply it, `wake`
//!     replays it into place, in log order.
//!   - **`ahead`** — its stamp is further ahead of every clock this device can
//!     trust than any honest clock skew explains (`MAX_CLOCK_DRIFT_MS`): a
//!     device whose date was set years into the future. Applying it would
//!     let it win every last-writer-wins comparison until real time catches
//!     up, and every local write after it would have to sort after it too —
//!     which is how one bad clock used to drag every device's clock along.
//!     It takes effect when its time comes (see `is_ahead`).
//!
//! Storage failures (I/O, a locked or corrupt database) are NOT dormancy: they
//! abort the merge loudly, as before, so a broken store never quietly skips
//! facts. A remote payload cannot be corrupt in transit — the sync envelope's
//! AEAD authenticates every byte — so whatever reaches `apply_event` and fails
//! its validation is an event this build cannot interpret.
//!
//! `dormant_events` is derived from the log like a projection: the replay
//! wipes and rewrites it (`replay_into`), checkpoints carry it with the tables
//! it explains, and it is never synced. Its rows are excluded from the
//! frontier that local stamps must follow (`in_effect_frontier`), so a
//! far-future stamp in the log never pulls this device's clock along.
use super::*;
use crate::error::CommandError;
use rusqlite::OptionalExtension;

/// The furthest a remote stamp may run ahead of this device's trusted time and
/// still take effect — and, equally, the furthest observing one may move the
/// local hybrid logical clock past the wall clock (`apps/web/src/platform/
/// hlc.ts` uses the same bound). A day absorbs every honest skew between
/// consumer devices (an hours-wrong timezone, a drifted clock with network
/// time off), so a merely sloppy clock never delays sync; what it stops is a
/// date set months or years ahead poisoning every device's clock for good.
pub const MAX_CLOCK_DRIFT_MS: i64 = 24 * 60 * 60 * 1000;

pub const REASON_UNSUPPORTED: &str = "unsupported";
pub const REASON_AHEAD: &str = "ahead";

/// Tables that are derived from the log alongside the projections without
/// being projections themselves: the replay wipes them and checkpoints carry
/// them, but they are not domain state (a full backup rebuilds them).
pub const REPLAY_STATE_TABLES: &[&str] = &["dormant_events"];

#[cfg(test)]
thread_local! {
    static WALL_NOW_OVERRIDE: std::cell::Cell<Option<i64>> = const { std::cell::Cell::new(None) };
}

/// Pin `wall_now` for the current test thread (None restores the real clock).
#[cfg(test)]
pub fn set_wall_now_for_test(now: Option<i64>) {
    WALL_NOW_OVERRIDE.with(|cell| cell.set(now));
}

/// This device's wall clock in epoch milliseconds. A clock before 1970 reads
/// as 0: the rules below then lean on the log's own evidence instead.
pub fn wall_now() -> i64 {
    #[cfg(test)]
    if let Some(now) = WALL_NOW_OVERRIDE.with(|cell| cell.get()) {
        return now;
    }
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// What applying one logged event came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// A projection row changed.
    Changed,
    /// Applied, but nothing it names exists or differs.
    Unchanged,
    /// Logged, not applied yet (`dormant_events` says why).
    Dormant,
}

/// A failure that means the store itself is unwell rather than the event
/// unreadable: the lock, the disk, the database. A constraint the schema
/// refuses is the event's value, not the store's health.
pub fn is_storage_failure(error: &CommandError) -> bool {
    let code = error.code.as_str();
    code == crate::error::CODE_DB_LOCKED
        || code.starts_with("fs/")
        || (code == crate::error::CODE_DB_ERROR && !error.message.contains("constraint failed"))
}

/// Note `ev` as dormant for `reason` (replacing any earlier verdict).
pub fn record(
    conn: &Connection,
    ev: &EventRow,
    reason: &str,
    detail: &str,
) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO dormant_events
            (event_id, event_type, reason, detail, hlc_wall_ms, hlc_counter, hlc_device)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(event_id) DO UPDATE SET
            reason = excluded.reason, detail = excluded.detail",
        params![
            ev.id,
            ev.event_type,
            reason,
            detail,
            ev.hlc.wall_ms,
            ev.hlc.counter,
            ev.hlc.device_id
        ],
    )?;
    Ok(())
}

fn is_dormant(conn: &Connection, event_id: &str) -> Result<bool, CommandError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM dormant_events WHERE event_id = ?1)",
        [event_id],
        |row| row.get(0),
    )?)
}

/// The newest stamp among the events the projections reflect: what every new
/// local stamp must sort after, and what a merge must extend to be applied
/// incrementally. Dormant events are left out — a far-future stamp must not
/// drag this device's clock, and an event that is not applied cannot be
/// overtaken by one that is.
pub fn in_effect_frontier(conn: &Connection) -> Result<Option<(i64, i64, String)>, CommandError> {
    Ok(conn
        .query_row(
            "SELECT d.hlc_wall_ms, d.hlc_counter, d.hlc_device FROM domain_events d
              WHERE NOT EXISTS (SELECT 1 FROM dormant_events z WHERE z.event_id = d.id)
              ORDER BY d.hlc_wall_ms DESC, d.hlc_counter DESC, d.hlc_device DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?)
}

/// Is `ev` too far ahead of every clock this device can trust to take effect
/// at `now`?
///
/// Only a stamp beyond `now + MAX_CLOCK_DRIFT_MS` is a candidate; then the log
/// is asked for a second opinion, because this device's own clock may be the
/// wrong one (a tablet booted to 1970 sees every real event as "ahead"). The
/// newest event in effect from ANY OTHER device, within that bound, is the
/// reference: the stamp is ahead only when it also outruns that reference by
/// more than the drift. A log with no such evidence never holds anything back
/// — data is never hidden on this device's clock alone. Events past the bound
/// all sort after `ev`'s predecessors, so a merge and a replay that reach `ev`
/// ask the same question of the same rows.
pub fn is_ahead(conn: &Connection, ev: &EventRow, now: i64) -> Result<bool, CommandError> {
    let bound = now.saturating_add(MAX_CLOCK_DRIFT_MS);
    if ev.hlc.wall_ms <= bound {
        return Ok(false);
    }
    let reference: Option<i64> = conn
        .query_row(
            "SELECT d.hlc_wall_ms FROM domain_events d
              WHERE d.hlc_wall_ms <= ?1 AND d.hlc_device != ?2
                AND NOT EXISTS (SELECT 1 FROM dormant_events z WHERE z.event_id = d.id)
              ORDER BY d.hlc_wall_ms DESC, d.hlc_counter DESC, d.hlc_device DESC LIMIT 1",
            params![bound, ev.hlc.device_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match reference {
        None => false,
        Some(reference) => ev.hlc.wall_ms > now.max(reference).saturating_add(MAX_CLOCK_DRIFT_MS),
    })
}

/// Apply one logged event the way a merge or a replay must: too far ahead, it
/// waits; unreadable by this build, it waits; a storage failure aborts. The
/// event's effect lands whole or not at all (a savepoint), so a payload that
/// fails halfway through its handler leaves nothing behind.
pub fn apply_logged(
    tx: &Transaction<'_>,
    ev: &EventRow,
    now: i64,
) -> Result<Outcome, CommandError> {
    if is_ahead(tx, ev, now)? {
        log::warn!(
            "event {} ({}) is stamped {} ms past this device's trusted time; it takes effect when that time comes",
            ev.id,
            ev.event_type,
            ev.hlc.wall_ms - now
        );
        record(tx, ev, REASON_AHEAD, "")?;
        return Ok(Outcome::Dormant);
    }
    tx.execute_batch("SAVEPOINT ra_apply_logged")?;
    let applied = tx
        .execute("DELETE FROM dormant_events WHERE event_id = ?1", [&ev.id])
        .map_err(CommandError::from)
        .and_then(|_| apply::apply_event(tx, ev));
    match applied {
        Ok(changed) => {
            tx.execute_batch("RELEASE ra_apply_logged")?;
            // An unknown type notes itself as dormant and reports no change.
            if !changed && is_dormant(tx, &ev.id)? {
                return Ok(Outcome::Dormant);
            }
            Ok(if changed {
                Outcome::Changed
            } else {
                Outcome::Unchanged
            })
        }
        Err(error) => {
            tx.execute_batch("ROLLBACK TO ra_apply_logged; RELEASE ra_apply_logged")?;
            if is_storage_failure(&error) {
                return Err(error);
            }
            log::warn!(
                "event {} ({}) cannot be applied by this version and stays in the log until an update can: {}",
                ev.id,
                ev.event_type,
                error.message
            );
            record(tx, ev, REASON_UNSUPPORTED, &error.message)?;
            Ok(Outcome::Dormant)
        }
    }
}

fn event_by_id(conn: &Connection, id: &str) -> Result<Option<EventRow>, CommandError> {
    Ok(conn
        .query_row(
            "SELECT * FROM domain_events WHERE id = ?1",
            [id],
            events::row_to_event,
        )
        .optional()?)
}

/// The ids of the dormant events of `event_type`.
fn dormant_of_type(conn: &Connection, event_type: &str) -> Result<Vec<String>, CommandError> {
    let mut stmt = conn.prepare("SELECT event_id FROM dormant_events WHERE event_type = ?1")?;
    let rows = stmt.query_map([event_type], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Would this build apply `ev` now? Tried inside a savepoint that is always
/// rolled back, so the probe changes nothing.
fn applies_now(tx: &Transaction<'_>, ev: &EventRow) -> Result<bool, CommandError> {
    tx.execute_batch("SAVEPOINT ra_wake_probe")?;
    let outcome = tx
        .execute("DELETE FROM dormant_events WHERE event_id = ?1", [&ev.id])
        .map_err(CommandError::from)
        .and_then(|_| apply::apply_event(tx, ev))
        .and_then(|_| is_dormant(tx, &ev.id));
    tx.execute_batch("ROLLBACK TO ra_wake_probe; RELEASE ra_wake_probe")?;
    match outcome {
        Ok(still_dormant) => Ok(!still_dormant),
        Err(error) if is_storage_failure(&error) => Err(error),
        Err(_) => Ok(false),
    }
}

/// The earliest stamp from which the projections no longer match what the log
/// should contribute at `now`, if any:
///
///   - a dormant `ahead` event whose time has come;
///   - a dormant `unsupported` event this build can apply (one probe per
///     distinct failure, so a thousand events of one new variant cost one try;
///     a restored backup waits for its own chunks, so each one is tried);
///   - an event in effect that is now too far ahead — the device that wrote
///     it while its clock was set years ahead has had its clock put right, and
///     its own writes must wait like everyone else's.
fn earliest_to_settle(
    tx: &Transaction<'_>,
    now: i64,
) -> Result<Option<checkpoints::HlcKey>, CommandError> {
    let mut earliest: Option<checkpoints::HlcKey> = None;
    let mut consider = |key: checkpoints::HlcKey| {
        if earliest.as_ref().is_none_or(|current| key < *current) {
            earliest = Some(key);
        }
    };

    // A dormant `ahead` row can wake through `now` or through a reference
    // up to the drift past it, so rows beyond twice the drift stay asleep.
    let ahead: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT event_id FROM dormant_events
              WHERE reason = 'ahead' AND hlc_wall_ms <= ?1
              ORDER BY hlc_wall_ms, hlc_counter, hlc_device",
        )?;
        let rows = stmt.query_map([now.saturating_add(2 * MAX_CLOCK_DRIFT_MS)], |row| {
            row.get(0)
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for id in ahead {
        let Some(ev) = event_by_id(tx, &id)? else {
            continue;
        };
        if !is_ahead(tx, &ev, now)? {
            consider(checkpoints::hlc_key_of(&ev.hlc));
            break;
        }
    }

    // SQLite returns the bare `event_id` of the row MIN() picked.
    let probes: Vec<(String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT event_id, MIN(hlc_wall_ms) FROM dormant_events
              WHERE reason = 'unsupported'
              GROUP BY event_type, detail,
                       CASE event_type WHEN 'backup.restored' THEN event_id END",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (id, first_wall) in probes {
        let Some(ev) = event_by_id(tx, &id)? else {
            continue;
        };
        if applies_now(tx, &ev)? {
            log::info!(
                "this version can now apply {} events deferred by an older one; replaying them",
                ev.event_type
            );
            // From the group's first wall time on, whatever its counters.
            consider((first_wall, i64::MIN, String::new()));
            // A restore takes effect before its own stamp, at the removal it
            // voids (`apply::restore_reach`).
            if ev.event_type == "book.restored" {
                for id in dormant_of_type(tx, "book.restored")? {
                    if let Some(restore) = event_by_id(tx, &id)? {
                        if let Some(reach) = apply::restore_reach(tx, &restore)? {
                            consider(reach);
                        }
                    }
                }
            }
        }
    }

    let suspicious: Vec<EventRow> = {
        let mut stmt = tx.prepare(
            "SELECT * FROM domain_events d
              WHERE d.hlc_wall_ms > ?1
                AND NOT EXISTS (SELECT 1 FROM dormant_events z WHERE z.event_id = d.id)
              ORDER BY d.hlc_wall_ms, d.hlc_counter, d.hlc_device",
        )?;
        let rows = stmt.query_map(
            [now.saturating_add(MAX_CLOCK_DRIFT_MS)],
            events::row_to_event,
        )?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for ev in suspicious {
        if is_ahead(tx, &ev, now)? {
            log::warn!(
                "event {} from {} is stamped far past every other device's time; it waits for its time",
                ev.id,
                ev.hlc.device_id
            );
            consider(checkpoints::hlc_key_of(&ev.hlc));
            break;
        }
    }
    Ok(earliest)
}

/// Bring dormancy up to date with this build and this moment: when some event
/// should now take effect (or stop taking effect), the checkpoints that baked
/// in the old verdict are dropped and the projections are marked stale, so
/// the caller's replay (`finalize_staged_events_inner`) re-applies the log
/// from there in order. Returns whether a replay is now due.
pub fn settle_in(tx: &Transaction<'_>, data_dir: &Path, now: i64) -> Result<bool, CommandError> {
    let Some(from) = earliest_to_settle(tx, now)? else {
        return Ok(false);
    };
    checkpoints::invalidate_checkpoints_from(tx, data_dir, &from)?;
    events::set_projections_stale_conn(tx, true)?;
    Ok(true)
}
