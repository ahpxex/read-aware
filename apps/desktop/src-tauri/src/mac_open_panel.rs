//! On-demand native macOS file and folder picker for book imports.
//!
//! `tauri-plugin-dialog` routes desktop opens through `rfd`, which on macOS:
//! 1. presents `NSOpenPanel` via `beginSheetModalForWindow:completionHandler:`
//!    (~280–350 ms synchronous main-thread stall plus the sheet transition on
//!    every click);
//! 2. calls `blocking_pick_files()`, holding a Tokio worker thread until close,
//!    spawns throwaway threads per click, sets `CGShieldingWindowLevel()`, and
//!    uses deprecated `setAllowedFileTypes:`.
//!
//! On macOS this module creates a fresh `NSOpenPanel` strictly on demand (no
//! startup pre-warming, no persistent standby XPC process, no post-close
//! replenish hitch), caches only the immutable `UTType` filter array, presents
//! via `beginWithCompletionHandler:` (the standard macOS Open window), focuses
//! an already-open panel on re-entry, and returns `{ path, name, size }` in a
//! single IPC call. Non-macOS targets keep compile-time no-op stubs and use
//! their existing picker paths.

use std::path::PathBuf;

use serde::Serialize;

use crate::error::CommandError;

/// One picked book file descriptor returned directly from the native picker.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PickedBookFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Canonicalize extension filters into a sorted, deduplicated lowercase list
/// without leading dots so the cached `UTType` array hits regardless of order.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) fn normalize_extensions(extensions: &[String]) -> Vec<String> {
    let mut normalized: Vec<String> = extensions
        .iter()
        .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|ext| !ext.is_empty())
        .collect();
    normalized.sort();
    normalized.dedup();
    normalized
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn stat_picked_files(paths: Vec<PathBuf>) -> Result<Vec<PickedBookFile>, CommandError> {
    paths
        .into_iter()
        .map(|path| {
            let metadata = std::fs::metadata(&path).map_err(|err| {
                CommandError::context(
                    &format!("Failed to inspect selected book {}", path.display()),
                    err,
                )
            })?;
            let path_text = path
                .to_str()
                .ok_or_else(|| {
                    CommandError::internal(format!(
                        "Selected file path is not valid UTF-8: {}",
                        path.display()
                    ))
                })?
                .to_owned();
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or(&path_text)
                .to_owned();
            Ok(PickedBookFile {
                path: path_text,
                name,
                size: metadata.len(),
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
mod imp {
    use std::cell::RefCell;
    use std::ffi::{c_char, CStr};
    use std::path::PathBuf;
    use std::rc::Rc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    use block::ConcreteBlock;
    use cocoa::base::{id, nil};
    use cocoa::foundation::NSString;
    use objc::rc::autoreleasepool;
    use objc::runtime::{Class, BOOL, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};
    use tauri::{AppHandle, Manager};
    use tokio::sync::oneshot;

    use super::normalize_extensions;

    const NS_MODAL_RESPONSE_OK: isize = 1;
    const NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;

    static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

    /// Owns a +1 Objective-C reference on the main thread. Never `Send`.
    struct RetainedId(id);

    impl RetainedId {
        unsafe fn retain(ptr: id) -> Self {
            if ptr != nil {
                let _: id = msg_send![ptr, retain];
            }
            Self(ptr)
        }

        unsafe fn from_owned(ptr: id) -> Self {
            Self(ptr)
        }

        fn as_id(&self) -> id {
            self.0
        }

        /// Hand ownership to the enclosing run-loop autorelease pool so AppKit
        /// finishes unwinding a panel completion block before `dealloc` runs.
        unsafe fn autorelease(self) {
            if self.0 != nil {
                let _: id = msg_send![self.0, autorelease];
            }
            std::mem::forget(self);
        }
    }

    impl Drop for RetainedId {
        fn drop(&mut self) {
            if self.0 != nil {
                unsafe {
                    let _: () = msg_send![self.0, release];
                }
            }
        }
    }

    struct CachedFilter {
        extensions: Vec<String>,
        uses_content_types: bool,
        array: RetainedId,
    }

    type PickSender = Rc<RefCell<Option<oneshot::Sender<Option<Vec<PathBuf>>>>>>;

    struct ActivePanel {
        panel: RetainedId,
        sender: PickSender,
    }

    #[derive(Default)]
    struct PanelState {
        active: Option<ActivePanel>,
        cached_filter: Option<CachedFilter>,
    }

    thread_local! {
        static STATE: RefCell<PanelState> = RefCell::new(PanelState::default());
    }

    pub(super) struct PanelRequest {
        pub kind: &'static str,
        pub title: String,
        pub can_choose_files: bool,
        pub can_choose_directories: bool,
        pub allows_multiple: bool,
        pub can_create_directories: bool,
        pub extensions: Vec<String>,
    }

    unsafe fn ns_string(text: &str) -> RetainedId {
        RetainedId::from_owned(NSString::alloc(nil).init_str(text))
    }

    unsafe fn ns_string_to_rust(value: id) -> Option<String> {
        if value == nil {
            return None;
        }
        let ptr: *const c_char = msg_send![value, UTF8String];
        if ptr.is_null() {
            return None;
        }
        CStr::from_ptr(ptr).to_str().ok().map(str::to_owned)
    }

    /// Check whether an open `NSOpenPanel`'s ViewBridge connection is still
    /// alive before focusing or cancelling it, so an XPC crash mid-dialog
    /// cannot throw `NSInternalInconsistencyException` or strand the caller.
    unsafe fn is_panel_valid(panel: id) -> bool {
        if panel == nil {
            return false;
        }
        let content: id = msg_send![panel, contentView];
        if content == nil {
            return false;
        }
        let Some(remote_cls) = Class::get("NSRemoteView") else {
            return true;
        };
        let mut stack = vec![content];
        while let Some(view) = stack.pop() {
            let is_remote: BOOL = msg_send![view, isKindOfClass: remote_cls];
            if is_remote == YES {
                let responds: BOOL = msg_send![view, respondsToSelector: sel!(isValid)];
                if responds == YES {
                    let valid: BOOL = msg_send![view, isValid];
                    if valid == NO {
                        return false;
                    }
                }
            }
            let subviews: id = msg_send![view, subviews];
            if subviews != nil {
                let count: usize = msg_send![subviews, count];
                for index in 0..count {
                    let child: id = msg_send![subviews, objectAtIndex: index];
                    if child != nil {
                        stack.push(child);
                    }
                }
            }
        }
        true
    }

    unsafe fn build_filter(panel: id, extensions: &[String]) -> CachedFilter {
        let supports_content_types: BOOL =
            msg_send![panel, respondsToSelector: sel!(setAllowedContentTypes:)];
        if supports_content_types == YES {
            if let Some(ut_cls) = Class::get("UTType") {
                let list: id =
                    msg_send![class!(NSMutableArray), arrayWithCapacity: extensions.len()];
                for ext in extensions {
                    let ns_ext = ns_string(ext);
                    let ut_type: id = msg_send![ut_cls, typeWithFilenameExtension: ns_ext.as_id()];
                    if ut_type != nil {
                        let _: () = msg_send![list, addObject: ut_type];
                    }
                }
                let immutable: id = msg_send![list, copy];
                return CachedFilter {
                    extensions: extensions.to_vec(),
                    uses_content_types: true,
                    array: RetainedId::from_owned(immutable),
                };
            }
        }
        let list: id = msg_send![class!(NSMutableArray), arrayWithCapacity: extensions.len()];
        for ext in extensions {
            let ns_ext = ns_string(ext);
            let _: () = msg_send![list, addObject: ns_ext.as_id()];
        }
        let immutable: id = msg_send![list, copy];
        CachedFilter {
            extensions: extensions.to_vec(),
            uses_content_types: false,
            array: RetainedId::from_owned(immutable),
        }
    }

    /// Apply `extensions` without holding `STATE` across AppKit calls.
    unsafe fn apply_filter(panel: id, extensions: &[String]) {
        if extensions.is_empty() {
            let supports_content_types: BOOL =
                msg_send![panel, respondsToSelector: sel!(setAllowedContentTypes:)];
            if supports_content_types == YES {
                let empty: id = msg_send![class!(NSArray), array];
                let _: () = msg_send![panel, setAllowedContentTypes: empty];
            } else {
                let _: () = msg_send![panel, setAllowedFileTypes: nil];
            }
            return;
        }
        let cached = STATE.with(|cell| {
            let state = cell.borrow();
            state
                .cached_filter
                .as_ref()
                .filter(|entry| entry.extensions == extensions)
                .map(|entry| {
                    (
                        entry.uses_content_types,
                        RetainedId::retain(entry.array.as_id()),
                    )
                })
        });
        let (uses_content_types, array) = match cached {
            Some(hit) => hit,
            None => {
                let built = build_filter(panel, extensions);
                let result = (
                    built.uses_content_types,
                    RetainedId::retain(built.array.as_id()),
                );
                STATE.with(|cell| {
                    cell.borrow_mut().cached_filter = Some(built);
                });
                result
            }
        };
        if uses_content_types {
            let _: () = msg_send![panel, setAllowedContentTypes: array.as_id()];
        } else {
            let _: () = msg_send![panel, setAllowedFileTypes: array.as_id()];
        }
    }

    unsafe fn focus_panel(panel: id) {
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        if app != nil {
            let _: () = msg_send![app, activateIgnoringOtherApps: YES];
        }
        let _: () = msg_send![panel, makeKeyAndOrderFront: nil];
    }

    fn bool_flag(value: bool) -> BOOL {
        if value {
            YES
        } else {
            NO
        }
    }

    unsafe fn extract_urls(panel: id) -> Vec<PathBuf> {
        let urls: id = msg_send![panel, URLs];
        if urls == nil {
            return Vec::new();
        }
        let count: usize = msg_send![urls, count];
        let mut paths = Vec::with_capacity(count);
        for index in 0..count {
            let url: id = msg_send![urls, objectAtIndex: index];
            if url == nil {
                continue;
            }
            let is_file: BOOL = msg_send![url, isFileURL];
            if is_file == NO {
                continue;
            }
            let path_obj: id = msg_send![url, path];
            if let Some(path) = ns_string_to_rust(path_obj) {
                paths.push(PathBuf::from(path));
            }
        }
        paths
    }

    unsafe fn parent_window_appearance(app: &AppHandle, window_label: &str) -> Option<RetainedId> {
        let window = app.get_webview_window(window_label)?;
        let ns_window = window.ns_window().ok()? as id;
        if ns_window == nil {
            return None;
        }
        let appearance: id = msg_send![ns_window, appearance];
        if appearance == nil {
            None
        } else {
            Some(RetainedId::retain(appearance))
        }
    }

    /// Must run on the macOS main thread.
    pub(super) fn present_on_main(
        app: AppHandle,
        window_label: String,
        request: PanelRequest,
        sender: oneshot::Sender<Option<Vec<PathBuf>>>,
    ) {
        if SHUTTING_DOWN.load(Ordering::Acquire) {
            let _ = sender.send(None);
            return;
        }

        // If a panel is already open, surface it instead of stacking a second one.
        let existing_active = STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            let active = state.active.as_ref()?;
            if unsafe { is_panel_valid(active.panel.as_id()) } {
                return Some(Ok(unsafe { RetainedId::retain(active.panel.as_id()) }));
            }
            // The XPC helper died while the panel was open without calling its
            // completion block: drop the dead waiter cleanly and open a new one.
            state.active.take().map(Err)
        });
        match existing_active {
            Some(Ok(panel)) => {
                unsafe { focus_panel(panel.as_id()) };
                let _ = sender.send(None);
                return;
            }
            Some(Err(dead)) => {
                if let Some(stale_tx) = dead.sender.borrow_mut().take() {
                    let _ = stale_tx.send(None);
                }
                unsafe { dead.panel.autorelease() };
            }
            None => {}
        }

        let started = Instant::now();
        let requested_exts = normalize_extensions(&request.extensions);

        let panel = unsafe {
            autoreleasepool(|| {
                let raw: id = msg_send![class!(NSOpenPanel), openPanel];
                if raw == nil {
                    return None;
                }
                let panel = RetainedId::retain(raw);
                let id = panel.as_id();
                let _: () = msg_send![id, setCanChooseFiles: bool_flag(request.can_choose_files)];
                let _: () = msg_send![id, setCanChooseDirectories: bool_flag(request.can_choose_directories)];
                let _: () =
                    msg_send![id, setAllowsMultipleSelection: bool_flag(request.allows_multiple)];
                let _: () = msg_send![id, setCanCreateDirectories: bool_flag(request.can_create_directories)];
                let behavior: usize = msg_send![id, collectionBehavior];
                let _: () = msg_send![
                    id,
                    setCollectionBehavior: behavior | NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE
                ];
                apply_filter(id, &requested_exts);
                let message = ns_string(&request.title);
                let _: () = msg_send![id, setMessage: message.as_id()];
                let appearance = parent_window_appearance(&app, &window_label);
                let appearance_id = appearance.as_ref().map_or(nil, RetainedId::as_id);
                let _: () = msg_send![id, setAppearance: appearance_id];
                Some(panel)
            })
        };
        let Some(panel) = panel else {
            let _ = sender.send(None);
            return;
        };

        let init_ms = started.elapsed().as_millis();
        let shared_sender: PickSender = Rc::new(RefCell::new(Some(sender)));
        let raw_panel = panel.as_id();
        let block_panel = Rc::new(RefCell::new(Some(unsafe { RetainedId::retain(raw_panel) })));

        STATE.with(|cell| {
            cell.borrow_mut().active = Some(ActivePanel {
                panel,
                sender: Rc::clone(&shared_sender),
            });
        });

        let app_for_done = app;
        let label_for_done = window_label;
        let handler = ConcreteBlock::new(move |response: isize| {
            let Some(panel) = block_panel.borrow_mut().take() else {
                return;
            };
            let picked = if response == NS_MODAL_RESPONSE_OK {
                Some(unsafe { autoreleasepool(|| extract_urls(panel.as_id())) })
            } else {
                None
            };
            let active = STATE.with(|cell| {
                let mut state = cell.borrow_mut();
                if state
                    .active
                    .as_ref()
                    .is_some_and(|entry| entry.panel.as_id() == panel.as_id())
                {
                    state.active.take()
                } else {
                    None
                }
            });
            // Defer panel deallocation to the outer main run-loop pool so
            // AppKit finishes unwinding this completion callback safely.
            if let Some(entry) = active {
                unsafe { entry.panel.autorelease() };
            }
            unsafe { panel.autorelease() };

            if !SHUTTING_DOWN.load(Ordering::Acquire) {
                if let Some(win) = app_for_done.get_webview_window(&label_for_done) {
                    if let Ok(ns_window) = win.ns_window() {
                        let ns_window = ns_window as id;
                        if ns_window != nil {
                            unsafe {
                                let _: () = msg_send![ns_window, makeKeyAndOrderFront: nil];
                            }
                        }
                    }
                }
            }

            if let Some(tx) = shared_sender.borrow_mut().take() {
                let _ = tx.send(picked);
            }
        })
        .copy();

        let begin_started = Instant::now();
        unsafe {
            let _: () = msg_send![raw_panel, beginWithCompletionHandler: &*handler];
        }
        log::info!(
            "opened macOS {} picker in {} ms (init {} ms, begin {} ms)",
            request.kind,
            started.elapsed().as_millis(),
            init_ms,
            begin_started.elapsed().as_millis(),
        );
    }

    pub(super) fn focus_active_on_main() {
        let panel = STATE.with(|cell| {
            let state = cell.borrow();
            let active = state.active.as_ref()?;
            if unsafe { is_panel_valid(active.panel.as_id()) } {
                Some(unsafe { RetainedId::retain(active.panel.as_id()) })
            } else {
                None
            }
        });
        if let Some(panel) = panel {
            unsafe { focus_panel(panel.as_id()) };
        }
    }

    /// Close any open panel (and drop the cached filter on exit). Main thread only.
    pub(super) fn cancel_and_clear(permanent: bool) {
        if permanent {
            SHUTTING_DOWN.store(true, Ordering::Release);
        }
        let (active, filter) = STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            let filter = if permanent {
                state.cached_filter.take()
            } else {
                None
            };
            (state.active.take(), filter)
        });
        drop(filter);
        if let Some(active) = active {
            if unsafe { is_panel_valid(active.panel.as_id()) } {
                unsafe {
                    let _: () = msg_send![active.panel.as_id(), cancel: nil];
                }
            }
            if let Some(tx) = active.sender.borrow_mut().take() {
                let _ = tx.send(None);
            }
            unsafe { active.panel.autorelease() };
        }
    }
}

/// Cancel an open panel when the main window closes.
#[cfg(target_os = "macos")]
pub(crate) fn on_main_window_destroyed() {
    imp::cancel_and_clear(false);
}

/// Tear down any open panel and cached filter on app exit.
#[cfg(target_os = "macos")]
pub(crate) fn shutdown() {
    imp::cancel_and_clear(true);
}

/// Open a single-folder picker via a fresh non-sheet `NSOpenPanel`.
#[cfg(target_os = "macos")]
pub(crate) async fn pick_folder(
    app: &tauri::AppHandle,
    window: &tauri::Window,
    title: String,
) -> Result<Option<PathBuf>, CommandError> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    let window_label = window.label().to_owned();
    let request = imp::PanelRequest {
        kind: "folder",
        title,
        can_choose_files: false,
        can_choose_directories: true,
        allows_multiple: false,
        can_create_directories: true,
        extensions: Vec::new(),
    };
    app.run_on_main_thread(move || {
        imp::present_on_main(app_handle, window_label, request, sender);
    })
    .map_err(crate::tauri_error::tauri_error)?;
    let picked = receiver
        .await
        .map_err(|_| CommandError::internal("folder dialog closed without a result"))?;
    Ok(picked.and_then(|mut paths| paths.drain(..).next()))
}

/// macOS book file picker: opens an on-demand `NSOpenPanel` with
/// `beginWithCompletionHandler:` and stats picked files in one IPC round-trip.
/// Returns `None` on cancel (or when focusing an already-open panel).
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn book_files_pick(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    title: String,
    extensions: Vec<String>,
) -> Result<Option<Vec<PickedBookFile>>, CommandError> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    let window_label = window.label().to_owned();
    let request = imp::PanelRequest {
        kind: "book",
        title,
        can_choose_files: true,
        can_choose_directories: false,
        allows_multiple: true,
        can_create_directories: false,
        extensions,
    };
    app.run_on_main_thread(move || {
        imp::present_on_main(app_handle, window_label, request, sender);
    })
    .map_err(crate::tauri_error::tauri_error)?;
    let Some(paths) = receiver
        .await
        .map_err(|_| CommandError::internal("book dialog closed without a result"))?
    else {
        return Ok(None);
    };
    if paths.is_empty() {
        return Ok(Some(Vec::new()));
    }
    crate::storage::blocking("book_files_pick", move || {
        stat_picked_files(paths).map(Some)
    })
    .await
}

/// Off macOS the frontend uses `plugin-dialog` (desktop/iOS) or the Android
/// parked picker; keep the command registered for `generate_handler!`.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn book_files_pick() -> Option<Vec<PickedBookFile>> {
    None
}

/// Bring an already-open macOS `NSOpenPanel` back in front of the main window
/// if the user clicks Import again while the standalone panel sits behind it.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn book_picker_focus(app: tauri::AppHandle) -> Result<(), CommandError> {
    crate::storage::on_main_thread(&app, imp::focus_active_on_main).await
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn book_picker_focus() {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn normalize_extensions_trims_strips_dots_lowercases_sorts_and_dedupes() {
        let input: Vec<String> = vec![
            ".PDF".into(),
            " epub ".into(),
            "pdf".into(),
            "".into(),
            ".".into(),
            "  ".into(),
            "azw3".into(),
            ".EPUB".into(),
        ];
        assert_eq!(normalize_extensions(&input), vec!["azw3", "epub", "pdf"]);
    }

    #[test]
    fn stat_picked_files_returns_path_name_and_exact_byte_size() {
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("Dune.epub");
        let mut file = std::fs::File::create(&file_path).unwrap();
        file.write_all(b"hello book bytes").unwrap();

        let result = stat_picked_files(vec![file_path.clone()]).unwrap();
        assert_eq!(
            result,
            vec![PickedBookFile {
                path: file_path.to_str().unwrap().to_owned(),
                name: "Dune.epub".to_owned(),
                size: 16,
            }]
        );
    }

    #[test]
    fn stat_picked_files_reports_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone.epub");
        let err = stat_picked_files(vec![missing]).unwrap_err();
        assert!(err.message.contains("Failed to inspect selected book"));
    }
}
