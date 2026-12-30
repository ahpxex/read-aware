//! The `ra` command, installed from Settings. The binary ships inside the app
//! (apps/desktop/scripts/build-desktop.ts) and is only made findable here, so
//! an app update brings its own `ra` along:
//!
//! - macOS: `/usr/local/bin/ra`, which every terminal looks in, links into the
//!   bundle. The system asks for an administrator where that directory is not
//!   the reader's to write.
//! - Linux: `~/.local/bin/ra` links to the packaged binary. An AppImage is
//!   mounted only while it runs, so there the link leads to a copy in the data
//!   directory, which each launch brings up to date.
//! - Windows: the folder that holds nothing but `ra.exe` joins the user's PATH.
//!
//! A command of that name that is not ours is never touched.
#[cfg(all(unix, desktop))]
mod link;
#[cfg(any(target_os = "windows", test))]
mod search_path;
#[cfg(target_os = "windows")]
mod user_path;

use crate::error::CommandError;
use schemars::JsonSchema;
use serde::Serialize;

/// Our binary's name in the bundle. In a `.deb` or `.rpm` it lands in
/// `/usr/bin`, where `ra` belongs to another package (argus-client).
#[cfg(all(unix, desktop))]
const BUNDLED_NAME: &str = "readaware-cli";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CommandLineToolState {
    /// This build carries no `ra` (a phone, a development build).
    Unavailable,
    Absent,
    Installed,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommandLineToolStatus {
    state: CommandLineToolState,
    /// The directory `ra` is in once installed.
    directory: Option<String>,
    /// Whether a terminal looks there.
    on_path: bool,
}

impl CommandLineToolStatus {
    fn unavailable() -> Self {
        Self {
            state: CommandLineToolState::Unavailable,
            directory: None,
            on_path: false,
        }
    }
}

#[cfg(desktop)]
fn invalid_path(path: &std::path::Path) -> CommandError {
    CommandError::new(
        "settings/unavailable",
        format!("Path is not Unicode: {}", path.display()),
    )
}

#[cfg(all(unix, desktop))]
mod native {
    use super::*;
    use link::Link;
    use std::path::{Path, PathBuf};
    use tauri::Manager;

    struct Tool {
        /// The binary in the bundle.
        shipped: PathBuf,
        /// `ra`, leading to `shipped` or to the copy kept for it.
        link: Link,
    }

    impl Tool {
        fn copied(&self) -> bool {
            self.link.to != self.shipped
        }
    }

    fn find(app: &tauri::AppHandle) -> Result<Option<Tool>, CommandError> {
        let executable = std::env::current_exe()?;
        let beside = |name: &str| executable.with_file_name(name);
        let isolated = crate::stand_ins::isolated(app);
        let mut shipped = beside(BUNDLED_NAME);
        // The tests' app is not a bundle: its `ra` is as cargo built it.
        if isolated && !shipped.is_file() {
            shipped = beside("ra");
        }
        if !shipped.is_file() {
            return Ok(None);
        }
        let home = app
            .path()
            .home_dir()
            .map_err(crate::tauri_error::tauri_error)?;
        let directory = if cfg!(target_os = "macos") {
            let shared = Path::new("/usr/local/bin");
            // An isolated instance keeps to its own home.
            if isolated {
                home.join(shared.strip_prefix("/").unwrap_or(shared))
            } else {
                shared.to_path_buf()
            }
        } else {
            home.join(".local/bin")
        };
        let to = match kept_copy(app)? {
            Some(copy) => copy,
            None => shipped.clone(),
        };
        Ok(Some(Tool {
            shipped,
            link: Link {
                at: directory.join("ra"),
                to,
            },
        }))
    }

    /// Where an AppImage's binary is kept; None for an app that stays in place.
    fn kept_copy(app: &tauri::AppHandle) -> Result<Option<PathBuf>, CommandError> {
        #[cfg(target_os = "linux")]
        if app.env().appimage.is_some() {
            let data = app
                .path()
                .app_data_dir()
                .map_err(crate::tauri_error::tauri_error)?;
            return Ok(Some(data.join("command-line-tool").join(BUNDLED_NAME)));
        }
        let _ = app;
        Ok(None)
    }

    fn describe(tool: &Tool) -> Result<CommandLineToolStatus, CommandError> {
        let directory = tool.link.directory();
        let installed = tool.link.is_ours_and_current()?;
        // Every login shell on macOS starts from /etc/paths, which the app,
        // launched by the Dock, does not get to see.
        let on_path = cfg!(target_os = "macos")
            || std::env::var_os("PATH")
                .is_some_and(|path| std::env::split_paths(&path).any(|entry| entry == directory));
        Ok(CommandLineToolStatus {
            state: if installed {
                CommandLineToolState::Installed
            } else {
                CommandLineToolState::Absent
            },
            directory: Some(
                directory
                    .to_str()
                    .ok_or_else(|| invalid_path(directory))?
                    .to_owned(),
            ),
            on_path,
        })
    }

    pub(super) fn status(app: &tauri::AppHandle) -> Result<CommandLineToolStatus, CommandError> {
        match find(app)? {
            Some(tool) => describe(&tool),
            None => Ok(CommandLineToolStatus::unavailable()),
        }
    }

    pub(super) fn install(
        app: &tauri::AppHandle,
        prompt: &str,
    ) -> Result<CommandLineToolStatus, CommandError> {
        let Some(tool) = find(app)? else {
            return Ok(CommandLineToolStatus::unavailable());
        };
        #[cfg(target_os = "macos")]
        if link::on_read_only_volume(&tool.shipped)? {
            return Err(CommandError::new(
                crate::error::CODE_COMMAND_LINE_TOOL_APP_NOT_IN_PLACE,
                "The app runs from a disk image or a translocated copy",
            ));
        }
        tool.link.refuse_foreign()?;
        if tool.copied() {
            link::copy_program(&tool.shipped, &tool.link.to)?;
        }
        tool.link.install(prompt)?;
        describe(&tool)
    }

    pub(super) fn remove(
        app: &tauri::AppHandle,
        prompt: &str,
    ) -> Result<CommandLineToolStatus, CommandError> {
        let Some(tool) = find(app)? else {
            return Ok(CommandLineToolStatus::unavailable());
        };
        tool.link.remove(prompt)?;
        if tool.copied() {
            link::remove_if_present(&tool.link.to)?;
        }
        describe(&tool)
    }

    /// An AppImage updated since its `ra` was copied out brings it along.
    pub(super) fn refresh(app: &tauri::AppHandle) -> Result<(), CommandError> {
        if let Some(tool) = find(app)? {
            if tool.copied() && tool.link.to.is_file() {
                link::copy_program(&tool.shipped, &tool.link.to)?;
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod native {
    use super::*;
    use std::path::PathBuf;
    use user_path::UserPath;

    /// The folder in the installation that holds `ra.exe` and nothing else.
    fn shipped_directory() -> Result<PathBuf, CommandError> {
        Ok(std::env::current_exe()?.with_file_name("cli"))
    }

    fn find(app: &tauri::AppHandle) -> Result<Option<(PathBuf, UserPath)>, CommandError> {
        let isolated = crate::stand_ins::isolated(app);
        let mut directory = shipped_directory()?;
        if isolated && !directory.join("ra.exe").is_file() {
            // The tests' app is not installed: its `ra` is as cargo built it.
            directory.pop();
        }
        if !directory.join("ra.exe").is_file() {
            return Ok(None);
        }
        let path = if isolated {
            UserPath::isolated(&app.config().identifier)
        } else {
            UserPath::of_the_user()
        };
        Ok(Some((directory, path)))
    }

    fn describe(
        directory: &std::path::Path,
        path: &UserPath,
    ) -> Result<CommandLineToolStatus, CommandError> {
        let directory = directory.to_str().ok_or_else(|| invalid_path(directory))?;
        Ok(CommandLineToolStatus {
            state: if path.lists(directory)? {
                CommandLineToolState::Installed
            } else {
                CommandLineToolState::Absent
            },
            directory: Some(directory.to_owned()),
            on_path: true,
        })
    }

    pub(super) fn status(app: &tauri::AppHandle) -> Result<CommandLineToolStatus, CommandError> {
        match find(app)? {
            Some((directory, path)) => describe(&directory, &path),
            None => Ok(CommandLineToolStatus::unavailable()),
        }
    }

    pub(super) fn install(
        app: &tauri::AppHandle,
        _prompt: &str,
    ) -> Result<CommandLineToolStatus, CommandError> {
        change(app, UserPath::add)
    }

    pub(super) fn remove(
        app: &tauri::AppHandle,
        _prompt: &str,
    ) -> Result<CommandLineToolStatus, CommandError> {
        change(app, UserPath::remove)
    }

    fn change(
        app: &tauri::AppHandle,
        with: fn(&UserPath, &str) -> Result<(), CommandError>,
    ) -> Result<CommandLineToolStatus, CommandError> {
        let Some((directory, path)) = find(app)? else {
            return Ok(CommandLineToolStatus::unavailable());
        };
        let name = directory.to_str().ok_or_else(|| invalid_path(&directory))?;
        with(&path, name)?;
        describe(&directory, &path)
    }

    /// The installed `ra.exe` is the one on PATH; the installer replaced it.
    pub(super) fn refresh(_app: &tauri::AppHandle) -> Result<(), CommandError> {
        Ok(())
    }

    pub(super) fn leave_path() -> Result<(), CommandError> {
        let directory = shipped_directory()?;
        let name = directory.to_str().ok_or_else(|| invalid_path(&directory))?;
        UserPath::of_the_user().remove(name)
    }
}

/// The argument the Windows uninstaller runs the app with (file-associations.nsh),
/// so that no entry of a removed app stays on the PATH.
#[cfg(target_os = "windows")]
const LEAVE_PATH_ARGUMENT: &str = "--remove-command-line-tool";

/// Runs the uninstaller's request, if this launch is one: its exit code.
#[cfg(target_os = "windows")]
pub fn uninstaller_request() -> Option<i32> {
    let mut arguments = std::env::args_os().skip(1);
    if arguments.next()? != LEAVE_PATH_ARGUMENT || arguments.next().is_some() {
        return None;
    }
    // No log file is open this early; the exit code tells the uninstaller.
    Some(native::leave_path().is_err().into())
}

/// Brings a copied `ra` up to this version, away from the launch.
#[cfg(desktop)]
pub(crate) fn refresh_in_background(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = native::refresh(&app) {
            log::warn!("Updating the installed command-line tool failed: {error}");
        }
    });
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn command_line_tool_status(
    app: tauri::AppHandle,
) -> Result<CommandLineToolStatus, CommandError> {
    #[cfg(desktop)]
    return crate::storage::blocking("command_line_tool_status", move || native::status(&app))
        .await;
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(CommandLineToolStatus::unavailable())
    }
}

/// `prompt` is what macOS says when it asks for an administrator. Declining
/// that is an answer, not a failure: the status comes back unchanged.
#[crate::ipc::contract]
#[tauri::command]
pub async fn command_line_tool_install(
    app: tauri::AppHandle,
    prompt: String,
) -> Result<CommandLineToolStatus, CommandError> {
    #[cfg(desktop)]
    return crate::storage::blocking("command_line_tool_install", move || {
        native::install(&app, &prompt)
    })
    .await;
    #[cfg(not(desktop))]
    {
        let _ = (app, prompt);
        Ok(CommandLineToolStatus::unavailable())
    }
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn command_line_tool_remove(
    app: tauri::AppHandle,
    prompt: String,
) -> Result<CommandLineToolStatus, CommandError> {
    #[cfg(desktop)]
    return crate::storage::blocking("command_line_tool_remove", move || {
        native::remove(&app, &prompt)
    })
    .await;
    #[cfg(not(desktop))]
    {
        let _ = (app, prompt);
        Ok(CommandLineToolStatus::unavailable())
    }
}
