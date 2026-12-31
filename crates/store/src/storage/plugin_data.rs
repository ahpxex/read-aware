//! Host-owned update baselines. KV, documents and schema belong to one rollback.
use super::*;
use schemars::JsonSchema;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginDataSnapshot {
    pub plugin_id: String,
    pub kv: BTreeMap<String, String>,
    pub documents: Vec<PluginDocumentSnapshotRow>,
    pub schema: Option<String>,
    /// The documents that sync, with what a rollback needs to undo them.
    /// Absent from a baseline an older version of the app recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced: Option<plugin_docs_sync::SyncedDataSnapshot>,
}

impl PluginDataSnapshot {
    /// Everything as documents of one device, for a store with no log of its
    /// own (the staged restore). They join the synced collections again when
    /// the plugin next starts (`plugin_docs_sync::set_synced_collections`).
    pub fn into_local(mut self) -> Self {
        if let Some(synced) = self.synced.take() {
            for row in synced.documents {
                let known = |found: &PluginDocumentSnapshotRow| {
                    found.collection == row.collection && found.id == row.id
                };
                if !self.documents.iter().any(known) {
                    self.documents.push(row);
                }
            }
        }
        self
    }
}

fn keys(plugin_id: &str) -> Result<(String, String), CommandError> {
    if plugin_id.is_empty()
        || plugin_id.len() > 64
        || plugin_id.starts_with('-')
        || !plugin_id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(CommandError::new(
            "plugin/invalid-argument",
            "invalid plugin data owner",
        ));
    }
    Ok((
        format!("read-aware-plugin.{plugin_id}."),
        format!("read-aware-plugin-host.schema.{plugin_id}"),
    ))
}

pub fn plugin_data_snapshot_inner(
    conn: &mut Connection,
    plugin_id: &str,
) -> Result<PluginDataSnapshot, CommandError> {
    let tx = conn.transaction()?;
    let snapshot = plugin_data_snapshot_tx(&tx, plugin_id)?;
    tx.commit()?;
    Ok(snapshot)
}

pub fn plugin_data_snapshot_tx(
    tx: &Transaction,
    plugin_id: &str,
) -> Result<PluginDataSnapshot, CommandError> {
    plugin_data_snapshot_conn(tx, plugin_id)
}

pub fn plugin_data_snapshot_conn(
    tx: &Connection,
    plugin_id: &str,
) -> Result<PluginDataSnapshot, CommandError> {
    let (prefix, schema_key) = keys(plugin_id)?;
    let kv = {
        let mut stmt = tx.prepare(
            "SELECT key, value_json FROM app_kv WHERE substr(key, 1, length(?1))=?1 ORDER BY key",
        )?;
        let rows = stmt
            .query_map(params![prefix], |row| {
                // SQLite text substr truncates at NUL; keys are arbitrary plugin
                // strings, so preserve the full key and strip its ASCII prefix here.
                let key = row.get::<_, String>(0)?;
                Ok((key[prefix.len()..].to_owned(), row.get::<_, String>(1)?))
            })?
            .collect::<Result<BTreeMap<_, _>, _>>()?;
        rows
    };
    let documents = plugin_docs::plugin_docs_snapshot_inner(tx, plugin_id)?;
    let schema = get_kv_inner(tx, &schema_key)?;
    Ok(PluginDataSnapshot {
        plugin_id: plugin_id.into(),
        kv,
        documents,
        schema,
        synced: Some(plugin_docs_sync::snapshot(tx, plugin_id)?),
    })
}

pub fn plugin_data_restore_inner(
    conn: &mut Connection,
    plugin_id: &str,
    snapshot: PluginDataSnapshot,
) -> Result<Option<Hlc>, CommandError> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let stamp = plugin_data_restore_tx(&tx, plugin_id, snapshot)?;
    tx.commit()?;
    Ok(stamp)
}

/// Returns the newest stamp of the events that took synced documents back.
pub fn plugin_data_restore_tx(
    tx: &Transaction,
    plugin_id: &str,
    snapshot: PluginDataSnapshot,
) -> Result<Option<Hlc>, CommandError> {
    let (prefix, schema_key) = keys(plugin_id)?;
    if snapshot.plugin_id != plugin_id {
        return Err(CommandError::new(
            "plugin/invalid-argument",
            "rollback baseline belongs to another plugin",
        ));
    }
    tx.execute(
        "DELETE FROM app_kv WHERE substr(key, 1, length(?1))=?1 OR key=?2",
        params![prefix, schema_key],
    )?;
    for (suffix, value) in snapshot.kv {
        tx.execute("INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            params![format!("{prefix}{suffix}"), value])?;
    }
    if let Some(schema) = snapshot.schema {
        tx.execute("INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))", params![schema_key, schema])?;
    }
    plugin_docs::replace_plugin_documents(tx, plugin_id, snapshot.documents)?;
    match snapshot.synced {
        Some(synced) => plugin_docs_sync::restore(tx, plugin_id, synced),
        None => Ok(None),
    }
}

#[cfg(test)]
#[path = "plugin_data_tests.rs"]
mod tests;
