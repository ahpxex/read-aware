//! Where book files are kept, for the settings page, and the thread that
//! brings them there (`read_aware_store::storage::book_storage` owns the rules).
//!
//! The mover works while the app is used: one book at a time, the database
//! held only to pick a book and to record its move. It stops for a backup, a
//! restore and a location that is away, and picks up where it was at the next
//! launch. The webview reads the state through `book_storage_read` and hears
//! `book-storage-changed` when it is worth reading again.

use crate::error::CommandError;
use crate::storage::{self, blocking, BookStorageStatus, DataDir, Db, MoveFailure};
use schemars::JsonSchema;
use serde::Serialize;
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

pub const EVENT: &str = "book-storage-changed";
/// Leave the launch to the shelf.
const FIRST_PASS: Duration = Duration::from_secs(5);
/// How soon to look again for a folder that is away, or after a backup.
const RETRY: Duration = Duration::from_secs(30);
const ANNOUNCE_EVERY: Duration = Duration::from_millis(500);

#[derive(Default)]
struct Mover {
    /// Counts changes of the location or its settings; a copy under way for
    /// an earlier one stops.
    generation: u64,
    /// The bytes copied of the book being moved, while one is.
    copying: Option<u64>,
    /// Why the last pass stopped short.
    problem: Option<CommandError>,
    /// Whether the last pass found a folder of books out of reach.
    away: bool,
}

#[derive(Default)]
pub struct BookMover {
    state: Mutex<Mover>,
    woken: Condvar,
}

impl BookMover {
    fn state(&self) -> MutexGuard<'_, Mover> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
    /// The location, a pause or the files changed: look again now.
    pub fn poke(&self) {
        self.state().generation += 1;
        self.woken.notify_all();
    }
}

/// The state of book storage, as the settings page shows it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookStorage {
    location: BookStorageStatus,
    /// A book is being moved right now.
    moving: bool,
    /// Bytes copied of that book.
    copied_bytes: u64,
    /// The error code of what stopped the last move, until one succeeds.
    problem: Option<String>,
}

fn read<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<BookStorage, CommandError> {
    let location = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        storage::book_storage_status(&conn)?
    };
    let mover = app.state::<BookMover>();
    let state = mover.state();
    Ok(BookStorage {
        moving: state.copying.is_some(),
        copied_bytes: state.copying.unwrap_or(0),
        problem: state
            .problem
            .as_ref()
            .filter(|_| location.waiting_books > 0)
            .map(|error| error.code.clone()),
        location,
    })
}

fn announce<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Err(error) = app.emit(EVENT, ()) {
        log::warn!("the book storage change could not be announced: {error}");
    }
}

pub fn start<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    let spawned = std::thread::Builder::new()
        .name("book-mover".into())
        .spawn(move || {
            let mover = app.state::<BookMover>();
            let mut seen = mover.state().generation;
            let mut wait = Some(FIRST_PASS);
            loop {
                {
                    let state = mover.state();
                    let changed = |state: &mut Mover| state.generation == seen;
                    let state = match wait {
                        Some(wait) => {
                            mover
                                .woken
                                .wait_timeout_while(state, wait, changed)
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .0
                        }
                        None => mover
                            .woken
                            .wait_while(state, changed)
                            .unwrap_or_else(|poisoned| poisoned.into_inner()),
                    };
                    seen = state.generation;
                }
                wait = match pass(&app, &mover, seen) {
                    Ok(wait) => wait,
                    Err(error) => {
                        log::error!("moving book files stopped: {error}");
                        mover.state().problem = Some(error);
                        announce(&app);
                        Some(RETRY)
                    }
                };
            }
        });
    if let Err(error) = spawned {
        log::error!("the book mover failed to start; books stay where they are: {error}");
    }
}

/// Move what is not in the current location, then clear away what moves left
/// behind. Answers when to look again without being woken.
fn pass<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    mover: &BookMover,
    generation: u64,
) -> Result<Option<Duration>, CommandError> {
    let db = app.state::<Db>();
    let data_dir = app.state::<DataDir>();
    let data_dir = &data_dir.0;
    let current = || mover.state().generation == generation;
    let mut after = String::new();
    let mut moved = 0u64;
    let mut failure = None;
    let mut announced = Instant::now();
    while current() {
        let next = {
            let conn = db.0.lock()?;
            if storage::moving_paused(&conn)? || storage::held(data_dir) {
                None
            } else {
                storage::next_book_move(&conn, &after)?
            }
        };
        let Some(book) = next else { break };
        after.clone_from(&book.key);
        mover.state().copying = Some(0);
        let copied = storage::copy_book_file(data_dir, &book, |bytes| {
            let mut state = mover.state();
            state.copying = Some(bytes);
            let going = state.generation == generation;
            drop(state);
            if announced.elapsed() >= ANNOUNCE_EVERY {
                announced = Instant::now();
                announce(app);
            }
            going
        });
        match copied {
            Ok(()) => {
                let mut conn = db.0.lock()?;
                if storage::commit_book_move(
                    &mut conn,
                    data_dir,
                    &book,
                    storage::LEFTOVER_GRACE_MS,
                )? {
                    moved += 1;
                }
            }
            // One unreadable file must not keep the others from moving; it
            // stays where it is and counts as waiting.
            Err(MoveFailure::Source(error)) => {
                log::warn!("a book file could not be read to move it: {error}");
                failure = Some(error);
            }
            Err(MoveFailure::Target(error)) => {
                log::warn!("the book folder cannot take files: {error}");
                failure = Some(error);
                break;
            }
            Err(MoveFailure::Stopped) => break,
        }
        if announced.elapsed() >= ANNOUNCE_EVERY {
            announced = Instant::now();
            announce(app);
        }
    }
    let (left, status) = {
        let mut conn = db.0.lock()?;
        let left = storage::sweep_leftovers(&mut conn, data_dir, false)?;
        (left, storage::book_storage_status(&conn)?)
    };
    let away = !status.reachable || status.unreachable_books > 0;
    let changed = {
        let mut state = mover.state();
        let code = |error: &Option<CommandError>| error.as_ref().map(|error| error.code.clone());
        let changed =
            state.copying.is_some() || state.away != away || code(&state.problem) != code(&failure);
        state.copying = None;
        state.away = away;
        state.problem = failure;
        changed
    };
    if moved > 0 {
        log::info!(
            "moved {moved} book file(s); {} still to move",
            status.waiting_books
        );
    }
    if changed {
        announce(app);
    }
    // A folder's return, and the end of a backup, are not announced.
    let held = status.waiting_books > 0 && storage::held(data_dir);
    let retry = (away || held).then_some(RETRY);
    let sweep = left.map(|ms| Duration::from_millis(ms.max(0) as u64 + 100));
    Ok([retry, sweep].into_iter().flatten().min())
}

/// Where book files are and what is still to be moved.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_read<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<BookStorage, CommandError> {
    blocking("book_storage_read", move || read(&app)).await
}

/// Let the user choose the folder book files are kept in; `None` when they
/// cancel. Books already here follow in the background.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_choose(
    app: tauri::AppHandle,
    window: tauri::Window,
    title: String,
) -> Result<Option<BookStorage>, CommandError> {
    #[cfg(desktop)]
    {
        let Some(folder) = crate::folder_dialog::pick_folder(&app, &window, title).await? else {
            return Ok(None);
        };
        blocking("book_storage_choose", move || {
            change(&app, |conn, data_dir| {
                storage::choose_book_folder(conn, data_dir, &folder)
            })
            .map(Some)
        })
        .await
    }
    #[cfg(not(desktop))]
    {
        // A phone's library lives in the app's own sandbox.
        let _ = (app, window, title);
        Err(CommandError::new(
            storage::CODE_BOOK_STORAGE_INVALID,
            "Book files cannot be kept elsewhere on this device",
        ))
    }
}

/// Changes the location or its settings, has the mover look again, and answers
/// with the state after it.
fn change<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    change: impl FnOnce(&mut rusqlite::Connection, &std::path::Path) -> Result<(), CommandError>,
) -> Result<BookStorage, CommandError> {
    {
        let db = app.state::<Db>();
        let mut conn = db.0.lock()?;
        change(&mut conn, &app.state::<DataDir>().0)?;
    }
    app.state::<BookMover>().poke();
    read(app)
}

/// Keep book files in the library's own directory again.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_use_library<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<BookStorage, CommandError> {
    blocking("book_storage_use_library", move || {
        change(&app, |conn, data_dir| {
            storage::use_library_folder(conn, data_dir)
        })
    })
    .await
}

/// Pause the move, or go on with it (also after what stopped it was put
/// right).
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_pause<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    paused: bool,
) -> Result<BookStorage, CommandError> {
    blocking("book_storage_pause", move || {
        change(&app, |conn, _| storage::set_moving_paused(conn, paused))
    })
    .await
}

/// The files in folders that are gone for good are not coming back: keep
/// their books as books whose file is not on this device.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_give_up<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<BookStorage, CommandError> {
    blocking("book_storage_give_up", move || {
        change(&app, |conn, _| {
            let books = storage::give_up_unreachable(conn)?;
            log::info!("gave up the files of {books} book(s) in unreachable folders");
            Ok(())
        })
    })
    .await
}

/// Show the current book folder in the system's file manager.
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_storage_reveal<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), CommandError> {
    let store = app.clone();
    let folder = blocking("book_storage_reveal", move || {
        let db = store.state::<Db>();
        let conn = db.0.lock()?;
        storage::current_book_folder(&conn, &store.state::<DataDir>().0)
    })
    .await?;
    #[cfg(desktop)]
    if let Some(answered) = crate::stand_ins::reveal(&app, &folder).await {
        return answered;
    }
    blocking("book_storage_reveal", move || {
        tauri_plugin_opener::reveal_item_in_dir(folder)
            .map_err(|error| CommandError::internal(format!("revealing the book folder: {error}")))
    })
    .await
}

#[cfg(test)]
#[path = "book_storage_tests.rs"]
mod tests;
