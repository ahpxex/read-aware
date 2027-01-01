//! ReadAware's on-device store, shared by the desktop app and the `ra` CLI.
//!
//! SQLite is the source of truth: `storage::events` appends to the domain event
//! log and `storage::apply` updates the projections in the same transaction.
//! Blob bytes live under `<data_dir>/blobs/`. Nothing here depends on Tauri;
//! the desktop crate wraps these functions in IPC commands and owns every OS
//! and webview integration.

pub mod book_archive;
pub mod book_export;
pub mod book_format;
pub mod book_metadata;
pub mod book_text;
pub mod comic_metadata;
pub mod covers;
pub mod data_export;
pub mod desktop_preferences;
pub mod entry_names;
pub mod error;
pub mod fb2_metadata;
pub mod file_name;
#[cfg(test)]
mod fuzz_regressions;
pub mod import;
pub mod kobo_annotations;
mod lenient_xml;
pub mod metadata;
pub mod mobi_metadata;
pub mod office_metadata;
mod package;
pub mod palm_book;
pub mod pdf_metadata;
pub mod plugin_id;
pub mod reading_notifications;
pub mod reminder_delivery;
pub mod secrets;
pub mod storage;
pub mod text_fold;
mod zip_file;
