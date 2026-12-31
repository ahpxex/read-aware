//! IPC commands over `read_aware_store::storage::book_metadata`: the resolved
//! descriptive metadata, tags and rating (docs/features/book-metadata.md).
//! Writes are domain events committed through `commit_events`.
use crate::error::CommandError;
use crate::storage::book_metadata::{
    books_needing_extraction_inner, get_book_metadata_inner, list_book_metadata_inner,
    list_tags_inner, BookMetadataRecord, BookMetadataValues, TagSummary,
};
use crate::storage::{DataDir, Db};
use read_aware_store::import::{extract_file_metadata, FileMetadataOutcome};

#[crate::ipc::contract]
#[tauri::command]
pub async fn library_get_book_metadata(
    book_id: String,
    app: tauri::AppHandle,
) -> Result<Option<BookMetadataRecord>, CommandError> {
    crate::storage::blocking("library_get_book_metadata", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        get_book_metadata_inner(&conn, &book_id)
    })
    .await
}

/// The resolved values of some fields for many books at once.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_list_book_metadata(
    book_ids: Vec<String>,
    fields: Vec<String>,
    app: tauri::AppHandle,
) -> Result<Vec<BookMetadataValues>, CommandError> {
    crate::storage::blocking("library_list_book_metadata", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        list_book_metadata_inner(&conn, &book_ids, &fields)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn library_list_tags(app: tauri::AppHandle) -> Result<Vec<TagSummary>, CommandError> {
    crate::storage::blocking("library_list_tags", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        list_tags_inner(&conn)
    })
    .await
}

/// Books whose file values predate this build's extractors.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_books_needing_extraction(
    app: tauri::AppHandle,
) -> Result<Vec<String>, CommandError> {
    crate::storage::blocking("library_books_needing_extraction", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        books_needing_extraction_inner(&conn)
    })
    .await
}

/// Read one book's descriptive fields from its local file (not committed).
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_extract_file_metadata(
    book_id: String,
    app: tauri::AppHandle,
) -> Result<FileMetadataOutcome, CommandError> {
    crate::storage::blocking("library_extract_file_metadata", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let data_dir = tauri::Manager::state::<DataDir>(&app);
        extract_file_metadata(&db, &data_dir.0, &book_id)
    })
    .await
}
