//! IPC over a book's derived text (`read_aware_store::book_text`): the
//! extraction writes it a section and a chapter at a time, readers take the
//! chapter list, one chapter, or a search, never the whole text.
//!
//! Each book's file has its own connection, apart from the library
//! database's: a long write or scan of one book holds neither the library nor
//! another book. A search reads on a connection of its own and can be
//! cancelled by the id its caller gave it.
use read_aware_store::book_text::{self, prefilter, search, shelf};
use read_aware_store::storage::{
    context_bundle_publication::advance_context_source, list_text_sources_inner, DataDir, Db,
};
use serde_json::value::RawValue;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

use crate::error::CommandError;

/// Searches in flight, by the id their callers cancel them with.
#[derive(Default)]
pub struct Searches(Mutex<HashMap<String, Arc<AtomicBool>>>);

fn with_book<R: tauri::Runtime, T>(
    app: &AppHandle<R>,
    book_id: &str,
    task: impl FnOnce(&mut rusqlite::Connection) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let data_dir = app.state::<DataDir>();
    let conn = book_text::connection(&data_dir.0, book_id)?;
    let mut conn = conn.lock()?;
    task(&mut conn)
}

/// Published text changed: a context proof taken before it is stale.
fn text_changed<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), CommandError> {
    let db = app.state::<Db>();
    let conn = db.0.lock()?;
    advance_context_source(&conn)
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_state<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
) -> Result<Option<book_text::TextRun>, CommandError> {
    crate::storage::blocking("book_text_state", move || {
        book_text::state_of(&app.state::<DataDir>().0, &book_id)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_begin<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_put_pieces<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
    generation: String,
    items: Vec<book_text::PieceItem>,
    folds: Vec<book_text::FoldItem>,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_put_pieces", move || {
        with_book(&app, &book_id, |conn| {
            book_text::put_pieces(conn, &generation, items, folds)
        })
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_put_outcomes<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_piece_cuts<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_read_piece<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_reset_chapters<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_put_chapters<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_finalize<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_chapters<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn book_text_read_chapter<R: tauri::Runtime>(
    app: AppHandle<R>,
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

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_outline<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
    generation: String,
) -> Result<Option<Box<RawValue>>, CommandError> {
    crate::storage::blocking("book_text_outline", move || {
        with_book(&app, &book_id, |conn| book_text::outline(conn, &generation))
    })
    .await
}

/// A read-only connection to the book's file, for a scan that runs beside
/// its writer.
fn reader<R: tauri::Runtime>(
    app: &AppHandle<R>,
    book_id: &str,
) -> Result<rusqlite::Connection, CommandError> {
    let data_dir = app.state::<DataDir>();
    book_text::open_reader(&data_dir.0, book_id)?.ok_or_else(|| {
        CommandError::new(
            "reader/stale-location",
            "The book's derived text was replaced",
        )
    })
}

#[crate::ipc::contract]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn book_text_search<R: tauri::Runtime>(
    app: AppHandle<R>,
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
    let flag = cancelled.clone();
    let result = crate::storage::blocking("book_text_search", move || {
        search::search(
            &|| reader(&task_app, &book_id),
            &generation,
            &queries,
            limit.min(100),
            through,
            &|| flag.load(Ordering::Relaxed),
        )
    })
    .await;
    if let Some(id) = &search_id {
        app.state::<Searches>().0.lock()?.remove(id);
    }
    result
}

/// Search the stored texts of the shelf, or of the books of `book_ids`, in
/// one call: a shelf of thousands would otherwise be thousands of round trips.
/// `virtual_versions` is what each plugin book the caller knows now holds.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_search_shelf<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_ids: Option<Vec<String>>,
    virtual_versions: HashMap<String, String>,
    queries: Vec<String>,
    limit: usize,
    search_id: Option<String>,
) -> Result<shelf::ShelfSearch, CommandError> {
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(id) = &search_id {
        app.state::<Searches>()
            .0
            .lock()?
            .insert(id.clone(), cancelled.clone());
    }
    let task_app = app.clone();
    let flag = cancelled.clone();
    let result = crate::storage::blocking("book_text_search_shelf", move || {
        let sources = {
            let db = task_app.state::<Db>();
            let conn = db.0.lock()?;
            list_text_sources_inner(&conn, book_ids.as_deref(), &virtual_versions)?
        };
        shelf::search_shelf(
            &task_app.state::<DataDir>().0,
            &sources,
            &queries,
            limit.min(100),
            &|| flag.load(Ordering::Relaxed),
        )
    })
    .await;
    if let Some(id) = &search_id {
        app.state::<Searches>().0.lock()?.remove(id);
    }
    result
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_fold_locales<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
    generation: String,
) -> Result<Vec<String>, CommandError> {
    crate::storage::blocking("book_text_fold_locales", move || {
        prefilter::fold_locales(&reader(&app, &book_id)?, &generation)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn book_text_search_candidates<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
    generation: String,
    needles: Vec<prefilter::Needle>,
    scope: Option<Vec<[u32; 2]>>,
    from: u32,
    want: usize,
    search_id: Option<String>,
) -> Result<prefilter::Candidates, CommandError> {
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(id) = &search_id {
        app.state::<Searches>()
            .0
            .lock()?
            .insert(id.clone(), cancelled.clone());
    }
    let task_app = app.clone();
    let flag = cancelled.clone();
    let result = crate::storage::blocking("book_text_search_candidates", move || {
        prefilter::candidates(
            &|| reader(&task_app, &book_id),
            &generation,
            &needles,
            scope.as_deref(),
            from,
            want.min(10_000),
            &|| flag.load(Ordering::Relaxed),
        )
    })
    .await;
    if let Some(id) = &search_id {
        app.state::<Searches>().0.lock()?.remove(id);
    }
    result
}

#[crate::ipc::contract]
#[tauri::command]
pub fn book_text_cancel_search<R: tauri::Runtime>(
    app: AppHandle<R>,
    search_id: String,
) -> Result<(), CommandError> {
    if let Some(flag) = app.state::<Searches>().0.lock()?.get(&search_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn book_text_remove<R: tauri::Runtime>(
    app: AppHandle<R>,
    book_id: String,
) -> Result<(), CommandError> {
    crate::storage::blocking("book_text_remove", move || {
        let data_dir = app.state::<DataDir>();
        book_text::remove_files(&data_dir.0, &book_id)?;
        text_changed(&app)
    })
    .await
}

#[cfg(test)]
#[path = "book_text_tests.rs"]
mod tests;
