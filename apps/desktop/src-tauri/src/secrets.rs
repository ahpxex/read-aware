//! Secret IPC commands. The sealing scheme and its rationale live in
//! `read_aware_store::secrets`.
use crate::error::CommandError;
use crate::storage::{DataDir, Db};
pub use read_aware_store::secrets::*;
use rusqlite::{params, OptionalExtension};
use tauri::Manager;

#[crate::ipc::contract]
#[tauri::command]
pub async fn secret_set<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
    value: String,
    roam: Option<bool>,
    source: Option<serde_json::Value>,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        set_inner(&app, &key, &value, roam.unwrap_or(true), source.as_ref())
    })
    .await
    .map_err(|e| format!("secret_set task failed: {e}"))?
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn secret_get<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
) -> Result<Option<String>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || get_inner(&app, &key))
        .await
        .map_err(|e| format!("secret_get task failed: {e}"))?
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn secret_delete<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
    roam: Option<bool>,
    source: Option<serde_json::Value>,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        delete_inner(&app, &key, roam.unwrap_or(true), source.as_ref())
    })
    .await
    .map_err(|e| format!("secret_delete task failed: {e}"))?
}

/// Stored secret key names under a prefix (names only, never values) —
/// lets hydration discover per-provider slots without a hardcoded roster.
#[crate::ipc::contract]
#[tauri::command]
pub async fn secret_keys<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    prefix: String,
) -> Result<Vec<String>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || keys_inner(&app, &prefix))
        .await
        .map_err(|e| format!("secret_keys task failed: {e}"))?
}

fn set_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    key: &str,
    value: &str,
    roam: bool,
    source: Option<&serde_json::Value>,
) -> Result<(), CommandError> {
    let sealed = encrypt(&app.state::<DataDir>().0, value)?;
    let db = app.state::<Db>();
    let mut conn = db.0.lock()?;
    write_sealed_with_source(&mut conn, key, Some(&sealed), roam, source)
}

fn get_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    key: &str,
) -> Result<Option<String>, CommandError> {
    let sealed: Option<String> = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        conn.query_row(
            "SELECT value_json FROM app_kv WHERE key = ?1",
            params![format!("{KV_PREFIX}{key}")],
            |row| row.get(0),
        )
        .optional()?
    };
    match sealed {
        Some(value) => decrypt(&app.state::<DataDir>().0, &value).map(Some),
        None => Ok(None),
    }
}

fn delete_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    key: &str,
    roam: bool,
    source: Option<&serde_json::Value>,
) -> Result<(), CommandError> {
    let db = app.state::<Db>();
    let mut conn = db.0.lock()?;
    write_sealed_with_source(&mut conn, key, None, roam, source)
}

fn keys_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    prefix: &str,
) -> Result<Vec<String>, CommandError> {
    let db = app.state::<Db>();
    let conn = db.0.lock()?;
    // Compared as text: LIKE would read `_` and `%` in a key as wildcards.
    let mut stmt =
        conn.prepare("SELECT key FROM app_kv WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key")?;
    // A row that cannot be read fails the listing: the caller retries it,
    // where a shorter list would pass for credentials that do not exist.
    let keys = stmt
        .query_map(params![format!("{KV_PREFIX}{prefix}")], |row| {
            let key: String = row.get(0)?;
            Ok(key[KV_PREFIX.len()..].to_owned())
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(keys)
}

#[cfg(test)]
#[path = "secrets_tests.rs"]
mod tests;
