//! Fast native macOS file and folder picker for book imports.
//!
//! `tauri-plugin-dialog` routes desktop opens through `rfd`, which on macOS:
//! 1. allocates a brand-new `NSOpenPanel` on every click (130–1550 ms on the
//!    main thread connecting to `com.apple.appkit.xpc.openAndSavePanelService`);
//! 2. presents it with `beginSheetModalForWindow:completionHandler:` (~280–350 ms
//!    synchronous main-thread stall plus the sheet transition on every click);
//! 3. calls `blocking_pick_files()`, holding a Tokio worker thread until close,
//!    spawns throwaway threads per click, sets `CGShieldingWindowLevel()`, and
//!    uses deprecated `setAllowedFileTypes:`.
//!
//! On macOS this module:
//! - warms one `NSOpenPanel` once, while the shelf is showing and nobody touches
//!   the app (`book_picker_warmup`, invoked from `useBookPickerWarmup.ts`): it
//!   stops the main thread for 300 ms and more, and the very first Import click
//!   then skips the ~900 ms XPC spawn;
//! - reuses that same `NSOpenPanel` across subsequent opens (zero post-close
//!   140–250 ms rebuild hitch on the main thread), resetting its configuration
//!   explicitly every time and syncing `directoryURL` only when another dialog
//!   changed `NSOSPLastRootDirectory`;
//! - falls back to a fresh `NSOpenPanel` when `NSRemoteView.isValid` is false
//!   (preventing `NSInternalInconsistencyException` if the XPC helper exited)
//!   or when re-opened within `REUSE_COOLDOWN` (300 ms), where ViewBridge's
//!   prior dismissal has not settled yet;
//! - presents via `beginWithCompletionHandler:` (the standard macOS Open window),
//!   focuses an already-open panel on re-entry, and returns `{ path, name, size }`
//!   in a single IPC call. Non-macOS targets keep compile-time no-op stubs.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::Serialize;

use crate::error::CommandError;

/// One picked book file descriptor returned directly from the native picker.
#[derive(Debug, Serialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PickedBookFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Minimum gap after dismissing an `NSOpenPanel` before reusing it. Re-opening
/// the same panel within ~150 ms of cancellation hits a ~400 ms ViewBridge
/// dismissal wait on macOS, slower than allocating a fresh warm-XPC panel (~135 ms).
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
const REUSE_COOLDOWN: Duration = Duration::from_millis(300);

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReuseDecision {
    /// Pre-warmed panel that has never been presented yet.
    Warm,
    /// Previously shown panel whose dismissal has settled past `REUSE_COOLDOWN`.
    Reused,
    /// Dismissed too recently; allocate a fresh panel instead of stalling.
    CoolingDown,
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn decide_reuse(
    last_closed_at: Option<Instant>,
    now: Instant,
    cooldown: Duration,
) -> ReuseDecision {
    match last_closed_at {
        None => ReuseDecision::Warm,
        Some(closed) if now.saturating_duration_since(closed) >= cooldown => ReuseDecision::Reused,
        Some(_) => ReuseDecision::CoolingDown,
    }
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

    use super::{
        decide_reuse, default_book_extensions, normalize_extensions, ReuseDecision, REUSE_COOLDOWN,
    };

    const NS_MODAL_RESPONSE_OK: isize = 1;
    const NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
    const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_UI: usize = 1 << 8;
    const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_MOUNTING: usize = 1 << 9;
    const LAST_ROOT_DIRECTORY_KEY: &str = "NSOSPLastRootDirectory";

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
        /// finishes unwinding a panel callback or dismissal before `dealloc`.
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

    #[derive(Clone)]
    struct PanelConfig {
        can_choose_files: bool,
        can_choose_directories: bool,
        allows_multiple: bool,
        can_create_directories: bool,
        extensions: Vec<String>,
    }

    struct ReusablePanel {
        panel: RetainedId,
        config: PanelConfig,
        /// `None` for the idle pre-warmed panel before its first presentation.
        last_closed_at: Option<Instant>,
        last_root_bookmark: Option<Vec<u8>>,
    }

    type PickSender = Rc<RefCell<Option<oneshot::Sender<Option<Vec<PathBuf>>>>>>;

    struct ActivePanel {
        panel: RetainedId,
        sender: PickSender,
    }

    #[derive(Default)]
    struct PanelState {
        reusable: Option<ReusablePanel>,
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

    /// Snapshot AppKit's last-visited Open dialog folder bookmark. Byte equality
    /// skips bookmark resolution and directory reloads unless another dialog
    /// (e.g. font or backup import) changed the folder between opens.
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
    /// mutating properties throws `NSInternalInconsistencyException`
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

    unsafe fn configure_panel(panel: id, config: &PanelConfig, apply_extensions: bool) {
        let _: () = msg_send![panel, setCanChooseFiles: bool_flag(config.can_choose_files)];
        let _: () =
            msg_send![panel, setCanChooseDirectories: bool_flag(config.can_choose_directories)];
        let _: () = msg_send![panel, setAllowsMultipleSelection: bool_flag(config.allows_multiple)];
        let _: () =
            msg_send![panel, setCanCreateDirectories: bool_flag(config.can_create_directories)];
        let _: () = msg_send![panel, setResolvesAliases: YES];
        let _: () = msg_send![panel, setTreatsFilePackagesAsDirectories: NO];
        let behavior: usize = msg_send![panel, collectionBehavior];
        let _: () = msg_send![
            panel,
            setCollectionBehavior: behavior | NS_WINDOW_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE
        ];
        if apply_extensions {
            apply_filter(panel, &config.extensions);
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

    /// Idempotent post-mount warmup on the main thread. Never holds `STATE`
    /// across `[NSOpenPanel openPanel]` because ViewBridge pumps run-loop
    /// events while connecting to the XPC helper.
    pub(super) fn warmup_on_main() {
        if SHUTTING_DOWN.load(Ordering::Acquire) {
            return;
        }
        let should_warm = STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            if state.warming || state.active.is_some() {
                return false;
            }
            if let Some(existing) = state.reusable.as_ref() {
                if unsafe { is_panel_valid(existing.panel.as_id()) } {
                    return false;
                }
                state.reusable = None;
            }
            state.warming = true;
            true
        });
        if !should_warm {
            return;
        }

        let built = unsafe {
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
                let config = PanelConfig {
                    can_choose_files: true,
                    can_choose_directories: false,
                    allows_multiple: true,
                    can_create_directories: false,
                    extensions: default_book_extensions(),
                };
                configure_panel(panel.as_id(), &config, true);
                let last_root_bookmark = read_last_root_bookmark();
                if let Some(bytes) = last_root_bookmark.as_deref() {
                    if let Some(url) = resolve_bookmark_directory(bytes) {
                        let _: () = msg_send![panel.as_id(), setDirectoryURL: url.as_id()];
                    }
                }
                // Prime column/directory state without presenting a window or
                // stealing focus (halves first `beginWithCompletionHandler:` time).
                let _: () = msg_send![panel.as_id(), validateVisibleColumns];
                log::info!(
                    "warmed macOS open panel in {} ms",
                    started.elapsed().as_millis()
                );
                Some(ReusablePanel {
                    panel,
                    config,
                    last_closed_at: None,
                    last_root_bookmark,
                })
            })
        };

        STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            state.warming = false;
            if !SHUTTING_DOWN.load(Ordering::Acquire)
                && state.reusable.is_none()
                && state.active.is_none()
            {
                state.reusable = built;
            }
        });
    }

    /// Must run on the macOS main thread.
    pub(super) fn present_on_main(
        app: AppHandle,
        window_label: String,
        request: PanelRequest,
        invoked_at: Instant,
        sender: oneshot::Sender<Option<Vec<PathBuf>>>,
    ) {
        let queue_ms = Instant::now()
            .saturating_duration_since(invoked_at)
            .as_millis();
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
        let target_config = PanelConfig {
            can_choose_files: request.can_choose_files,
            can_choose_directories: request.can_choose_directories,
            allows_multiple: request.allows_multiple,
            can_create_directories: request.can_create_directories,
            extensions: normalize_extensions(&request.extensions),
        };

        let candidate = STATE.with(|cell| cell.borrow_mut().reusable.take());
        let picked_candidate = candidate.and_then(|entry| {
            if !unsafe { is_panel_valid(entry.panel.as_id()) } {
                drop(entry);
                return None;
            }
            match decide_reuse(entry.last_closed_at, started, REUSE_COOLDOWN) {
                ReuseDecision::Warm => Some((entry, "warm")),
                ReuseDecision::Reused => Some((entry, "reused")),
                ReuseDecision::CoolingDown => {
                    // Defer deallocation so the prior dismissal finishes unwinding.
                    unsafe { entry.panel.autorelease() };
                    None
                }
            }
        });

        let (panel, mode) = match picked_candidate {
            Some((entry, mode)) => unsafe {
                let id = entry.panel.as_id();
                autoreleasepool(|| {
                    let mode_changed = entry.config.can_choose_files
                        != target_config.can_choose_files
                        || entry.config.can_choose_directories
                            != target_config.can_choose_directories;
                    let filter_changed =
                        mode_changed || entry.config.extensions != target_config.extensions;
                    if mode == "reused"
                        || mode_changed
                        || entry.config.allows_multiple != target_config.allows_multiple
                        || entry.config.can_create_directories
                            != target_config.can_create_directories
                    {
                        configure_panel(id, &target_config, filter_changed);
                    } else if filter_changed {
                        apply_filter(id, &target_config.extensions);
                    }
                    let current_bookmark = read_last_root_bookmark();
                    if current_bookmark != entry.last_root_bookmark {
                        if let Some(bytes) = current_bookmark.as_deref() {
                            if let Some(url) = resolve_bookmark_directory(bytes) {
                                let _: () = msg_send![id, setDirectoryURL: url.as_id()];
                            }
                        }
                    }
                });
                (entry.panel, mode)
            },
            None => unsafe {
                let fresh = autoreleasepool(|| {
                    let raw: id = msg_send![class!(NSOpenPanel), openPanel];
                    if raw == nil {
                        return None;
                    }
                    let panel = RetainedId::retain(raw);
                    configure_panel(panel.as_id(), &target_config, true);
                    Some(panel)
                });
                let Some(panel) = fresh else {
                    let _ = sender.send(None);
                    return;
                };
                (panel, "cold")
            },
        };

        unsafe {
            autoreleasepool(|| {
                let message = ns_string(&request.title);
                let _: () = msg_send![panel.as_id(), setMessage: message.as_id()];
                let appearance = parent_window_appearance(&app, &window_label);
                let appearance_id = appearance.as_ref().map_or(nil, RetainedId::as_id);
                let _: () = msg_send![panel.as_id(), setAppearance: appearance_id];
            });
        }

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
        let config_for_done = target_config;
        let handler = ConcreteBlock::new(move |response: isize| {
            let Some(panel) = block_panel.borrow_mut().take() else {
                return;
            };
            let (picked, bookmark) = unsafe {
                autoreleasepool(|| {
                    let urls = if response == NS_MODAL_RESPONSE_OK {
                        Some(extract_urls(panel.as_id()))
                    } else {
                        None
                    };
                    (urls, read_last_root_bookmark())
                })
            };
            let still_valid =
                !SHUTTING_DOWN.load(Ordering::Acquire) && unsafe { is_panel_valid(panel.as_id()) };
            let stale_active = STATE.with(|cell| {
                let mut state = cell.borrow_mut();
                let removed = if state
                    .active
                    .as_ref()
                    .is_some_and(|entry| entry.panel.as_id() == panel.as_id())
                {
                    state.active.take()
                } else {
                    None
                };
                if still_valid && state.reusable.is_none() && state.active.is_none() {
                    if let Some(active_entry) = removed {
                        state.reusable = Some(ReusablePanel {
                            panel: active_entry.panel,
                            config: config_for_done.clone(),
                            last_closed_at: Some(Instant::now()),
                            last_root_bookmark: bookmark,
                        });
                        return None;
                    }
                }
                removed
            });
            // Defer deallocation of any dropped ref onto the outer run-loop
            // pool so AppKit finishes unwinding this completion callback safely.
            if let Some(entry) = stale_active {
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
            "opened macOS {} picker ({}) in {} ms (queue {} ms, init {} ms, begin {} ms)",
            request.kind,
            mode,
            invoked_at.elapsed().as_millis(),
            queue_ms,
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

    /// Close any open panel and drop the cached reusable panel (main thread).
    pub(super) fn cancel_and_clear(permanent: bool) {
        if permanent {
            SHUTTING_DOWN.store(true, Ordering::Release);
        }
        let (active, reusable, filter) = STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            let filter = if permanent {
                state.cached_filter.take()
            } else {
                None
            };
            (state.active.take(), state.reusable.take(), filter)
        });
        drop(reusable);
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

/// Cancel an open panel and drop the reusable instance when the main window closes.
#[cfg(target_os = "macos")]
pub(crate) fn on_main_window_destroyed() {
    imp::cancel_and_clear(false);
}

/// Tear down any open/reusable panel and cached filter on app exit.
#[cfg(target_os = "macos")]
pub(crate) fn shutdown() {
    imp::cancel_and_clear(true);
}

/// Open a single-folder picker backed by the same reusable `NSOpenPanel`.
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
    let invoked_at = Instant::now();
    app.run_on_main_thread(move || {
        imp::present_on_main(app_handle, window_label, request, invoked_at, sender);
    })
    .map_err(crate::tauri_error::tauri_error)?;
    let picked = receiver
        .await
        .map_err(|_| CommandError::internal("folder dialog closed without a result"))?;
    Ok(picked.and_then(|mut paths| paths.drain(..).next()))
}

/// Pre-warm the reusable macOS `NSOpenPanel` once, at a moment nobody touches the
/// app (`useBookPickerWarmup.ts`). Safe to call repeatedly.
#[cfg(target_os = "macos")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_picker_warmup(app: tauri::AppHandle) -> Result<(), CommandError> {
    crate::storage::on_main_thread(&app, imp::warmup_on_main).await
}

#[cfg(not(target_os = "macos"))]
#[crate::ipc::contract]
#[tauri::command]
pub fn book_picker_warmup() -> Result<(), CommandError> {
    Ok(())
}

/// macOS book file picker: opens the pre-warmed reusable `NSOpenPanel` with
/// `beginWithCompletionHandler:` and stats picked files in one IPC round-trip.
/// Returns `None` on cancel (or when focusing an already-open panel).
#[cfg(target_os = "macos")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_files_pick(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    title: String,
    extensions: Vec<String>,
) -> Result<Option<Vec<PickedBookFile>>, CommandError> {
    let request = crate::stand_ins::OpenDialog {
        title: Some(title.clone()),
        directory: false,
        multiple: true,
        filters: vec![crate::stand_ins::DialogFilter {
            name: None,
            extensions: extensions.clone(),
        }],
    };
    if let Some(answer) = crate::stand_ins::open(&app, &request).await {
        let Some(paths) = answer? else {
            return Ok(None);
        };
        return crate::storage::blocking("book_files_pick", move || {
            stat_picked_files(paths).map(Some)
        })
        .await;
    }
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
    let invoked_at = Instant::now();
    app.run_on_main_thread(move || {
        imp::present_on_main(app_handle, window_label, request, invoked_at, sender);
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
#[crate::ipc::contract]
#[tauri::command]
pub fn book_files_pick(
    _title: String,
    _extensions: Vec<String>,
) -> Result<Option<Vec<PickedBookFile>>, CommandError> {
    Ok(None)
}

/// Bring an already-open macOS `NSOpenPanel` back in front of the main window
/// if the user clicks Import again while the standalone panel sits behind it.
#[cfg(target_os = "macos")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn book_picker_focus(app: tauri::AppHandle) -> Result<(), CommandError> {
    crate::storage::on_main_thread(&app, imp::focus_active_on_main).await
}

#[cfg(not(target_os = "macos"))]
#[crate::ipc::contract]
#[tauri::command]
pub fn book_picker_focus() -> Result<(), CommandError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn decide_reuse_distinguishes_warm_reused_and_cooling_down() {
        let base = Instant::now();
        assert_eq!(
            decide_reuse(None, base, REUSE_COOLDOWN),
            ReuseDecision::Warm
        );
        assert_eq!(
            decide_reuse(
                Some(base),
                base + Duration::from_millis(150),
                REUSE_COOLDOWN
            ),
            ReuseDecision::CoolingDown
        );
        assert_eq!(
            decide_reuse(Some(base), base + REUSE_COOLDOWN, REUSE_COOLDOWN),
            ReuseDecision::Reused
        );
        assert_eq!(
            decide_reuse(Some(base), base + Duration::from_secs(5), REUSE_COOLDOWN),
            ReuseDecision::Reused
        );
    }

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
