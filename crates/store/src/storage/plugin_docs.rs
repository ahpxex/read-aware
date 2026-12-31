//! Plugin-private document collections — structured data one tier above the
//! plugin KV, plus the one-time vocabulary handoff into the dictionary plugin.
//!
//! Split out of `storage/mod.rs`; `use super::*` keeps the shared types in
//! scope, so this is a move rather than a rewrite.
use super::*;
use crate::error::CommandError;
use schemars::JsonSchema;

// --- Plugin documents (migration v10) ---

/// One plugin document; mirrors the web `PluginDocumentRow` wire shape.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocumentRow {
    pub id: String,
    pub json: String,
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default)]
    pub anchor: Option<String>,
    pub updated_at: String,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocumentSnapshotRow {
    pub collection: String,
    pub id: String,
    pub json: String,
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default)]
    pub anchor: Option<String>,
    pub updated_at: String,
}

pub fn row_to_plugin_document(row: &rusqlite::Row) -> rusqlite::Result<PluginDocumentRow> {
    Ok(PluginDocumentRow {
        id: row.get("id")?,
        json: row.get("json")?,
        book_id: row.get("book_id")?,
        anchor: row.get("anchor")?,
        updated_at: row.get("updated_at")?,
        revision: row.get("revision")?,
    })
}

/// Write a document of this device only. A plugin's own writes go through
/// `plugin_docs_write`, which knows the synced collections.
pub fn plugin_docs_put_inner(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
    id: &str,
    json: &str,
    book_id: Option<String>,
    anchor: Option<String>,
) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO plugin_documents
        (plugin_id, collection, id, json, book_id, anchor, updated_at)
     VALUES (?1,?2,?3,?4,?5,?6, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(plugin_id, collection, id) DO UPDATE SET
        json=excluded.json, book_id=excluded.book_id, anchor=excluded.anchor,
        updated_at=excluded.updated_at",
        params![plugin_id, collection, id, json, book_id, anchor],
    )?;
    Ok(())
}

pub fn plugin_docs_get_inner(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
    id: &str,
) -> Result<Option<PluginDocumentRow>, CommandError> {
    let table = plugin_docs_sync::table_of(conn, plugin_id, collection)?;
    match conn.query_row(
        &format!(
            "SELECT id, json, book_id, anchor, updated_at, revision FROM {table}
     WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3"
        ),
        params![plugin_id, collection, id],
        row_to_plugin_document,
    ) {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Delete a document of this device only (see `plugin_docs_put_inner`).
pub fn plugin_docs_delete_inner(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
    id: &str,
) -> Result<(), CommandError> {
    conn.execute(
        "DELETE FROM plugin_documents WHERE plugin_id = ?1 AND collection = ?2 AND id = ?3",
        params![plugin_id, collection, id],
    )?;
    Ok(())
}

/// One document write of a plugin, wherever its collection lives. Returns the
/// stamp of the event a synced collection's write became, for the caller's
/// clock; `None` for a local document, and for a write that changed nothing.
pub fn plugin_docs_write(
    conn: &mut Connection,
    plugin_id: &str,
    change: plugin_docs_sync::SyncedChange,
) -> Result<Option<Hlc>, CommandError> {
    use plugin_docs_sync::SyncedWrite;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let stamp = if plugin_docs_sync::is_synced(&tx, plugin_id, &change.collection)? {
        plugin_docs_sync::commit(&tx, plugin_id, vec![change])?
    } else {
        let (collection, id) = (&change.collection, &change.id);
        match change.write {
            SyncedWrite::Put {
                json,
                book_id,
                anchor,
                ..
            } => plugin_docs_put_inner(&tx, plugin_id, collection, id, &json, book_id, anchor)?,
            SyncedWrite::Remove => plugin_docs_delete_inner(&tx, plugin_id, collection, id)?,
        }
        None
    };
    tx.commit()?;
    Ok(stamp)
}

pub fn plugin_docs_list_inner(
    conn: &Connection,
    plugin_id: &str,
    collection: &str,
    book_id: Option<String>,
    limit: Option<i64>,
    oldest_first: Option<bool>,
) -> Result<Vec<PluginDocumentRow>, CommandError> {
    list_from(
        conn,
        plugin_docs_sync::table_of(conn, plugin_id, collection)?,
        plugin_id,
        collection,
        book_id,
        limit,
        oldest_first.unwrap_or(false),
    )
}

pub(super) fn list_from(
    conn: &Connection,
    table: &str,
    plugin_id: &str,
    collection: &str,
    book_id: Option<String>,
    limit: Option<i64>,
    oldest_first: bool,
) -> Result<Vec<PluginDocumentRow>, CommandError> {
    let order = if oldest_first { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT id, json, book_id, anchor, updated_at, revision FROM {table}
     WHERE plugin_id = ?1 AND collection = ?2
       AND (?3 IS NULL OR book_id = ?3)
     ORDER BY updated_at {order}, id {order}
     LIMIT ?4"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(
            params![plugin_id, collection, book_id, limit.unwrap_or(i64::MAX)],
            row_to_plugin_document,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The plugin's documents of this device (its synced ones:
/// `plugin_docs_sync::snapshot`).
pub fn plugin_docs_snapshot_inner(
    conn: &Connection,
    plugin_id: &str,
) -> Result<Vec<PluginDocumentSnapshotRow>, CommandError> {
    snapshot_from(conn, plugin_docs_sync::LOCAL_TABLE, plugin_id)
}

pub(super) fn snapshot_from(
    conn: &Connection,
    table: &str,
    plugin_id: &str,
) -> Result<Vec<PluginDocumentSnapshotRow>, CommandError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT collection, id, json, book_id, anchor, updated_at
             FROM {table} WHERE plugin_id = ?1
             ORDER BY collection, id"
    ))?;
    let rows = stmt
        .query_map(params![plugin_id], |row| {
            Ok(PluginDocumentSnapshotRow {
                collection: row.get(0)?,
                id: row.get(1)?,
                json: row.get(2)?,
                book_id: row.get(3)?,
                anchor: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn plugin_docs_restore_inner(
    conn: &mut Connection,
    plugin_id: &str,
    rows: Vec<PluginDocumentSnapshotRow>,
) -> Result<(), CommandError> {
    let tx = conn.transaction()?;
    replace_plugin_documents(&tx, plugin_id, rows)?;
    Ok(tx.commit()?)
}

pub fn replace_plugin_documents(
    tx: &Transaction<'_>,
    plugin_id: &str,
    rows: Vec<PluginDocumentSnapshotRow>,
) -> Result<(), CommandError> {
    tx.execute(
        "DELETE FROM plugin_documents WHERE plugin_id = ?1",
        params![plugin_id],
    )?;
    for row in rows {
        tx.execute(
            "INSERT INTO plugin_documents
                (plugin_id, collection, id, json, book_id, anchor, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                plugin_id,
                row.collection,
                row.id,
                row.json,
                row.book_id,
                row.anchor,
                row.updated_at
            ],
        )?;
    }
    Ok(())
}

// --- What uninstalling a plugin clears ---

/// Clears what a plugin keeps on this device beyond its settings: its
/// document collections (assets included), their generations, its receipts,
/// durable jobs and change cursors, the change log of its documents, and the
/// folders the reader handed to it (the files in them stay).
/// Settings (KV), credentials, schema metadata and synced documents stay, so
/// a reinstall recovers them and the other devices keep theirs
/// (`plugin_docs_sync::remove_synced_documents` removes those everywhere).
/// The caller commits the transaction.
pub fn clear_plugin_data(tx: &Transaction<'_>, plugin_id: &str) -> Result<(), CommandError> {
    let owner = format!("plugin:{plugin_id}");
    tx.execute(
        "DELETE FROM plugin_documents WHERE plugin_id = ?1",
        params![plugin_id],
    )?;
    tx.execute(
        "DELETE FROM plugin_synced_collections WHERE plugin_id = ?1",
        params![plugin_id],
    )?;
    tx.execute(
        "DELETE FROM plugin_folders WHERE plugin_id = ?1",
        params![plugin_id],
    )?;
    // The generations of synced documents stay with them.
    tx.execute(
        "DELETE FROM plugin_document_generations
          WHERE plugin_id = ?1 AND NOT EXISTS (
            SELECT 1 FROM synced_plugin_documents d
             WHERE d.plugin_id = plugin_document_generations.plugin_id
               AND d.collection = plugin_document_generations.collection)",
        params![plugin_id],
    )?;
    tx.execute(
        "DELETE FROM atomic_receipts WHERE owner = ?1",
        params![owner],
    )?;
    tx.execute("DELETE FROM durable_jobs WHERE owner = ?1", params![owner])?;
    tx.execute(
        "DELETE FROM capability_change_cursors WHERE owner = ?1",
        params![owner],
    )?;
    tx.execute(
        "DELETE FROM capability_changes WHERE plugin_id = ?1",
        params![plugin_id],
    )?;
    Ok(())
}

/// The plugins that still hold data here which uninstalling would clear:
/// documents (assets included), durable jobs or folders of the reader's, the
/// data, the work and the access a plugin left. A plugin among them whose files are gone is one whose
/// uninstall removed its files but could not clear its data, listed so that
/// uninstalling it again can finish. Bookkeeping that outlives a plugin's
/// documents by design (the change log, receipts) does not count.
pub fn plugin_data_owners(conn: &Connection) -> Result<Vec<String>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT plugin_id FROM plugin_documents
         UNION SELECT plugin_id FROM plugin_folders
         UNION SELECT substr(owner, 8) FROM durable_jobs WHERE substr(owner, 1, 7) = 'plugin:'
         ORDER BY 1",
    )?;
    let owners = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(owners
        .into_iter()
        .filter(|id| crate::plugin_id::valid_plugin_id(id))
        .collect())
}
