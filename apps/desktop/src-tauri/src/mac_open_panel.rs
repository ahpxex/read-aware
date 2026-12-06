//! Fast native macOS file and folder picker for book imports.
//!
//! `tauri-plugin-dialog` routes desktop opens through `rfd`, which on macOS:
//! 1. allocates a brand-new `NSOpenPanel` on every click (paying 130–1550 ms on
//!    the main thread to connect to `com.apple.appkit.xpc.openAndSavePanelService`,
//!    and cold-spawning the helper again once idle after the prior panel drops);
//! 2. presents it with `beginSheetModalForWindow:completionHandler:` (~280–350 ms
//!    synchronous main-thread stall plus the sheet-attach transition on every click);
//! 3. calls `blocking_pick_files()`, holding a Tokio worker thread until close,
//!    spawns throwaway threads per click, and uses deprecated `setAllowedFileTypes:`.
//!
//! On macOS this module keeps one pre-warmed, never-shown `NSOpenPanel` ready on
//! the main thread (allocated lazily after boot and replenished after each close),
//! caches its `UTType` `allowedContentTypes` array, presents via
//! `beginWithCompletionHandler:` (the standard macOS Open window), checks
//! `NSRemoteView.isValid` before touching the cached panel so an XPC helper exit
//! never throws `NSInternalInconsistencyException`, and returns `{ path, name, size }`
//! in a single IPC call. Non-macOS targets keep compile-time no-op stubs and use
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
/// without leading dots so Rust's pre-warmed default matches the frontend list
/// regardless of declaration order.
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

/// Default suffixes for the pre-warmed book picker: `external_open`'s registered
/// book extensions plus `zip` (for `.fb2.zip` archives — OS filters match only
/// the final suffix).
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) fn default_book_extensions() -> Vec<String> {
    let raw: Vec<String> = crate::external_open::BOOK_EXTENSIONS
        .iter()
        .copied()
        .chain(std::iter::once("zip"))
        .map(str::to_owned)
        .collect();
    normalize_extensions(&raw)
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
    use std::ffi::{c_char, c_void, CStr};
    use std::path::PathBuf;
    use std::rc::Rc;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    use block::ConcreteBlock;
    use cocoa::base::{id, nil};
    use cocoa::foundation::NSString;
    use objc::rc::autoreleasepool;
    use objc::runtime::{Class, BOOL, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};
    use tauri::{AppHandle, Manager};
    use tokio::sync::oneshot;

    use super::{default_book_extensions, normalize_extensions};

    /// Delay after window creation before pre-warming the first panel so cold
    /// boot and first paint finish uncontested.
    pub(super) const INITIAL_WARMUP_DELAY: Duration = Duration::from_millis(1_000);
    /// Quiet window after closing a panel before creating the next warm standby
    /// (also gives AppKit time to flush `NSOSPLastRootDirectory`).
    const REPLENISH_DELAY: Duration = Duration::from_millis(600);

    const NS_MODAL_RESPONSE_OK: isize = 1;
    const NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
    const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_UI: usize = 1 << 8;
    const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_MOUNTING: usize = 1 << 9;
    const LAST_ROOT_DIRECTORY_KEY: &str = "NSOSPLastRootDirectory";

    static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
    static WARMUP_GENERATION: AtomicU64 = AtomicU64::new(0);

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

    struct WarmPanel {
        panel: RetainedId,
        can_choose_files: bool,
        can_choose_directories: bool,
        allows_multiple: bool,
        can_create_directories: bool,
        extensions: Vec<String>,
        last_root_bookmark: Option<Vec<u8>>,
    }

    type PickSender = Rc<RefCell<Option<oneshot::Sender<Option<Vec<PathBuf>>>>>>;

    struct ActivePanel {
        panel: RetainedId,
        sender: PickSender,
    }

    #[derive(Default)]
    struct PanelState {
        warm: Option<WarmPanel>,
        active: Option<ActivePanel>,
        cached_filter: Option<CachedFilter>,
        warming: bool,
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

    /// Snapshot the bookmark AppKit stores for the app's most recently visited
    /// Open dialog folder. Byte equality avoids resolving bookmarks unless
    /// another dialog (e.g. font or backup import) changed the folder while our
    /// standby panel sat warm.
    unsafe fn read_last_root_bookmark() -> Option<Vec<u8>> {
        let defaults: id = msg_send![class!(NSUserDefaults), standardUserDefaults];
        if defaults == nil {
            return None;
        }
        let key = ns_string(LAST_ROOT_DIRECTORY_KEY);
        let data: id = msg_send![defaults, dataForKey: key.as_id()];
        if data == nil {
            return None;
        }
        let len: usize = msg_send![data, length];
        if len == 0 {
            return None;
        }
        let bytes: *const u8 = msg_send![data, bytes];
        if bytes.is_null() {
            return None;
        }
        Some(std::slice::from_raw_parts(bytes, len).to_vec())
    }

    unsafe fn resolve_bookmark_directory(bytes: &[u8]) -> Option<RetainedId> {
        let data: id = msg_send![
            class!(NSData),
            dataWithBytes: bytes.as_ptr().cast::<c_void>()
            length: bytes.len()
        ];
        if data == nil {
            return None;
        }
        let mut stale: BOOL = NO;
        let mut error: id = nil;
        let options =
            NS_URL_BOOKMARK_RESOLUTION_WITHOUT_UI | NS_URL_BOOKMARK_RESOLUTION_WITHOUT_MOUNTING;
        let url: id = msg_send![
            class!(NSURL),
            URLByResolvingBookmarkData: data
            options: options
            relativeToURL: nil
            bookmarkDataIsStale: &mut stale
            error: &mut error
        ];
        if url == nil {
            return None;
        }
        let is_file: BOOL = msg_send![url, isFileURL];
        if is_file == NO {
            return None;
        }
        let path_obj: id = msg_send![url, path];
        let path = ns_string_to_rust(path_obj)?;
        if !std::path::Path::new(&path).is_dir() {
            return None;
        }
        Some(RetainedId::retain(url))
    }

    /// Check whether an `NSOpenPanel`'s out-of-process ViewBridge connection is
    /// still alive. If `openAndSavePanelService` exited under memory pressure,
    /// mutating properties on the panel throws `NSInternalInconsistencyException`
    /// (`NSRemoteView invalid`); releasing it instead is safe and lets us fall
    /// back to a fresh panel.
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

    unsafe fn enable_active_space_behavior(panel: id) {
        let current: usize = msg_send![panel, collectionBehavior];
        let next = current | NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE;
        let _: () = msg_send![panel, setCollectionBehavior: next];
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

    /// Allocate and pre-configure one standby `NSOpenPanel` for book imports.
    /// Never holds `STATE` across `[NSOpenPanel openPanel]` because ViewBridge
    /// can service run-loop events while connecting to the XPC helper.
    unsafe fn create_warm_panel() -> Option<WarmPanel> {
        autoreleasepool(|| {
            let started = Instant::now();
            let raw: id = msg_send![class!(NSOpenPanel), openPanel];
            if raw == nil {
                return None;
            }
            let panel = RetainedId::retain(raw);
            if !is_panel_valid(panel.as_id()) {
                return None;
            }
            let extensions = default_book_extensions();
            let _: () = msg_send![panel.as_id(), setCanChooseFiles: YES];
            let _: () = msg_send![panel.as_id(), setCanChooseDirectories: NO];
            let _: () = msg_send![panel.as_id(), setAllowsMultipleSelection: YES];
            let _: () = msg_send![panel.as_id(), setCanCreateDirectories: NO];
            enable_active_space_behavior(panel.as_id());
            apply_filter(panel.as_id(), &extensions);
            let last_root_bookmark = read_last_root_bookmark();
            log::debug!(
                "warmed macOS open panel in {} ms",
                started.elapsed().as_millis()
            );
            Some(WarmPanel {
                panel,
                can_choose_files: true,
                can_choose_directories: false,
                allows_multiple: true,
                can_create_directories: false,
                extensions,
                last_root_bookmark,
            })
        })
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

    /// Schedule one debounced main-thread warmup after `delay`.
    pub(super) fn schedule_warmup(app: AppHandle, delay: Duration) {
        if SHUTTING_DOWN.load(Ordering::Acquire) {
            return;
        }
        let generation = WARMUP_GENERATION.fetch_add(1, Ordering::AcqRel) + 1;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            if SHUTTING_DOWN.load(Ordering::Acquire)
                || WARMUP_GENERATION.load(Ordering::Acquire) != generation
            {
                return;
            }
            let _ = app.run_on_main_thread(move || {
                if SHUTTING_DOWN.load(Ordering::Acquire)
                    || WARMUP_GENERATION.load(Ordering::Acquire) != generation
                {
                    return;
                }
                let should_warm = STATE.with(|cell| {
                    let mut state = cell.borrow_mut();
                    if state.warming || state.active.is_some() {
                        return false;
                    }
                    if let Some(existing) = state.warm.as_ref() {
                        if unsafe { is_panel_valid(existing.panel.as_id()) } {
                            return false;
                        }
                        state.warm = None;
                    }
                    state.warming = true;
                    true
                });
                if !should_warm {
                    return;
                }
                let built = unsafe { create_warm_panel() };
                STATE.with(|cell| {
                    let mut state = cell.borrow_mut();
                    state.warming = false;
                    if !SHUTTING_DOWN.load(Ordering::Acquire)
                        && state.warm.is_none()
                        && state.active.is_none()
                    {
                        state.warm = built;
                    }
                });
            });
        });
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

        // Cancel any queued warmup while a live panel is presenting.
        WARMUP_GENERATION.fetch_add(1, Ordering::AcqRel);

        let started = Instant::now();
        let requested_exts = normalize_extensions(&request.extensions);

        let candidate = STATE.with(|cell| cell.borrow_mut().warm.take());
        let valid_warm = candidate.filter(|warm| unsafe { is_panel_valid(warm.panel.as_id()) });
        let was_warm = valid_warm.is_some();

        let panel = match valid_warm {
            Some(warm) => unsafe {
                let id = warm.panel.as_id();
                autoreleasepool(|| {
                    if warm.can_choose_files != request.can_choose_files {
                        let _: () =
                            msg_send![id, setCanChooseFiles: bool_flag(request.can_choose_files)];
                    }
                    if warm.can_choose_directories != request.can_choose_directories {
                        let _: () = msg_send![id, setCanChooseDirectories: bool_flag(request.can_choose_directories)];
                    }
                    if warm.allows_multiple != request.allows_multiple {
                        let _: () = msg_send![id, setAllowsMultipleSelection: bool_flag(request.allows_multiple)];
                    }
                    if warm.can_create_directories != request.can_create_directories {
                        let _: () = msg_send![id, setCanCreateDirectories: bool_flag(request.can_create_directories)];
                    }
                    if warm.extensions != requested_exts {
                        apply_filter(id, &requested_exts);
                    }
                    let current_bookmark = read_last_root_bookmark();
                    if current_bookmark != warm.last_root_bookmark {
                        if let Some(bytes) = current_bookmark.as_deref() {
                            if let Some(url) = resolve_bookmark_directory(bytes) {
                                let _: () = msg_send![id, setDirectoryURL: url.as_id()];
                            }
                        }
                    }
                });
                warm.panel
            },
            None => unsafe {
                autoreleasepool(|| {
                    let raw: id = msg_send![class!(NSOpenPanel), openPanel];
                    if raw == nil {
                        return None;
                    }
                    let panel = RetainedId::retain(raw);
                    let id = panel.as_id();
                    let _: () = msg_send![id, setCanChooseFiles: bool_flag(request.can_choose_files)];
                    let _: () = msg_send![id, setCanChooseDirectories: bool_flag(request.can_choose_directories)];
                    let _: () = msg_send![id, setAllowsMultipleSelection: bool_flag(request.allows_multiple)];
                    let _: () = msg_send![id, setCanCreateDirectories: bool_flag(request.can_create_directories)];
                    enable_active_space_behavior(id);
                    apply_filter(id, &requested_exts);
                    Some(panel)
                })
                .unwrap_or_else(|| RetainedId(nil))
            },
        };

        if panel.as_id() == nil {
            let _ = sender.send(None);
            return;
        }

        unsafe {
            autoreleasepool(|| {
                let message = ns_string(&request.title);
                let _: () = msg_send![panel.as_id(), setMessage: message.as_id()];
                let appearance = parent_window_appearance(&app, &window_label);
                let appearance_id = appearance.as_ref().map_or(nil, RetainedId::as_id);
                let _: () = msg_send![panel.as_id(), setAppearance: appearance_id];
            });
        }

        let shared_sender: PickSender = Rc::new(RefCell::new(Some(sender)));
        let raw_panel = panel.as_id();
        let block_panel = Rc::new(RefCell::new(Some(unsafe { RetainedId::retain(raw_panel) })));

        STATE.with(|cell| {
            cell.borrow_mut().active = Some(ActivePanel {
                panel,
                sender: Rc::clone(&shared_sender),
            });
        });

        let app_for_done = app.clone();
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
            if !SHUTTING_DOWN.load(Ordering::Acquire) {
                schedule_warmup(app_for_done.clone(), REPLENISH_DELAY);
            }
        })
        .copy();

        unsafe {
            let _: () = msg_send![raw_panel, beginWithCompletionHandler: &*handler];
        }
        log::info!(
            "opened macOS {} picker ({}) in {} ms",
            request.kind,
            if was_warm { "warm" } else { "cold" },
            started.elapsed().as_millis()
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

    /// Close any open panel and drop the cached standby (main thread).
    pub(super) fn cancel_and_clear(permanent: bool) {
        if permanent {
            SHUTTING_DOWN.store(true, Ordering::Release);
        }
        WARMUP_GENERATION.fetch_add(1, Ordering::AcqRel);
        let (active, warm, filter) = STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            let filter = if permanent {
                state.cached_filter.take()
            } else {
                None
            };
            (state.active.take(), state.warm.take(), filter)
        });
        drop(warm);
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

/// Queue the initial post-boot `NSOpenPanel` warmup (macOS only).
#[cfg(target_os = "macos")]
pub(crate) fn schedule_initial_warmup(app: tauri::AppHandle) {
    imp::schedule_warmup(app, imp::INITIAL_WARMUP_DELAY);
}

/// Cancel an open panel and drop the standby when the main window closes.
#[cfg(target_os = "macos")]
pub(crate) fn on_main_window_destroyed() {
    imp::cancel_and_clear(false);
}

/// Permanently stop warmups and tear down any open/cached panel on app exit.
#[cfg(target_os = "macos")]
pub(crate) fn shutdown() {
    imp::cancel_and_clear(true);
}

/// Open a single-folder picker backed by the same pre-warmed `NSOpenPanel`.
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

/// macOS book file picker: opens a pre-warmed `NSOpenPanel` with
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
    fn default_book_extensions_includes_all_registered_formats_plus_zip() {
        let defaults = default_book_extensions();
        assert_eq!(
            defaults.len(),
            crate::external_open::BOOK_EXTENSIONS.len() + 1
        );
        assert!(defaults.contains(&"zip".to_owned()));
        for ext in crate::external_open::BOOK_EXTENSIONS {
            assert!(defaults.contains(&ext.to_owned()), "missing {ext}");
        }
        // Must match the frontend BOOK_FILE_EXTENSIONS canonical set (24 suffixes).
        let frontend: Vec<String> = [
            "epub", "mobi", "prc", "azw3", "azw", "kf8", "fb2", "fbz", "zip", "cbz", "cbr", "cb7",
            "cbt", "txt", "text", "html", "htm", "xhtml", "md", "markdown", "docx", "odt", "rtf",
            "pdf",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        assert_eq!(defaults, normalize_extensions(&frontend));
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
