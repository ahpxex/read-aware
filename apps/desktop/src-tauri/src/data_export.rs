//! Everything the app holds, as one file the reader keeps
//! (`read_aware_store::data_export`, shared with `ra export`). This module
//! owns only where it goes: the reader picks in the native save dialog, and
//! the page is told the file's name, never its path.
use crate::error::CommandError;
use crate::save_targets::{self, Delivery, SaveIo, SaveTarget};
use crate::storage::{blocking, DataDir, Db};
use read_aware_store::data_export::{archive_name, export_data, ExportedData};
use schemars::JsonSchema;
use serde::Serialize;
use tauri::Manager;
use tauri_plugin_dialog::FilePath;

/// `cancelled` alone when the reader closed the dialog and nothing was written.
#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
pub enum DataExport {
    Cancelled {
        cancelled: bool,
    },
    #[serde(rename_all = "camelCase")]
    Saved {
        cancelled: bool,
        file_name: String,
        size: u64,
        #[serde(flatten)]
        exported: ExportedData,
    },
}

const CANCELLED: DataExport = DataExport::Cancelled { cancelled: true };

#[crate::ipc::contract]
#[tauri::command]
pub async fn data_export<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    book_files: bool,
) -> Result<DataExport, CommandError> {
    let filter = Some(("ZIP archive".to_owned(), "zip".to_owned()));
    let Some(target) = save_targets::choose(&app, archive_name(), filter).await? else {
        return Ok(CANCELLED);
    };
    blocking("data_export", move || save(&app, target, book_files)).await
}

fn save<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    target: SaveTarget,
    book_files: bool,
) -> Result<DataExport, CommandError> {
    let file_name = match &target {
        SaveTarget::Picked(FilePath::Path(path)) => path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned()),
        SaveTarget::Export { filename } => Some(filename.clone()),
        // A document provider's address does not say what it called the file.
        SaveTarget::Picked(FilePath::Url(_)) => None,
    }
    .unwrap_or_else(archive_name);
    let version = app.package_info().version.to_string();
    let mut written = None;
    let delivery = app.publish(
        target,
        Box::new(|file| {
            let db = app.state::<Db>();
            let data = app.state::<DataDir>();
            let exported = export_data(&db, &data.0, book_files, &version, &mut *file)?;
            written = Some((exported, file.metadata()?.len()));
            Ok(())
        }),
    )?;
    if let Delivery::Export(staged) = delivery {
        // iOS: its picker places the finished file; `false` = cancelled there.
        if !staged.present(app)? {
            return Ok(CANCELLED);
        }
    }
    let (exported, size) =
        written.ok_or_else(|| CommandError::internal("the export wrote nothing"))?;
    Ok(DataExport::Saved {
        cancelled: false,
        file_name,
        size,
        exported,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_shell::{epub, file_count, Shell};
    use serde_json::json;

    fn answer(outcome: DataExport) -> serde_json::Value {
        serde_json::to_value(outcome).unwrap()
    }

    #[test]
    fn the_picked_file_holds_the_library_and_the_page_learns_only_its_name() {
        let shell = Shell::new();
        shell.import("dune.epub", &epub("Dune"));
        let path = shell.user_dir().join("mine.zip");
        std::fs::write(&path, "an older one").unwrap();
        let outcome = answer(
            save(
                &shell.app().app_handle().clone(),
                SaveTarget::Picked(FilePath::Path(path.clone())),
                true,
            )
            .unwrap(),
        );
        assert_eq!(outcome["cancelled"], false);
        assert_eq!(outcome["fileName"], "mine.zip");
        assert_eq!(outcome["size"], path.metadata().unwrap().len());
        assert_eq!(outcome["counts"]["books"], 1);
        assert_eq!(outcome["missingBookFiles"], 0);
        assert!(!outcome
            .to_string()
            .contains(shell.user_dir().to_str().unwrap()));
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        assert!(zip.by_name("data/books.json").is_ok());
        assert!(zip.file_names().any(|name| name.starts_with("books/Dune")));
    }

    #[test]
    fn an_export_that_fails_leaves_the_file_that_was_there() {
        let shell = Shell::new();
        shell.db(|conn| crate::storage::set_projections_stale_conn(conn, true).unwrap());
        let path = shell.user_dir().join("mine.zip");
        std::fs::write(&path, "an older one").unwrap();
        let before = file_count(&shell.user_dir());
        let refused = save(
            &shell.app().app_handle().clone(),
            SaveTarget::Picked(FilePath::Path(path.clone())),
            false,
        );
        assert_eq!(refused.err().unwrap().code, "memory/conflict");
        assert_eq!(std::fs::read(&path).unwrap(), b"an older one");
        assert_eq!(file_count(&shell.user_dir()), before);
    }

    #[test]
    fn a_closed_dialog_says_only_that() {
        assert_eq!(answer(CANCELLED), json!({ "cancelled": true }));
    }
}
