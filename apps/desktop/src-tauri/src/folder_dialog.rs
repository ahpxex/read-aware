//! The desktop folder dialog: the reusable `NSOpenPanel` on macOS, the dialog
//! plugin elsewhere. Folder imports and bulk book exports both pick through
//! it, so the path always comes from the user's choice, never the webview.
#![cfg(desktop)]

use crate::error::CommandError;
use std::path::PathBuf;

/// Let the user pick one folder; `None` when they cancel.
pub(crate) async fn pick_folder(
    app: &tauri::AppHandle,
    window: &tauri::Window,
    title: String,
) -> Result<Option<PathBuf>, CommandError> {
    let request = crate::stand_ins::OpenDialog {
        title: Some(title.clone()),
        directory: true,
        multiple: false,
        filters: Vec::new(),
    };
    if let Some(answer) = crate::stand_ins::open(app, &request).await {
        return answer.map(|picked| picked.and_then(|paths| paths.into_iter().next()));
    }
    #[cfg(target_os = "macos")]
    {
        crate::mac_open_panel::pick_folder(app, window, title).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_dialog::{DialogExt, FilePath};
        let (sender, receiver) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .set_parent(window)
            .set_title(title)
            .pick_folder(move |picked| {
                // The waiter only disappears if the command itself was dropped.
                let _ = sender.send(picked);
            });
        let picked = receiver
            .await
            .map_err(|_| CommandError::internal("folder dialog closed without a result"))?;
        match picked {
            None => Ok(None),
            Some(FilePath::Path(path)) => Ok(Some(path)),
            Some(FilePath::Url(url)) => Err(CommandError::internal(format!(
                "folder dialog returned a URL: {url}"
            ))),
        }
    }
}
