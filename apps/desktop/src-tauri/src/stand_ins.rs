//! Native panels, and folders shown in the file manager, in an isolated
//! Understudy instance (the desktop e2e tests).
//!
//! Synthetic page events cannot reach an `NSOpenPanel` or a save dialog, and
//! an isolated instance must never put one in front of the user. So each place
//! that would present a native file panel asks Understudy's stand-ins first:
//! in an isolated instance the test answers (which files, which folder, where
//! to save, or cancel), in every other launch these return `None` and the
//! panel opens as usual. Everything above that line, the request and the
//! handling of its result, runs as it does for a user.
//!
//! Requests follow Understudy's `dialog.open` and `dialog.save` contract
//! (`StandInKinds` in `@ahpx/understudy`). The webview's own dialogs ask the
//! same stand-ins through `apps/web/src/platform/native-dialog.ts`, and what
//! it hands to other applications through `native-opener.ts`.

#[cfg(desktop)]
use std::path::PathBuf;

#[cfg(desktop)]
use serde::Serialize;

#[cfg(desktop)]
use crate::error::CommandError;

#[cfg(desktop)]
#[derive(Serialize)]
pub(crate) struct DialogFilter {
    /// Omitted where the native panel names no filter (the macOS book panel).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub extensions: Vec<String>,
}

/// An open panel: files, or one folder with `directory`.
#[cfg(desktop)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenDialog {
    pub title: Option<String>,
    pub directory: bool,
    pub multiple: bool,
    pub filters: Vec<DialogFilter>,
}

#[cfg(desktop)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveDialog {
    /// The suggested file name.
    pub default_path: String,
    pub filters: Vec<DialogFilter>,
}

/// Whether this is an isolated instance, which keeps to its own home and
/// registry keys where the app would change the reader's system.
#[cfg(all(desktop, feature = "understudy"))]
pub(crate) fn isolated<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    tauri_plugin_understudy::stand_ins(app).is_some()
}

#[cfg(all(desktop, not(feature = "understudy")))]
pub(crate) fn isolated<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> bool {
    false
}

/// The paths a test chose for this open panel (`None` inside: cancelled);
/// `None` outside an isolated instance.
#[cfg(desktop)]
pub(crate) async fn open<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &OpenDialog,
) -> Option<Result<Option<Vec<PathBuf>>, CommandError>> {
    answer(app, "dialog.open", request).await
}

/// The path a test chose for this save panel (`None` inside: cancelled);
/// `None` outside an isolated instance.
#[cfg(desktop)]
pub(crate) async fn save<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &SaveDialog,
) -> Option<Result<Option<PathBuf>, CommandError>> {
    answer(app, "dialog.save", request).await
}

/// Tells a test which path the system's file manager would have shown; `None`
/// outside an isolated instance.
#[cfg(desktop)]
pub(crate) async fn reveal<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    path: &std::path::Path,
) -> Option<Result<(), CommandError>> {
    let request = serde_json::json!({ "path": path });
    let answered = answer::<_, serde_json::Value>(app, "opener.reveal", &request).await?;
    Some(answered.map(|_| ()))
}

#[cfg(all(desktop, feature = "understudy"))]
async fn answer<R: tauri::Runtime, T: serde::de::DeserializeOwned>(
    app: &tauri::AppHandle<R>,
    kind: &str,
    request: &impl Serialize,
) -> Option<Result<T, CommandError>> {
    let stand_ins = tauri_plugin_understudy::stand_ins(app)?;
    Some(stand_ins.answer(kind, request).await.map_err(|error| {
        log::error!("{kind} stand-in failed: {error}");
        CommandError::internal(format!("{kind} stand-in failed: {error}"))
    }))
}

#[cfg(all(desktop, not(feature = "understudy")))]
async fn answer<R: tauri::Runtime, T>(
    _app: &tauri::AppHandle<R>,
    _kind: &str,
    _request: &impl Serialize,
) -> Option<Result<T, CommandError>> {
    None
}
