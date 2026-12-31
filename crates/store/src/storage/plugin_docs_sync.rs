//! Plugin documents that follow the reader to every device.
//!
//! A plugin's documents stay on the device that wrote them unless its manifest
//! declares their collection as synced (`syncedCollections`). A synced
//! collection's documents are domain facts: writing one commits a
//! `pluginDocument.put` or `pluginDocument.removed` event, and
//! `synced_plugin_documents` is their projection, rebuilt from the log like
//! any other. The plugin calls the same storage API either way; the store
//! decides here, by `plugin_synced_collections`, which table a collection's
//! reads use and whether a write is an event.
//!
//! The rules:
//!   - **The last write wins, whole.** Two devices that change one document
//!     apart end with the later one. A document is therefore one thing the
//!     reader made (a word, a subscription), never a list of them.
//!   - **Events are minted here**, inside the write's own transaction, so the
//!     compare of `applyDocuments` and the write it guards cannot be split. The
//!     caller gets the newest stamp back and moves its clock past it.
//!   - **A write that changes nothing is no event.** The log keeps every event
//!     for good, on every device.
//!   - **Uninstalling keeps them**, like the plugin's settings: this device
//!     forgets the plugin, the other ones still use it.
use super::*;
use crate::error::CommandError;
use rusqlite::OptionalExtension;
use schemars::JsonSchema;
use sha2::{Digest, Sha256};

pub const LOCAL_TABLE: &str = "plugin_documents";
pub const SYNCED_TABLE: &str = "synced_plugin_documents";
pub const EVENT_PUT: &str = "pluginDocument.put";
pub const EVENT_REMOVED: &str = "pluginDocument.removed";
const AGGREGATE: &str = "pluginDocument";

/// The largest synced document. Each version of it stays in the event log and
/// travels to every device, so the limit is below a local document's.
pub const MAX_DOCUMENT_BYTES: usize = 1024 * 1024;
pub const MAX_COLLECTIONS: usize = 16;

/// Whether the plugin's collection is a synced one on this device.
pub fn is_synced(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
) -> Result<bool, CommandError> {
    Ok(conn
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM plugin_synced_collections
              WHERE plugin_id = ?1 AND collection = ?2)",
        )?
        .query_row(params![plugin_id, collection], |row| row.get(0))?)
}

/// The table a collection's documents are read from.
pub fn table_of(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
) -> Result<&'static str, CommandError> {
    Ok(if is_synced(conn, plugin_id, collection)? {
        SYNCED_TABLE
    } else {
        LOCAL_TABLE
    })
}

pub fn synced_collections(conn: &Connection, plugin_id: &str) -> Result<Vec<String>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT collection FROM plugin_synced_collections WHERE plugin_id = ?1 ORDER BY collection",
    )?;
    let names = stmt
        .query_map([plugin_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(names)
}

// --- Writing ---

/// One write to a synced document.
pub struct SyncedChange {
    pub collection: String,
    pub id: String,
    pub write: SyncedWrite,
}
pub enum SyncedWrite {
    Put {
        json: String,
        book_id: Option<String>,
        anchor: Option<String>,
        /// When the document was written, for one written before its event.
        at: Option<String>,
    },
    Remove,
}

fn aggregate_id(plugin_id: &str, collection: &str, id: &str) -> String {
    format!("{plugin_id}/{collection}/{id}")
}

fn synced_row(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
    id: &str,
) -> Result<Option<PluginDocumentRow>, CommandError> {
    Ok(conn
        .prepare_cached(
            "SELECT id, json, book_id, anchor, updated_at, revision FROM synced_plugin_documents
              WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3",
        )?
        .query_row(
            params![plugin_id, collection, id],
            super::plugin_docs::row_to_plugin_document,
        )
        .optional()?)
}

/// Commit `changes` as events of this device, in order, leaving out those that
/// change nothing. Returns the newest stamp used, `None` when nothing changed.
/// Call inside an immediate transaction (see `events::next_local_stamps`).
pub fn commit(
    tx: &Transaction<'_>,
    plugin_id: &str,
    changes: Vec<SyncedChange>,
) -> Result<Option<Hlc>, CommandError> {
    let mut stamps = super::events::next_local_stamps(tx, changes.len())?.into_iter();
    let mut newest = None;
    for change in changes {
        let SyncedChange {
            collection,
            id,
            write,
        } = change;
        let current = synced_row(tx, plugin_id, &collection, &id)?;
        let mut payload = serde_json::json!({
            "pluginId": plugin_id, "collection": collection, "id": id
        });
        let (event_type, created_at) = match write {
            SyncedWrite::Remove => {
                if current.is_none() {
                    continue;
                }
                (EVENT_REMOVED, None)
            }
            SyncedWrite::Put {
                json,
                book_id,
                anchor,
                at,
            } => {
                if current.is_some_and(|row| {
                    row.json == json && row.book_id == book_id && row.anchor == anchor
                }) {
                    continue;
                }
                if json.len() > MAX_DOCUMENT_BYTES {
                    return Err(CommandError::new(
                        "plugin/quota-exceeded",
                        "Synced document exceeds 1 MiB",
                    ));
                }
                // The document's text travels as the plugin wrote it, so what a
                // peer reads is byte for byte what was compared above.
                payload["json"] = json.into();
                if let Some(book_id) = book_id {
                    payload["bookId"] = book_id.into();
                }
                if let Some(anchor) = anchor {
                    payload["anchor"] = anchor.into();
                }
                (EVENT_PUT, at)
            }
        };
        let hlc = stamps
            .next()
            .ok_or_else(|| CommandError::internal("a synced document has no stamp"))?;
        // A document dated past its own event (this device's clock was ahead
        // when it was written) would hold off every later write of it.
        let created_at = created_at.map(|at| at.min(super::apply::iso_from_millis(hlc.wall_ms)));
        super::events::commit_events_in_transaction(
            tx,
            &[EventRow {
                id: uuid::Uuid::new_v4().to_string(),
                event_type: event_type.into(),
                hlc: hlc.clone(),
                schema_version: None,
                aggregate_type: Some(AGGREGATE.into()),
                aggregate_id: Some(aggregate_id(plugin_id, &collection, &id)),
                actor_id: None,
                origin: Some(format!("plugin:{plugin_id}")),
                created_at,
                payload,
            }],
        )?;
        newest = Some(hlc);
    }
    Ok(newest)
}

// --- Projection ---

/// `pluginDocument.put`. Kept whether or not this device has the plugin: it may
/// be installed later, and the document is the reader's either way.
pub fn apply_put(tx: &Transaction<'_>, ev: &EventRow, at: &str) -> Result<bool, CommandError> {
    let (plugin_id, collection, id) = identity(ev)?;
    let json = text(ev, "json")?;
    serde_json::from_str::<serde::de::IgnoredAny>(json)
        .map_err(|_| unreadable("a document that is not JSON"))?;
    let book_id = match ev.payload.get("bookId").and_then(Value::as_str) {
        Some(id) => Some(super::apply::resolve_book_alias(tx, id)?.unwrap_or(id.to_owned())),
        None => None,
    };
    // Events come in log order, so a later one replaces. The one exception is
    // a document written before its collection was synced: it carries the day
    // it was written, and gives way to a newer one another device sent first.
    let changed = tx.execute(
        "INSERT INTO synced_plugin_documents
            (plugin_id, collection, id, json, book_id, anchor, updated_at, revision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(plugin_id, collection, id) DO UPDATE SET
            json = excluded.json, book_id = excluded.book_id, anchor = excluded.anchor,
            updated_at = excluded.updated_at, revision = excluded.revision
         WHERE excluded.updated_at >= synced_plugin_documents.updated_at",
        params![
            plugin_id,
            collection,
            id,
            json,
            book_id,
            ev.payload.get("anchor").and_then(Value::as_str),
            at,
            revision_of(&ev.id)
        ],
    )?;
    Ok(changed > 0)
}

/// `pluginDocument.removed`.
pub fn apply_removed(tx: &Transaction<'_>, ev: &EventRow) -> Result<bool, CommandError> {
    let (plugin_id, collection, id) = identity(ev)?;
    let removed = tx.execute(
        "DELETE FROM synced_plugin_documents WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3",
        params![plugin_id, collection, id],
    )?;
    Ok(removed > 0)
}

/// `book.merged`: the documents of the merged record belong to the kept one.
pub fn apply_book_merged(
    tx: &Transaction<'_>,
    merged: &str,
    keep: &str,
) -> Result<(), CommandError> {
    tx.execute(
        "UPDATE synced_plugin_documents SET book_id = ?2 WHERE book_id = ?1",
        params![merged, keep],
    )?;
    Ok(())
}

fn unreadable(what: &str) -> CommandError {
    CommandError::new(
        "plugin/invalid-argument",
        format!("plugin document event with {what}"),
    )
}

fn text<'a>(ev: &'a EventRow, key: &str) -> Result<&'a str, CommandError> {
    ev.payload
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| unreadable(&format!("no {key}")))
}

fn identity(ev: &EventRow) -> Result<(&str, &str, &str), CommandError> {
    let plugin_id = text(ev, "pluginId")?;
    if !crate::plugin_id::valid_plugin_id(plugin_id) {
        return Err(unreadable("an invalid owner"));
    }
    Ok((plugin_id, text(ev, "collection")?, text(ev, "id")?))
}

/// A document's revision is that of the event that wrote it, so a replay gives
/// the plugin the revision it already holds.
fn revision_of(event_id: &str) -> String {
    let digest = Sha256::digest(event_id.as_bytes());
    digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

// --- Which collections are synced ---

/// What `set_synced_collections` moved.
#[derive(Debug, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedCollectionsReport {
    /// Newest stamp of the events it committed; the caller's clock follows it.
    pub stamp: Option<Hlc>,
}

/// Make `collections` the plugin's synced ones, as the version about to run
/// declares. Documents move with the declaration, so the plugin always finds
/// all of them:
///   - a collection synced from now on takes this device's documents into the
///     log, each dated the day it was written; where another device already
///     sent a newer one, or removed it since, that decision stands;
///   - a collection no longer synced (an older version was put back) leaves a
///     copy of its documents on this device. The other devices keep theirs.
///
/// Local documents a declared collection still has (a restored backup, the
/// vocabulary handoff) are taken in the same way on every start.
pub fn set_synced_collections(
    conn: &mut Connection,
    plugin_id: &str,
    collections: &[String],
) -> Result<SyncedCollectionsReport, CommandError> {
    if !crate::plugin_id::valid_plugin_id(plugin_id) || collections.len() > MAX_COLLECTIONS {
        return Err(CommandError::new(
            "plugin/invalid-argument",
            "Invalid synced collections",
        ));
    }
    let mut wanted = collections.to_vec();
    wanted.sort();
    wanted.dedup();
    for name in &wanted {
        super::plugin_document_operations::validate_collection(name)?;
    }
    // Every plugin start asks, and nearly always nothing is left to move: find
    // that out without taking the write lock.
    if synced_collections(conn, plugin_id)? == wanted
        && !holds_local_documents(conn, plugin_id, &wanted)?
    {
        return Ok(SyncedCollectionsReport { stamp: None });
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let current = synced_collections(&tx, plugin_id)?;
    for name in current.iter().filter(|name| !wanted.contains(name)) {
        tx.execute(
            "INSERT OR REPLACE INTO plugin_documents
                (plugin_id, collection, id, json, book_id, anchor, updated_at)
             SELECT plugin_id, collection, id, json, book_id, anchor, updated_at
               FROM synced_plugin_documents WHERE plugin_id = ?1 AND collection = ?2",
            params![plugin_id, name],
        )?;
        tx.execute(
            "DELETE FROM plugin_synced_collections WHERE plugin_id = ?1 AND collection = ?2",
            params![plugin_id, name],
        )?;
    }
    let mut stamp = None;
    for name in &wanted {
        tx.execute(
            "INSERT OR IGNORE INTO plugin_synced_collections (plugin_id, collection) VALUES (?1, ?2)",
            params![plugin_id, name],
        )?;
        stamp = adopt_local_documents(&tx, plugin_id, name)?.or(stamp);
    }
    tx.commit()?;
    Ok(SyncedCollectionsReport { stamp })
}

fn holds_local_documents(
    conn: &Connection,
    plugin_id: &str,
    collections: &[String],
) -> Result<bool, CommandError> {
    let mut found = conn.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM plugin_documents WHERE plugin_id = ?1 AND collection = ?2)",
    )?;
    for name in collections {
        if found.query_row(params![plugin_id, name], |row| row.get(0))? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn adopt_local_documents(
    tx: &Transaction<'_>,
    plugin_id: &str,
    collection: &str,
) -> Result<Option<Hlc>, CommandError> {
    let rows =
        super::plugin_docs::list_from(tx, LOCAL_TABLE, plugin_id, collection, None, None, true)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let mut changes = Vec::new();
    for row in rows {
        // What the log last said of this document, a removal included.
        let logged: Option<String> = tx
            .prepare_cached(
                "SELECT created_at FROM domain_events
                  WHERE aggregate_type = ?1 AND aggregate_id = ?2
                  ORDER BY hlc_wall_ms DESC, hlc_counter DESC, hlc_device DESC LIMIT 1",
            )?
            .query_row(
                params![AGGREGATE, aggregate_id(plugin_id, collection, &row.id)],
                |found| found.get(0),
            )
            .optional()?;
        // A log still backfilling may not hold that event yet; its row does.
        let known = synced_row(tx, plugin_id, collection, &row.id)?.map(|found| found.updated_at);
        if logged.max(known).is_some_and(|at| at >= row.updated_at) {
            continue;
        }
        changes.push(SyncedChange {
            collection: collection.into(),
            id: row.id,
            write: SyncedWrite::Put {
                json: row.json,
                book_id: row.book_id,
                anchor: row.anchor,
                at: Some(row.updated_at),
            },
        });
    }
    let stamp = commit(tx, plugin_id, changes)?;
    tx.execute(
        "DELETE FROM plugin_documents WHERE plugin_id = ?1 AND collection = ?2",
        params![plugin_id, collection],
    )?;
    Ok(stamp)
}

// --- Removing them everywhere ---

/// Remove every synced document of the plugin, on every device.
pub fn remove_synced_documents(
    tx: &Transaction<'_>,
    plugin_id: &str,
) -> Result<Option<Hlc>, CommandError> {
    let changes = snapshot_rows(tx, plugin_id)?
        .into_iter()
        .map(|row| SyncedChange {
            collection: row.collection,
            id: row.id,
            write: SyncedWrite::Remove,
        })
        .collect();
    commit(tx, plugin_id, changes)
}

// --- Taking back a failed plugin update ---

/// The synced side of a plugin's update baseline (`plugin_data.rs`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncedDataSnapshot {
    pub collections: Vec<String>,
    pub documents: Vec<PluginDocumentSnapshotRow>,
    /// The log's frontier (wall ms, counter): this device's events after it are
    /// the update's own.
    pub frontier: Option<(i64, i64)>,
}

fn snapshot_rows(
    conn: &Connection,
    plugin_id: &str,
) -> Result<Vec<PluginDocumentSnapshotRow>, CommandError> {
    super::plugin_docs::snapshot_from(conn, SYNCED_TABLE, plugin_id)
}

pub fn snapshot(conn: &Connection, plugin_id: &str) -> Result<SyncedDataSnapshot, CommandError> {
    Ok(SyncedDataSnapshot {
        collections: synced_collections(conn, plugin_id)?,
        documents: snapshot_rows(conn, plugin_id)?,
        frontier: super::events::log_frontier(conn)?,
    })
}

/// Put back what this device changed since `baseline`, with events that undo:
/// what it wrote may already be on its way to other devices. A document
/// another device wrote last meanwhile is left alone. So is a collection the
/// failed version was the first to sync: its local documents are back, and the
/// synced copies wait for the version that reads them.
pub fn restore(
    tx: &Transaction<'_>,
    plugin_id: &str,
    baseline: SyncedDataSnapshot,
) -> Result<Option<Hlc>, CommandError> {
    let device = super::ensure_local_device(tx)?;
    let (wall, counter) = baseline.frontier.unwrap_or((i64::MIN, i64::MIN));
    let touched = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT aggregate_id, json_extract(payload_json, '$.collection'),
                    json_extract(payload_json, '$.id')
               FROM domain_events
              WHERE (hlc_wall_ms, hlc_counter) > (?1, ?2) AND hlc_device = ?3
                AND type IN (?4, ?5) AND json_extract(payload_json, '$.pluginId') = ?6",
        )?;
        let rows = stmt
            .query_map(
                params![wall, counter, device, EVENT_PUT, EVENT_REMOVED, plugin_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    let mut changes = Vec::new();
    for (aggregate, collection, id) in touched {
        if !baseline.collections.contains(&collection) {
            continue;
        }
        let last_writer: String = tx.query_row(
            "SELECT hlc_device FROM domain_events
              WHERE aggregate_type = ?1 AND aggregate_id = ?2
              ORDER BY hlc_wall_ms DESC, hlc_counter DESC, hlc_device DESC LIMIT 1",
            params![AGGREGATE, aggregate],
            |row| row.get(0),
        )?;
        if last_writer != device {
            continue;
        }
        let before = baseline
            .documents
            .iter()
            .find(|row| row.collection == collection && row.id == id);
        let now = synced_row(tx, plugin_id, &collection, &id)?;
        let unchanged = match (before, &now) {
            (None, None) => true,
            (Some(before), Some(now)) => {
                before.json == now.json
                    && before.book_id == now.book_id
                    && before.anchor == now.anchor
            }
            _ => false,
        };
        if unchanged {
            continue;
        }
        // Removed first, so that the document comes back with its own date
        // instead of giving way to the version being undone.
        changes.push(SyncedChange {
            collection: collection.clone(),
            id: id.clone(),
            write: SyncedWrite::Remove,
        });
        if let Some(row) = before {
            changes.push(SyncedChange {
                collection,
                id,
                write: SyncedWrite::Put {
                    json: row.json.clone(),
                    book_id: row.book_id.clone(),
                    anchor: row.anchor.clone(),
                    at: Some(row.updated_at.clone()),
                },
            });
        }
    }
    let stamp = commit(tx, plugin_id, changes)?;
    tx.execute(
        "DELETE FROM plugin_synced_collections WHERE plugin_id = ?1",
        [plugin_id],
    )?;
    for name in baseline.collections {
        tx.execute(
            "INSERT INTO plugin_synced_collections (plugin_id, collection) VALUES (?1, ?2)",
            params![plugin_id, name],
        )?;
    }
    Ok(stamp)
}

#[cfg(test)]
#[path = "plugin_docs_sync_tests.rs"]
mod tests;
