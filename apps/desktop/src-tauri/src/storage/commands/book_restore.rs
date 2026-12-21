//! IPC commands over `read_aware_store::storage::book_restore`.
use crate::error::CommandError;
use crate::storage::*;
use crate::storage::{DataDir, Db, EventRow};
use tauri::Manager;

/// The removal that took a book out of the library, while it is out: what a
/// reader still showing it says ("removed on another device").
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_book_removal(
    app: tauri::AppHandle,
    book_id: String,
) -> Result<Option<BookRemoval>, CommandError> {
    crate::storage::blocking("library_book_removal", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        book_removal(&conn, &book_id)
    })
    .await
}

/// Keep a removed book: `event` is the `book.restored` this device minted.
/// The removal it voids is undone on every device, with what the book held.
#[crate::ipc::contract]
#[tauri::command]
pub async fn library_restore_book(
    app: tauri::AppHandle,
    book_id: String,
    event: EventRow,
) -> Result<BookRestoreReceipt, CommandError> {
    crate::storage::blocking("library_restore_book", move || {
        let db = app.state::<Db>();
        let data = app.state::<DataDir>();
        let mut conn = db.0.lock()?;
        restore_book(&mut conn, &data.0, &book_id, &event)
    })
    .await
}
