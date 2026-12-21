//! IPC commands over `read_aware_store::storage::memory_maintenance`.
use crate::error::CommandError;
use crate::storage::*;
use crate::storage::{memory_mutations::MemorySnapshot, Db, EventRow};

/// One ranked page of a scoped memory query, with revisions.
#[crate::ipc::contract]
#[tauri::command]
pub async fn memories_snapshot(
    query: serde_json::Value,
    app: tauri::AppHandle,
) -> Result<Vec<MemorySnapshot>, CommandError> {
    crate::storage::blocking("memories_snapshot", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        snapshots_query_inner(&mut conn, query)
    })
    .await
}

/// One id-ordered page of the active memory set, for maintenance that reads
/// the whole store.
#[crate::ipc::contract]
#[tauri::command]
pub async fn memories_snapshot_page(
    query: MemorySnapshotPageQuery,
    app: tauri::AppHandle,
) -> Result<MemorySnapshotPage, CommandError> {
    crate::storage::blocking("memories_snapshot_page", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        snapshot_page_inner(&mut conn, query)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn memory_maintenance_commit(
    conditions: Vec<MemoryCondition>,
    events: Vec<EventRow>,
    app: tauri::AppHandle,
) -> Result<Vec<MemorySnapshot>, CommandError> {
    crate::storage::blocking("memory_maintenance_commit", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        commit_inner(&mut conn, &conditions, &events)
    })
    .await
}
