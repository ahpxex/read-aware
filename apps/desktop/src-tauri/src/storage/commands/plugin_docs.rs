//! IPC commands over `read_aware_store::storage::plugin_docs`.
use crate::error::CommandError;
use crate::storage::plugin_docs_sync::{SyncedChange, SyncedCollectionsReport, SyncedWrite};
use crate::storage::*;
use tauri::Manager;

/// Write one document. In a synced collection the write is an event, whose
/// stamp comes back for the caller's clock.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_put(
    plugin_id: String,
    collection: String,
    id: String,
    json: String,
    book_id: Option<String>,
    anchor: Option<String>,
    app: tauri::AppHandle,
) -> Result<Option<Hlc>, CommandError> {
    crate::storage::blocking("plugin_docs_put", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        let write = SyncedWrite::Put {
            json,
            book_id,
            anchor,
            at: None,
        };
        plugin_docs_write(
            &mut conn,
            &plugin_id,
            SyncedChange {
                collection,
                id,
                write,
            },
        )
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_get(
    plugin_id: String,
    collection: String,
    id: String,
    app: tauri::AppHandle,
) -> Result<Option<PluginDocumentRow>, CommandError> {
    crate::storage::blocking("plugin_docs_get", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        plugin_docs_get_inner(&conn, &plugin_id, &collection, &id)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_delete(
    plugin_id: String,
    collection: String,
    id: String,
    app: tauri::AppHandle,
) -> Result<Option<Hlc>, CommandError> {
    crate::storage::blocking("plugin_docs_delete", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        plugin_docs_write(
            &mut conn,
            &plugin_id,
            SyncedChange {
                collection,
                id,
                write: SyncedWrite::Remove,
            },
        )
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_list(
    plugin_id: String,
    collection: String,
    book_id: Option<String>,
    limit: Option<i64>,
    oldest_first: Option<bool>,
    app: tauri::AppHandle,
) -> Result<Vec<PluginDocumentRow>, CommandError> {
    crate::storage::blocking("plugin_docs_list", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        plugin_docs_list_inner(&conn, &plugin_id, &collection, book_id, limit, oldest_first)
    })
    .await
}

/// The collections the plugin's running version declares as synced. Runs before
/// the plugin does, so it finds its documents where its version keeps them.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_sync_collections(
    plugin_id: String,
    collections: Vec<String>,
    app: tauri::AppHandle,
) -> Result<SyncedCollectionsReport, CommandError> {
    crate::storage::blocking("plugin_docs_sync_collections", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        plugin_docs_sync::set_synced_collections(&mut conn, &plugin_id, &collections)
    })
    .await
}

/// Uninstall wipe: this device's documents die with the plugin (their declared
/// lifecycle). Synced ones stay for the other devices, unless `everywhere`
/// removes them on all of them.
#[crate::ipc::contract]
#[tauri::command]
pub async fn plugin_docs_clear(
    plugin_id: String,
    everywhere: bool,
    app: tauri::AppHandle,
) -> Result<Option<Hlc>, CommandError> {
    crate::storage::blocking("plugin_docs_clear", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        crate::storage::plugin_assets::assert_mutable(&conn, &plugin_id)?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let stamp = if everywhere {
            plugin_docs_sync::remove_synced_documents(&tx, &plugin_id)?
        } else {
            None
        };
        clear_plugin_data(&tx, &plugin_id)?;
        tx.commit()?;
        let dir = app.state::<DataDir>();
        crate::storage::plugin_assets::reclaim(&conn, &dir.0, &plugin_id)?;
        Ok(stamp)
    })
    .await
}

/// One-time migration: the retired core vocabulary projection moves into the
/// built-in dictionary plugin's document collection (dictionary/words), then
/// the source rows are deleted. Idempotent (second run finds no rows).
#[crate::ipc::contract]
#[tauri::command]
pub async fn vocabulary_migrate_to_plugin_documents(
    app: tauri::AppHandle,
) -> Result<i64, CommandError> {
    crate::storage::blocking("vocabulary_migrate_to_plugin_documents", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        let tx = conn.transaction()?;
        let moved: i64;
        {
            let mut stmt = tx.prepare(
                "SELECT id, term, language, entry_json, context, book_id, book_title, added_at
                 FROM vocabulary_entries WHERE removed_at IS NULL",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            moved = rows.len() as i64;
            for (id, term, language, entry_json, context, book_id, book_title, added_at) in rows {
                let entry: Value = serde_json::from_str(&entry_json).unwrap_or(Value::Null);
                let doc = serde_json::json!({
                    "term": term,
                    "language": language,
                    "entry": entry,
                    "context": context,
                    "bookTitle": book_title,
                    "addedAt": added_at,
                });
                tx.execute(
                    "INSERT OR IGNORE INTO plugin_documents
                    (plugin_id, collection, id, json, book_id, anchor, updated_at)
                 VALUES ('dictionary', 'words', ?1, ?2, ?3, NULL, ?4)",
                    params![id, doc.to_string(), book_id, added_at],
                )?;
            }
        }
        tx.execute("DELETE FROM vocabulary_entries", [])?;
        tx.commit()?;
        Ok(moved)
    })
    .await
}
