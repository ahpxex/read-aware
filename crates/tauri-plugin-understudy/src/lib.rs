//! # Understudy
//!
//! A Tauri plugin that lets code drive a running app: an authenticated
//! loopback HTTP endpoint that evaluates scripts in a webview, captures it and
//! controls its window. The `understudy` package (TypeScript) builds locators,
//! assertions, isolated launches and a CLI on top of it; see its README for the
//! whole framework.
//!
//! The plugin executes arbitrary scripts on request, so it compiles in debug
//! builds only; an app adds it behind a cargo feature of its own.
//!
//! ```ignore
//! // Before the builder: refuse unsafe isolated launches.
//! tauri_plugin_understudy::validate(context.config(), Some("com.example.app.e2e"))?;
//! let builder = builder.plugin(tauri_plugin_understudy::Builder::new().build());
//! // Once the main window exists:
//! tauri_plugin_understudy::present(&window)?;
//! ```
//!
//! Every launch publishes a session file (port and bearer token) once the main
//! page has loaded. A runner may also start an **isolated instance**: it sets
//! `UNDERSTUDY_ROOT` and points `HOME` (with `CFFIXED_USER_HOME` on macOS and
//! the `XDG_*` directories on Linux) inside it, so the app's data, cache, log
//! and webview storage all belong to that throwaway profile. Such an instance
//! never activates and shows its window behind other windows; its page still
//! reports focus (`document.hasFocus()`), as the user's window would. The app should
//! also skip anything keyed by identity rather than profile, such as a
//! single-instance lock, and saved window placement; [`isolated`] tells it.

#[cfg(not(debug_assertions))]
compile_error!("Understudy executes arbitrary scripts and is limited to debug builds");

mod eval;
mod files;
mod launch;
#[cfg(target_os = "macos")]
mod macos;
mod server;

use std::sync::Arc;

use tauri::plugin::TauriPlugin;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::WebviewWindow;
use tauri::{AppHandle, Manager, RunEvent, Runtime};

pub use launch::{isolated, isolation_root, validate};

/// Records shadow roots, closed ones included, so locators can search inside
/// them. The name of the registry is shared with the page runtime.
const SHADOW_ROOTS_SCRIPT: &str = include_str!("shadow-roots.js");
/// Makes an isolated instance's page report focus, which the instance never
/// takes from the system.
const FOCUS_EMULATION_SCRIPT: &str = include_str!("focus-emulation.js");
/// The session file in the app's cache directory when the launch names none.
const DEFAULT_SESSION_FILE: &str = "understudy-session.json";

type QuitHook<R> = Arc<dyn Fn(&AppHandle<R>) + Send + Sync>;

/// Configures the plugin.
pub struct Builder<R: Runtime> {
    main_window: String,
    on_quit: QuitHook<R>,
}

impl<R: Runtime> Default for Builder<R> {
    fn default() -> Self {
        Self::new()
    }
}

impl<R: Runtime> Builder<R> {
    pub fn new() -> Self {
        Self {
            main_window: "main".into(),
            on_quit: Arc::new(|app: &AppHandle<R>| app.exit(0)),
        }
    }

    /// The window whose page load publishes the session and that requests
    /// address by default; `main` unless set.
    pub fn main_window(mut self, label: impl Into<String>) -> Self {
        self.main_window = label.into();
        self
    }

    /// How a client's quit request ends the app; `app.exit(0)` unless set.
    /// Apps that confirm or flush state before exiting run that path here, so
    /// a test ends the app as a user would.
    pub fn on_quit(mut self, quit: impl Fn(&AppHandle<R>) + Send + Sync + 'static) -> Self {
        self.on_quit = Arc::new(quit);
        self
    }

    pub fn build(self) -> TauriPlugin<R> {
        let Builder {
            main_window,
            on_quit,
        } = self;
        let page_window = main_window.clone();
        let mut init_script = SHADOW_ROOTS_SCRIPT.to_owned();
        if isolated() {
            init_script.push_str(FOCUS_EMULATION_SCRIPT);
        }
        tauri::plugin::Builder::new("understudy")
            .js_init_script(init_script)
            .setup(move |app, _api| {
                launch::check_resolved_paths(app)?;
                // No Dock icon or menu bar for a test instance.
                #[cfg(target_os = "macos")]
                if isolated() {
                    app.set_activation_policy(tauri::ActivationPolicy::Accessory)?;
                }
                let session_file = match launch::session_file() {
                    Some(path) => path.to_owned(),
                    None => app.path().app_cache_dir()?.join(DEFAULT_SESSION_FILE),
                };
                let session = server::start(
                    app.clone(),
                    server::Options {
                        file: session_file,
                        main_window,
                        on_quit,
                    },
                )?;
                app.manage(session);
                Ok(())
            })
            // Published once the main page has loaded: before that, the
            // webview queues evaluations without ever answering them.
            .on_page_load(move |webview, payload| {
                if webview.label() != page_window
                    || payload.event() != tauri::webview::PageLoadEvent::Finished
                {
                    return;
                }
                if let Some(session) = webview.try_state::<server::Session>() {
                    if let Err(error) = session.publish() {
                        log::error!("understudy: could not publish the session: {error}");
                    }
                }
            })
            .on_event(|app, event| {
                if let RunEvent::Exit = event {
                    if let Some(session) = app.try_state::<server::Session>() {
                        session.unpublish();
                    }
                }
            })
            .build()
    }
}

/// Prepares a window once it exists. Its webview keeps rendering at full rate
/// behind other windows (macOS). An isolated instance also shows the window at
/// the requested viewport behind other windows without activating the app;
/// build that window unfocused (`focused(false)`) and hidden. Desktop only: a
/// mobile app's one window fills the device's screen.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn present<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    macos::keep_rendering_in_background(window);
    if !isolated() {
        return Ok(());
    }
    if let Some((width, height)) = launch::viewport() {
        window.set_size(tauri::LogicalSize::new(width, height))?;
    }
    #[cfg(target_os = "macos")]
    {
        macos::show_behind_other_windows(window)
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.show()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_shadow_root_registry_matches_the_page_runtime() {
        // packages/understudy/src/page/globals.ts reads the same property.
        assert!(super::SHADOW_ROOTS_SCRIPT.contains("\"__understudyShadowRoots\""));
    }
}
