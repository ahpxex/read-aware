//! IPC over a book's derived text (`read_aware_store::book_text`): the
//! extraction writes it a section and a chapter at a time, readers take the
//! chapter list, one chapter, or a search, never the whole text.
//!
//! Each book's file has its own connection, apart from the library
//! database's: a long write or scan of one book holds neither the library nor
//! another book. A search reads on a connection of its own and can be
//! cancelled by the id its caller gave it.
use read_aware_store::book_text::{self, search, BookTextFiles};
use read_aware_store::storage::{context_bundle_publication::advance_context_source, DataDir, Db};
use serde_json::value::RawValue;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

use crate::error::CommandError;

pub type Files = BookTextFiles;

/// Searches in flight, by the id their callers cancel them with.
#[derive(Default)]
pub struct Searches(Mutex<HashMap<String, Arc<AtomicBool>>>);

fn with_book<T>(
    app: &AppHandle,
    book_id: &str,
    task: impl FnOnce(&mut rusqlite::Connection) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let data_dir = app.state::<DataDir>();
    let conn = app.state::<Files>().connection(&data_dir.0, book_id)?;
    let mut conn = conn.lock()?;
    task(&mut conn)
}

/// Published text changed: a context proof taken before it is stale.
fn text_changed(app: &AppHandle) -> Result<(), CommandError> {
    let db = app.state::<Db>();
    let conn = db.0.lock()?;
    advance_context_source(&conn)
}

#[tauri::command]
pub async fn book_text_state(
    app: AppHandle,
    book_id: String,
) -> Result<Option<book_text::TextRun>, CommandError> {
    crate::storage::blocking("book_text_state", move || {
        with_book(&app, &book_id, |conn| book_text::state(conn))
    })
    .await
}

#[tauri::command]
pub async fn book_text_begin(
    app: AppHandle,
    book_id: String,
    content_version: String,
    section_count: u32,
    required: Vec<u32>,
    reset: bool,
) -> Result<book_text::Begun, CommandError> {
    crate::storage::blocking("book_text_begin", move || {
        let (prior, begun) = with_book(&app, &book_id, |conn| {
            let prior = book_text::state(conn)?;
            let begun = book_text::begin(
                conn,
                &book_id,
                &content_version,
                section_count,
                &required,
                reset,
            )?;
            Ok((prior, begun))
        })?;
        if prior.is_some_and(|prior| prior.finalized && prior.generation != begun.run.generation) {
            text_changed(&app)?;
        }
        Ok(begun)
    })
    .await
}

#[tauri::command]
pub async fn book_text_put_pieces(
    app: AppHandle,
    book_id: String,
    generation: String,
    items: Vec<book_text::PieceItem>,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_put_pieces", move || {
        with_book(&app, &book_id, |conn| {
            book_text::put_pieces(conn, &generation, items)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_put_outcomes(
    app: AppHandle,
    book_id: String,
    generation: String,
    failures: Vec<book_text::Failure>,
    unsupported: Vec<u32>,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_put_outcomes", move || {
        with_book(&app, &book_id, |conn| {
            book_text::put_outcomes(conn, &generation, &failures, &unsupported)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_piece_cuts(
    app: AppHandle,
    book_id: String,
    generation: String,
    from: u32,
    limit: u32,
    outlines: bool,
) -> Result<Vec<book_text::PieceCuts>, CommandError> {
    crate::storage::blocking("book_text_piece_cuts", move || {
        with_book(&app, &book_id, |conn| {
            book_text::piece_cuts(conn, &generation, from, limit, outlines)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_read_piece(
    app: AppHandle,
    book_id: String,
    generation: String,
    section_index: u32,
    from_part: u32,
    budget: usize,
) -> Result<Option<book_text::PieceRead>, CommandError> {
    crate::storage::blocking("book_text_read_piece", move || {
        with_book(&app, &book_id, |conn| {
            book_text::read_piece(conn, &generation, section_index, from_part, budget)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_reset_chapters(
    app: AppHandle,
    book_id: String,
    generation: String,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_reset_chapters", move || {
        with_book(&app, &book_id, |conn| {
            book_text::reset_chapters(conn, &generation)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_put_chapters(
    app: AppHandle,
    book_id: String,
    generation: String,
    items: Vec<book_text::ChapterItem>,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_put_chapters", move || {
        with_book(&app, &book_id, |conn| {
            book_text::put_chapters(conn, &generation, items)
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_finalize(
    app: AppHandle,
    book_id: String,
    generation: String,
    chapter_count: u32,
    outline: Option<Box<RawValue>>,
) -> Result<book_text::TextRun, CommandError> {
    crate::storage::blocking("book_text_finalize", move || {
        let run = with_book(&app, &book_id, |conn| {
            book_text::finalize(conn, &generation, chapter_count, outline.as_deref())
        })?;
        text_changed(&app)?;
        Ok(run)
    })
    .await
}

#[tauri::command]
pub async fn book_text_chapters(
    app: AppHandle,
    book_id: String,
    generation: String,
    from: u32,
    limit: u32,
) -> Result<Vec<book_text::ChapterMeta>, CommandError> {
    crate::storage::blocking("book_text_chapters", move || {
        with_book(&app, &book_id, |conn| {
            book_text::chapters(conn, &generation, from, limit)
        })
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn book_text_read_chapter(
    app: AppHandle,
    book_id: String,
    generation: String,
    chapter_index: u32,
    from_part: u32,
    budget: usize,
    with_layout: bool,
) -> Result<Option<book_text::ChapterRead>, CommandError> {
    crate::storage::blocking("book_text_read_chapter", move || {
        with_book(&app, &book_id, |conn| {
            book_text::read_chapter(
                conn,
                &generation,
                chapter_index,
                from_part,
                budget,
                with_layout,
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn book_text_outline(
    app: AppHandle,
    book_id: String,
    generation: String,
) -> Result<Option<Box<RawValue>>, CommandError> {
    crate::storage::blocking("book_text_outline", move || {
        with_book(&app, &book_id, |conn| book_text::outline(conn, &generation))
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn book_text_search(
    app: AppHandle,
    book_id: String,
    generation: String,
    queries: Vec<String>,
    limit: usize,
    through: Option<u32>,
    search_id: Option<String>,
) -> Result<Vec<search::Hit>, CommandError> {
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(id) = &search_id {
        app.state::<Searches>()
            .0
            .lock()?
            .insert(id.clone(), cancelled.clone());
    }
    let task_app = app.clone();
    let result = crate::storage::blocking("book_text_search", move || {
        let data_dir = task_app.state::<DataDir>();
        let conn = book_text::open_reader(&data_dir.0, &book_id)?.ok_or_else(|| {
            CommandError::new(
                "reader/stale-location",
                "The book's derived text was replaced",
            )
        })?;
        search::search(
            &conn,
            &generation,
            &queries,
            limit.min(100),
            through,
            &|| cancelled.load(Ordering::Relaxed),
        )
    })
    .await;
    if let Some(id) = &search_id {
        app.state::<Searches>().0.lock()?.remove(id);
    }
    result
}

#[tauri::command]
pub fn book_text_cancel_search(app: AppHandle, search_id: String) -> Result<(), CommandError> {
    if let Some(flag) = app.state::<Searches>().0.lock()?.get(&search_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn book_text_remove(app: AppHandle, book_id: String) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_remove", move || {
        let data_dir = app.state::<DataDir>();
        app.state::<Files>().remove(&data_dir.0, &book_id)?;
        text_changed(&app)
    })
    .await
}
