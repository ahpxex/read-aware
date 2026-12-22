//! Exporting library books' original files: one book through the save
//! dialog, several into a folder the user picks.
//!
//! The store names the copies and resolves the bytes
//! (`read_aware_store::book_export`, shared with the `ra` CLI); this module
//! owns only where they go. The webview names books, never a path: every
//! destination is a single-use grant the native side issued for what the user
//! chose (`save_targets`):
//! - one book: the save dialog (`save_targets::choose`) — on iOS the export
//!   picker after staging, as for every other save;
//! - several books, desktop: the native folder dialog (`export_choose_folder`);
//! - several books, iOS: the files are staged (hard links, not copies) and the
//!   export picker places them all in the folder the user picks;
//! - several books, Android: the system folder picker
//!   (`export_folder_pick_start` / `_poll`, polled for the same reason as the
//!   book picker), then a document created per book in the granted tree.
//!
//! Nothing in a chosen folder is ever replaced: a taken name gets " (2)".

use crate::error::CommandError;
use crate::save_targets::{self, Delivery, FolderTarget, SaveIo, SaveTargets};
use crate::storage::{blocking, DataDir, Db};
use read_aware_store::book_export::{self, BookExport, BookOriginal};
use schemars::JsonSchema;
use serde::Serialize;
use std::fs::File;
use std::time::Instant;
use tauri::Manager;

/// The outcome of a bulk export. `cancelled` means the user backed out of the
/// last platform step (the iOS export picker) and nothing was written.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BulkExport {
    cancelled: bool,
    results: Vec<BookExport>,
}

fn unavailable() -> CommandError {
    CommandError::new(
        book_export::CODE_CONTENT_UNAVAILABLE,
        "This book's file is not on this device",
    )
}

fn resolve<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    book_id: &str,
) -> Result<BookOriginal, CommandError> {
    let db = app.state::<Db>();
    let data = app.state::<DataDir>();
    let conn = db.0.lock()?;
    book_export::book_original(&conn, &data.0, book_id)?.ok_or_else(unavailable)
}

/// The webview gets each book's outcome, not where it landed on disk.
fn without_paths(results: Vec<BookExport>) -> Vec<BookExport> {
    results
        .into_iter()
        .map(|result| match result {
            BookExport::Exported {
                book_id, file_name, ..
            } => BookExport::Exported {
                book_id,
                file_name,
                path: None,
            },
            other => other,
        })
        .collect()
}

/// Save one book's original file where the user picks in the save dialog.
/// `false` when they cancel. Fails with `library/content-unavailable` when
/// the book's file is not on this device.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_export_book<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    book_id: String,
) -> Result<bool, CommandError> {
    let original = {
        let app = app.clone();
        blocking("library_export_book", move || resolve(&app, &book_id)).await?
    };
    let extension = original
        .export_name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_owned());
    let filter =
        extension.map(|extension| (format!("{} file", extension.to_uppercase()), extension));
    let Some(target) = save_targets::choose(&app, original.export_name.clone(), filter).await?
    else {
        return Ok(false);
    };
    blocking("library_export_book", move || {
        let source = original.path;
        let delivery = app.publish(
            target,
            Box::new(move |file| {
                std::io::copy(&mut File::open(&source)?, file)?;
                Ok(())
            }),
        )?;
        match delivery {
            Delivery::Done => Ok(true),
            // iOS: the export picker places the staged copy; false = cancelled.
            Delivery::Export(staged) => staged.present(&app),
        }
    })
    .await
}

/// Let the user choose the folder a bulk export writes into; a single-use
/// grant for `library_export_books`, or `None` when they cancel. iOS defers
/// the choice to the export picker, so it grants at once. Android picks
/// through `export_folder_pick_start` / `_poll` instead.
#[crate::ipc::contract]
#[tauri::command]
pub async fn export_choose_folder(
    app: tauri::AppHandle,
    window: tauri::Window,
    title: String,
) -> Result<Option<String>, CommandError> {
    #[cfg(desktop)]
    let target = match crate::folder_dialog::pick_folder(&app, &window, title).await? {
        Some(path) => FolderTarget::Path(path),
        None => return Ok(None),
    };
    #[cfg(target_os = "ios")]
    let target = {
        let _ = (&window, title);
        FolderTarget::Export
    };
    #[cfg(target_os = "android")]
    {
        let _ = (&app, &window, title);
        return Err(CommandError::internal(
            "Android picks export folders through export_folder_pick_start",
        ));
    }
    #[cfg(not(target_os = "android"))]
    app.state::<SaveTargets>()
        .issue_folder(target, Instant::now())
        .map(Some)
}

/// Export each book's original file into the folder `token` grants. Every
/// book is attempted and reported; one failure never stops the rest.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_export_books<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    book_ids: Vec<String>,
    token: String,
) -> Result<BulkExport, CommandError> {
    let target = app
        .state::<SaveTargets>()
        .redeem_folder(&token, Instant::now())?;
    let mut book_ids = book_ids;
    let mut seen = std::collections::HashSet::new();
    book_ids.retain(|id| seen.insert(id.clone()));
    match target {
        FolderTarget::Path(dir) => {
            blocking("library_export_books", move || {
                let db = app.state::<Db>();
                let data = app.state::<DataDir>();
                let results = book_export::export_books_to_dir(&db, &data.0, &book_ids, &dir);
                Ok(BulkExport {
                    cancelled: false,
                    results: without_paths(results),
                })
            })
            .await
        }
        FolderTarget::Export => {
            #[cfg(target_os = "ios")]
            {
                blocking("library_export_books", move || ios::export(&app, &book_ids)).await
            }
            #[cfg(not(target_os = "ios"))]
            Err(CommandError::internal(
                "only iOS defers a folder choice to the export picker",
            ))
        }
        FolderTarget::Tree(tree) => {
            #[cfg(target_os = "android")]
            {
                android::export(&app, &book_ids, &tree).await
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = tree;
                Err(CommandError::internal(
                    "only Android grants document-tree folders",
                ))
            }
        }
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use super::*;
    use crate::save_targets::StagedExport;

    /// Stage every available book (hard links into the export stage), then
    /// let the export picker place them all in the folder the user picks.
    pub(super) fn export<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        book_ids: &[String],
    ) -> Result<BulkExport, CommandError> {
        let cache = app
            .path()
            .app_cache_dir()
            .map_err(crate::tauri_error::tauri_error)?;
        let mut stage = StagedExport::create(&cache)?;
        let results = {
            let db = app.state::<Db>();
            let data = app.state::<DataDir>();
            let dir = stage.dir().to_path_buf();
            book_export::export_each(&db, &data.0, book_ids, |original| {
                Ok((book_export::stage_into_dir(original, &dir)?, None))
            })
        };
        for result in &results {
            if let BookExport::Exported { file_name, .. } = result {
                stage.add(file_name.clone());
            }
        }
        if stage.is_empty() {
            return Ok(BulkExport {
                cancelled: false,
                results,
            });
        }
        // Blocks until the picker resolves; the stage is removed either way.
        if stage.present(app)? {
            Ok(BulkExport {
                cancelled: false,
                results,
            })
        } else {
            Ok(BulkExport {
                cancelled: true,
                results: Vec::new(),
            })
        }
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use crate::android_jni::{take_failure, with_activity};
    use crate::storage::on_main_thread;
    use jni::objects::{JString, JValue};
    use std::io::Write;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    /// Create a document named `name` in the granted tree; its URI and the
    /// name the provider gave it (it adds " (1)" when the name is taken).
    async fn create_document<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        tree: &str,
        mime: &str,
        name: &str,
    ) -> Result<(String, String), CommandError> {
        let (tree, mime, name) = (tree.to_owned(), mime.to_owned(), name.to_owned());
        let created = on_main_thread(app, move || {
            with_activity(|env, activity| {
                let call = (|| {
                    let tree = env.new_string(&tree)?;
                    let mime = env.new_string(&mime)?;
                    let name = env.new_string(&name)?;
                    let value = env.call_method(
                        activity,
                        "createExportDocument",
                        "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                        &[
                            JValue::Object(&tree),
                            JValue::Object(&mime),
                            JValue::Object(&name),
                        ],
                    )?;
                    let text = JString::from(value.l()?);
                    let created: String = env.get_string(&text)?.into();
                    Ok::<String, jni::errors::Error>(created)
                })();
                Some(call.map_err(|error| {
                    CommandError::internal(format!(
                        "createExportDocument failed: {}",
                        take_failure(env, error)
                    ))
                }))
            })
            .unwrap_or_else(|| Err(CommandError::internal("the Android activity is not reachable")))
        })
        .await??;
        // "<uri>\n<display name>"
        let (uri, shown) = created
            .split_once('\n')
            .ok_or_else(|| CommandError::internal("createExportDocument returned no URI"))?;
        Ok((uri.to_owned(), shown.to_owned()))
    }

    async fn delete_document<R: tauri::Runtime>(app: &tauri::AppHandle<R>, uri: String) {
        let deleted = on_main_thread(app, move || {
            with_activity(|env, activity| {
                let call = (|| {
                    let uri = env.new_string(&uri)?;
                    env.call_method(
                        activity,
                        "deleteExportDocument",
                        "(Ljava/lang/String;)Z",
                        &[JValue::Object(&uri)],
                    )?
                    .z()
                })();
                Some(call.map_err(|error| take_failure(env, error)))
            })
        })
        .await;
        match deleted {
            Ok(Some(Ok(true))) => {}
            other => log::warn!("could not remove a partial export document: {other:?}"),
        }
    }

    fn write_document<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        uri: &str,
        original: &BookOriginal,
    ) -> Result<(), CommandError> {
        let url = tauri::Url::parse(uri)
            .map_err(|error| CommandError::internal(format!("invalid document URI: {error}")))?;
        let mut options = OpenOptions::new();
        options.write(true).truncate(true);
        let mut file = app
            .fs()
            .open(FilePath::Url(url), options)
            .map_err(|error| {
                CommandError::context("Failed to open the exported document", error.to_string())
            })?;
        std::io::copy(&mut File::open(&original.path)?, &mut file)?;
        file.flush()?;
        Ok(())
    }

    async fn export_one<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        book_id: &str,
        tree: &str,
    ) -> Result<String, CommandError> {
        let original = {
            let (app, book_id) = (app.clone(), book_id.to_owned());
            blocking("library_export_books", move || resolve(&app, &book_id)).await?
        };
        let (uri, shown) =
            create_document(app, tree, &original.mime_type, &original.export_name).await?;
        let written = {
            let (app, uri) = (app.clone(), uri.clone());
            blocking("library_export_books", move || {
                write_document(&app, &uri, &original)
            })
            .await
        };
        match written {
            Ok(()) => Ok(shown),
            Err(error) => {
                delete_document(app, uri).await;
                Err(error)
            }
        }
    }

    pub(super) async fn export<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        book_ids: &[String],
        tree: &str,
    ) -> Result<BulkExport, CommandError> {
        let mut results = Vec::with_capacity(book_ids.len());
        for book_id in book_ids {
            results.push(match export_one(app, book_id, tree).await {
                Ok(file_name) => BookExport::Exported {
                    book_id: book_id.clone(),
                    file_name,
                    path: None,
                },
                Err(error) if error.code == book_export::CODE_CONTENT_UNAVAILABLE => {
                    BookExport::Unavailable {
                        book_id: book_id.clone(),
                    }
                }
                Err(error) => BookExport::failed(book_id, error),
            });
        }
        Ok(BulkExport {
            cancelled: false,
            results,
        })
    }

    /// Open the system folder picker for a bulk export; collect the outcome
    /// with `export_folder_pick_poll`.
    pub(super) async fn pick_start<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        generation: i32,
    ) -> Result<(), CommandError> {
        on_main_thread(app, move || {
            with_activity(|env, activity| {
                if let Err(error) = env.call_method(
                    activity,
                    "startExportFolderPick",
                    "(I)V",
                    &[JValue::Int(generation)],
                ) {
                    let failure = take_failure(env, error);
                    log::error!("startExportFolderPick JNI call failed: {failure}");
                }
                Some(())
            });
        })
        .await
    }

    /// The parked pick as Kotlin reported it, or `None` while it is open.
    pub(super) async fn pick_take<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
    ) -> Result<Option<String>, CommandError> {
        on_main_thread(app, || {
            with_activity(|env, activity| {
                let value = env
                    .call_method(
                        activity,
                        "takeExportFolderPickResult",
                        "()Ljava/lang/String;",
                        &[],
                    )
                    .map_err(|error| {
                        let failure = take_failure(env, error);
                        log::error!("takeExportFolderPickResult JNI call failed: {failure}");
                    })
                    .ok()?;
                let object = value.l().ok()?;
                if object.is_null() {
                    return None;
                }
                let object = JString::from(object);
                let text: String = env.get_string(&object).ok()?.into();
                Some(text)
            })
        })
        .await
    }
}

/// Android: open the system folder picker for a bulk export. No-op elsewhere,
/// which choose through `export_choose_folder`.
#[crate::ipc::contract]
#[tauri::command]
pub async fn export_folder_pick_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    generation: i32,
) -> Result<(), CommandError> {
    #[cfg(target_os = "android")]
    {
        android::pick_start(&app, generation).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, generation);
        Ok(())
    }
}

/// A parked Android export-folder pick from Kotlin:
/// `{"generation":N,"status":"picked"|"cancelled"|"error","tree"?,"error"?}`.
#[derive(serde::Deserialize)]
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
struct ParkedPick {
    generation: i32,
    status: String,
    tree: Option<String>,
    error: Option<String>,
}

/// What the webview learns of a pick: the tree URI becomes a folder grant
/// here and never crosses the bridge.
#[derive(Serialize, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FolderPick {
    generation: i32,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
fn grant_parked_pick(parked: &str, targets: &SaveTargets) -> Result<FolderPick, CommandError> {
    let pick: ParkedPick = serde_json::from_str(parked)
        .map_err(|error| CommandError::internal(format!("invalid parked folder pick: {error}")))?;
    let token = match (pick.status.as_str(), pick.tree) {
        ("picked", Some(tree)) => {
            Some(targets.issue_folder(FolderTarget::Tree(tree), Instant::now())?)
        }
        ("picked", None) => {
            return Err(CommandError::internal(
                "a picked folder arrived without its tree",
            ))
        }
        _ => None,
    };
    Ok(FolderPick {
        generation: pick.generation,
        status: pick.status,
        token,
        error: pick.error,
    })
}

/// Android: collect (and clear) the parked export-folder pick, or `None`
/// while the picker is open. Always `None` elsewhere.
#[crate::ipc::contract]
#[tauri::command]
pub async fn export_folder_pick_poll<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<FolderPick>, CommandError> {
    #[cfg(target_os = "android")]
    {
        match android::pick_take(&app).await? {
            Some(parked) => grant_parked_pick(&parked, &app.state::<SaveTargets>()).map(Some),
            None => Ok(None),
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(None)
    }
}

#[cfg(test)]
#[path = "library_export_ipc_tests.rs"]
mod ipc_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picked_tree_becomes_a_folder_grant_the_webview_never_sees() {
        let targets = SaveTargets::default();
        let tree = "content://com.android.externalstorage.documents/tree/primary%3ABooks";
        let pick = grant_parked_pick(
            &format!(r#"{{"generation":3,"status":"picked","tree":"{tree}"}}"#),
            &targets,
        )
        .unwrap();
        assert_eq!(pick.generation, 3);
        let token = pick.token.clone().unwrap();
        assert!(!serde_json::to_string(&pick).unwrap().contains("content://"));
        assert!(matches!(
            targets.redeem_folder(&token, Instant::now()).unwrap(),
            FolderTarget::Tree(granted) if granted == tree
        ));
        // Single use, and never a file grant.
        assert!(targets.redeem_folder(&token, Instant::now()).is_err());

        let cancelled =
            grant_parked_pick(r#"{"generation":4,"status":"cancelled"}"#, &targets).unwrap();
        assert_eq!(cancelled.token, None);
        assert!(grant_parked_pick(r#"{"generation":5,"status":"picked"}"#, &targets).is_err());
    }

    #[test]
    fn folder_and_file_grants_are_not_interchangeable() {
        let targets = SaveTargets::default();
        let now = Instant::now();
        let folder = targets
            .issue_folder(FolderTarget::Path(std::env::temp_dir()), now)
            .unwrap();
        assert!(targets.redeem(&folder, now).is_err());
        let file = targets
            .issue(
                save_targets::SaveTarget::Export {
                    filename: "a.epub".to_owned(),
                },
                now,
            )
            .unwrap();
        assert!(targets.redeem_folder(&file, now).is_err());
        assert!(targets
            .redeem_folder(&folder, now + save_targets::TARGET_LIFETIME)
            .is_err());
    }
}
