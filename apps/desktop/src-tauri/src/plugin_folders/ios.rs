//! iOS: `PluginFolderBridge.m` lets the reader pick a folder of the Files app
//! and hands over a bookmark of it, which opens the same folder again after a
//! restart, wherever it was moved. Resolved, the folder is a directory like any
//! other (`directory.rs`) while its security-scoped access is held.
use super::{unavailable, Chosen};
use crate::error::CommandError;
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

/// The bridge's entry points, handed over from its load-time constructor:
/// release builds strip the export table a symbol lookup would need.
#[derive(Clone, Copy)]
struct Bridge {
    start: extern "C" fn(u64),
    /// Resolves a bookmark and begins its access: the folder's path as a
    /// `malloc`ed C string the caller frees, or null where it is gone.
    open: extern "C" fn(*const c_char) -> *mut c_char,
    close: extern "C" fn(*const c_char),
    /// Waits for a file iCloud keeps elsewhere; whether it is here now.
    fetch: extern "C" fn(*const c_char) -> bool,
}

static BRIDGE: OnceLock<Bridge> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

type Outcome = Result<Option<Chosen>, CommandError>;
/// The pick under way; a newer one lets go of it, as if it had been cancelled.
static PENDING: Mutex<Option<(u64, tokio::sync::oneshot::Sender<Outcome>)>> = Mutex::new(None);

#[no_mangle]
pub extern "C" fn ra_register_plugin_folder_bridge(
    start: extern "C" fn(u64),
    open: extern "C" fn(*const c_char) -> *mut c_char,
    close: extern "C" fn(*const c_char),
    fetch: extern "C" fn(*const c_char) -> bool,
) {
    let _ = BRIDGE.set(Bridge {
        start,
        open,
        close,
        fetch,
    });
}

/// The picker resolved: a name with its bookmark, neither when cancelled, or
/// what went wrong. The strings belong to the bridge for this call only.
#[no_mangle]
pub extern "C" fn ra_plugin_folder_picked(
    id: u64,
    name: *const c_char,
    bookmark: *const c_char,
    error: *const c_char,
) {
    let text = |pointer: *const c_char| {
        // SAFETY: null or NUL-terminated, and alive until this call returns.
        (!pointer.is_null()).then(|| {
            unsafe { CStr::from_ptr(pointer) }
                .to_string_lossy()
                .into_owned()
        })
    };
    let outcome = match (text(error), text(name), text(bookmark)) {
        (Some(error), ..) => Err(CommandError::internal(error)),
        (None, Some(name), Some(location)) => Ok(Some(Chosen {
            name,
            location,
            shown_path: None,
        })),
        _ => Ok(None),
    };
    let Ok(mut pending) = PENDING.lock() else {
        return;
    };
    if pending.as_ref().is_some_and(|(waiting, _)| *waiting == id) {
        if let Some((_, sender)) = pending.take() {
            // The waiter only disappears if the command itself was dropped.
            let _ = sender.send(outcome);
        }
    }
}

fn bridge() -> Result<Bridge, CommandError> {
    BRIDGE
        .get()
        .copied()
        .ok_or_else(|| CommandError::internal("PluginFolderBridge was not registered"))
}
fn c_string(value: &str) -> Result<CString, CommandError> {
    CString::new(value).map_err(|_| CommandError::internal("a folder's name contains NUL"))
}

pub(super) async fn pick() -> Outcome {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    *PENDING.lock()? = Some((id, sender));
    (bridge()?.start)(id);
    receiver.await.unwrap_or(Ok(None))
}

/// Where the bookmarked folder is now, with its access begun.
pub(super) fn path(location: &str) -> Result<PathBuf, CommandError> {
    extern "C" {
        fn free(pointer: *mut c_void);
    }
    let bookmark = c_string(location)?;
    let pointer = (bridge()?.open)(bookmark.as_ptr());
    if pointer.is_null() {
        return Err(unavailable("The bookmarked folder is gone"));
    }
    // SAFETY: a NUL-terminated `strdup` copy the bridge no longer holds.
    let path = unsafe { CStr::from_ptr(pointer) }
        .to_string_lossy()
        .into_owned();
    unsafe { free(pointer.cast()) };
    Ok(path.into())
}

pub(super) fn give_up(location: &str) {
    if let (Ok(bridge), Ok(bookmark)) = (bridge(), c_string(location)) {
        (bridge.close)(bookmark.as_ptr());
    }
}

/// Brings a file from iCloud Drive that is listed here and kept there.
pub(super) fn fetch(path: &std::path::Path) -> Result<bool, CommandError> {
    let path = c_string(&path.to_string_lossy())?;
    Ok((bridge()?.fetch)(path.as_ptr()))
}
