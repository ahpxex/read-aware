//! Background mode (desktop, off by default: General → Keep running in the
//! background). With it on, closing the main window hides it instead of
//! quitting, so reminders and alarms still ring; a menu-bar / system-tray icon
//! offers Open and Quit, and on macOS the Dock icon reopens the window too.
//!
//! The webview owns the close button (platform/window-close.ts) and asks
//! `background_hide_main` first; quitting, from the tray or with Cmd+Q, always
//! takes the coordinated exit (exit_coordination.rs), which flushes the page.
//!
//! The setting is published from the one preferences publication point
//! (desktop_preferences.rs), at boot and on every write; the tray labels come
//! from the shell strings the webview publishes in the app's language.
#[cfg(desktop)]
mod desktop {
    use crate::reminders::{show_main_window, ShellStrings, SHELL_STRINGS_KEY};
    use read_aware_store::desktop_preferences::{parse as parse_preferences, GENERAL_KEY};
    use rusqlite::Connection;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use tauri::image::Image;
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::TrayIconBuilder;
    use tauri::{AppHandle, Manager};

    const TRAY_ID: &str = "background";
    const OPEN_ID: &str = "background-open";
    const QUIT_ID: &str = "background-quit";
    /// A monochrome mark: macOS tints it for the menu bar (a template image).
    const TRAY_ICON: &[u8] = include_bytes!("../icons/tray-template.png");

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct TrayLabels {
        open: String,
        quit: String,
    }

    impl From<&ShellStrings> for TrayLabels {
        fn from(strings: &ShellStrings) -> Self {
            Self {
                open: strings.tray_open.clone(),
                quit: strings.tray_quit.clone(),
            }
        }
    }

    pub struct Background {
        enabled: AtomicBool,
        labels: Mutex<TrayLabels>,
    }

    impl Background {
        fn labels(&self) -> TrayLabels {
            self.labels
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        }
    }

    /// At boot, from the stored preferences and strings (a malformed record reads as off).
    pub fn initialize(app: &AppHandle, conn: &Connection) {
        let enabled = read_kv(conn, GENERAL_KEY)
            .map(|value| match parse_preferences(value.as_deref()) {
                Ok(preferences) => preferences.keep_running_in_background,
                Err(error) => {
                    log::warn!("general settings unreadable; background mode stays off: {error}");
                    false
                }
            })
            .unwrap_or(false);
        let labels = TrayLabels::from(&ShellStrings::read(conn));
        app.manage(Background {
            enabled: AtomicBool::new(enabled),
            labels: Mutex::new(labels),
        });
        apply(app);
    }

    fn read_kv(conn: &Connection, key: &str) -> Option<Option<String>> {
        match read_aware_store::storage::get_kv_inner(conn, key) {
            Ok(value) => Some(value),
            Err(error) => {
                log::warn!("{key} could not be read: {error}");
                None
            }
        }
    }

    /// After a committed preferences write. The caller holds the database, so
    /// this reads only the written values and hands the tray work to the main
    /// thread without waiting for it.
    pub fn after_commit(app: &AppHandle, entries: &[(String, Option<String>)]) {
        let Some(state) = app.try_state::<Background>() else {
            return;
        };
        let mut changed = false;
        for (key, value) in entries {
            if key == GENERAL_KEY {
                let enabled = parse_preferences(value.as_deref())
                    .map(|preferences| preferences.keep_running_in_background)
                    .unwrap_or(false);
                changed |= state.enabled.swap(enabled, Ordering::SeqCst) != enabled;
            } else if key == SHELL_STRINGS_KEY {
                let labels = TrayLabels::from(&ShellStrings::parse(value.as_deref()));
                let mut current = state.labels.lock().unwrap_or_else(|p| p.into_inner());
                if *current != labels {
                    *current = labels;
                    changed = true;
                }
            }
        }
        if changed {
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || apply(&handle)) {
                log::warn!("background mode change could not reach the main thread: {error}");
            }
        }
    }

    fn enabled(app: &AppHandle) -> bool {
        app.try_state::<Background>()
            .is_some_and(|state| state.enabled.load(Ordering::SeqCst))
    }

    /// Show, relabel or remove the tray icon to match the setting.
    fn apply(app: &AppHandle) {
        let Some(state) = app.try_state::<Background>() else {
            return;
        };
        if !state.enabled.load(Ordering::SeqCst) {
            // Nothing could reopen a hidden window once its tray is gone.
            if app.remove_tray_by_id(TRAY_ID).is_some() {
                let hidden = app
                    .get_webview_window("main")
                    .is_some_and(|window| !window.is_visible().unwrap_or(true));
                if hidden {
                    show_main_window(app);
                }
            }
            return;
        }
        let menu = match tray_menu(app, &state.labels()) {
            Ok(menu) => menu,
            Err(error) => {
                log::error!("background tray menu could not be built: {error}");
                return;
            }
        };
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            if let Err(error) = tray.set_menu(Some(menu)) {
                log::warn!("background tray menu could not be relabelled: {error}");
            }
            return;
        }
        let icon = match Image::from_bytes(TRAY_ICON) {
            Ok(icon) => icon,
            Err(error) => {
                log::error!("background tray icon could not be decoded: {error}");
                return;
            }
        };
        let built = TrayIconBuilder::with_id(TRAY_ID)
            .icon(icon)
            .icon_as_template(true)
            .tooltip("ReadAware")
            .menu(&menu)
            .on_menu_event(|app, event| match event.id().as_ref() {
                OPEN_ID => show_main_window(app),
                QUIT_ID => quit(app),
                _ => {}
            })
            .build(app);
        if let Err(error) = built {
            log::error!("background tray icon could not be shown: {error}");
        }
    }

    fn tray_menu(app: &AppHandle, labels: &TrayLabels) -> tauri::Result<Menu<tauri::Wry>> {
        let open = MenuItem::with_id(app, OPEN_ID, &labels.open, true, None::<&str>)?;
        let quit = MenuItem::with_id(app, QUIT_ID, &labels.quit, true, None::<&str>)?;
        Menu::with_items(app, &[&open, &quit])
    }

    /// Quit as Cmd+Q does: the page flushes first, or the fallback timer quits.
    fn quit(app: &AppHandle) {
        if crate::exit_coordination::on_exit_requested(app, None) {
            app.exit(0);
        }
    }

    /// macOS: clicking the Dock icon with no visible window brings the hidden window back.
    #[cfg(target_os = "macos")]
    pub fn on_reopen(app: &AppHandle, has_visible_windows: bool) {
        if !has_visible_windows && enabled(app) {
            show_main_window(app);
        }
    }

    /// The close button in background mode: hide the main window and answer true;
    /// false when the mode is off, so the page closes and quits as usual.
    pub fn hide_main(app: &AppHandle) -> bool {
        if !enabled(app) {
            return false;
        }
        let Some(window) = app.get_webview_window("main") else {
            return false;
        };
        match window.hide() {
            Ok(()) => true,
            Err(error) => {
                log::warn!("hiding the main window failed; closing instead: {error}");
                false
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub use desktop::on_reopen;
#[cfg(desktop)]
pub use desktop::{after_commit, initialize};

/// The close button asks first: true when background mode hid the main window
/// (desktop), false when the page should close and quit as usual.
#[crate::ipc::contract]
#[tauri::command]
pub fn background_hide_main(app: tauri::AppHandle) -> bool {
    #[cfg(desktop)]
    {
        desktop::hide_main(&app)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        false
    }
}
