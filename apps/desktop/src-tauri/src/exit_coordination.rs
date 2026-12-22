//! Coordinated app quit. A system-initiated exit (Cmd+Q, last window) is deferred once so the
//! webview can flush reading traces, plugin writes and queued KV; the webview confirms through
//! `app_exit_confirm`, and a fallback timer exits regardless so a stalled webview cannot pin the process.
use crate::error::CommandError;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct ExitCoordination {
    requested: AtomicBool,
    confirmed: AtomicBool,
}

pub const FALLBACK: Duration = Duration::from_secs(10);

/// Returns whether the exit may proceed now. `code` is `Some` only for programmatic `app.exit`,
/// which is how the confirmed (or timed-out) coordination re-enters this hook.
pub fn on_exit_requested<R: tauri::Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    let Some(state) = app.try_state::<ExitCoordination>() else {
        return true;
    };
    if code.is_some() || state.confirmed.load(Ordering::SeqCst) {
        return true;
    }
    if state.requested.swap(true, Ordering::SeqCst) {
        return false;
    }
    if app.get_webview_window("main").is_none() {
        state.confirmed.store(true, Ordering::SeqCst);
        return true;
    }
    if let Err(error) = app.emit("app-exit-requested", ()) {
        log::warn!("could not ask the webview to prepare for exit: {error}");
        state.confirmed.store(true, Ordering::SeqCst);
        return true;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FALLBACK);
        if let Some(state) = handle.try_state::<ExitCoordination>() {
            if !state.confirmed.swap(true, Ordering::SeqCst) {
                log::warn!(
                    "exit coordination timed out; exiting without the webview's confirmation"
                );
                handle.exit(0);
            }
        }
    });
    false
}

#[crate::ipc::contract]
#[tauri::command]
pub fn app_exit_confirm<R: tauri::Runtime>(app: AppHandle<R>) -> Result<(), CommandError> {
    let state = app.state::<ExitCoordination>();
    if !state.requested.load(Ordering::SeqCst) {
        return Err(CommandError::new(
            "ui/invalid-target",
            "No exit is being coordinated",
        ));
    }
    if !state.confirmed.swap(true, Ordering::SeqCst) {
        app.exit(0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_shell::Shell;

    #[test]
    fn a_quit_waits_for_the_page_once_and_only_when_there_is_one() {
        let shell = Shell::new();
        let app = shell.app();
        // The page answers a quit that is under way, never starts one.
        assert_eq!(
            shell.refused("app_exit_confirm", serde_json::json!({})),
            "ui/invalid-target"
        );
        assert!(on_exit_requested(app, Some(0)), "the app's own exit");
        let (sender, asked) = std::sync::mpsc::channel();
        tauri::Listener::listen(app, "app-exit-requested", move |_| {
            let _ = sender.send(());
        });
        assert!(!on_exit_requested(app, None));
        assert!(!on_exit_requested(app, None), "asked again while waiting");
        assert_eq!(asked.try_iter().count(), 1);
        app.state::<ExitCoordination>()
            .confirmed
            .store(true, Ordering::SeqCst);
        assert!(on_exit_requested(app, None));

        let app = tauri::test::mock_app();
        app.manage(ExitCoordination::default());
        assert!(on_exit_requested(app.handle(), None), "no page to wait for");
    }

    #[test]
    fn coordination_flags_are_single_shot() {
        let state = ExitCoordination::default();
        assert!(!state.requested.swap(true, Ordering::SeqCst));
        assert!(state.requested.swap(true, Ordering::SeqCst));
        assert!(!state.confirmed.swap(true, Ordering::SeqCst));
        assert!(state.confirmed.load(Ordering::SeqCst));
    }
}
