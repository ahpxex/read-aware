//! The native half of the annotation import (docs/features/annotation-import.md):
//! a Kobo e-reader's database is SQLite, which the webview cannot open.
//! Reading it is `read_aware_store::kobo_annotations`; this shell copies the
//! picked file out of its sealed resource into a fresh private directory,
//! since SQLite opens paths, and removes the copy when the read ends.
use crate::error::CommandError;
use read_aware_store::kobo_annotations::{read_kobo_annotations, KoboExport};
use std::fs::File;

#[crate::ipc::contract]
#[tauri::command]
pub async fn annotations_read_kobo<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    resource_id: String,
) -> Result<KoboExport, CommandError> {
    crate::storage::blocking("annotations_read_kobo", move || {
        let mut source = crate::resources::reader(&app, &resource_id)?;
        let cache = crate::native_path::private_cache_dir(&app, "annotation-import")?;
        std::fs::create_dir_all(&cache)
            .map_err(|error| CommandError::context("Failed to create the import cache", error))?;
        // Dropped (and deleted) on every path out of this closure.
        let scratch = tempfile::tempdir_in(&cache).map_err(|error| {
            CommandError::context("Failed to create an import directory", error)
        })?;
        let path = scratch.path().join("KoboReader.sqlite");
        std::io::copy(&mut source, &mut File::create(&path)?)?;
        read_kobo_annotations(&path)
    })
    .await
}
