//! IPC commands over `read_aware_store::storage::memory_creation`.
use crate::error::CommandError;
use crate::storage::*;
use crate::storage::{Db, EventRow};

#[crate::ipc::contract]
#[tauri::command]
pub async fn memory_create(
    event: EventRow,
    automatic: bool,
    app: tauri::AppHandle,
) -> Result<MemoryCreation, CommandError> {
    crate::storage::blocking("memory_create", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        memory_create_inner(&mut conn, &event, automatic)
    })
    .await
}

/// Active memories in `scopes` with the same canonical text as one of
/// `contents` (an indexed lookup; at most one per scope and text).
#[crate::ipc::contract]
#[tauri::command]
pub async fn memories_with_content(
    scopes: Vec<String>,
    contents: Vec<String>,
    app: tauri::AppHandle,
) -> Result<Vec<Memory>, CommandError> {
    crate::storage::blocking("memories_with_content", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        memories_with_content_inner(&mut conn, &scopes, &contents)
    })
    .await
}
