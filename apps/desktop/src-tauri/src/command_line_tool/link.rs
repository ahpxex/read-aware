//! `ra` as a symbolic link in a directory terminals look in.
use super::BUNDLED_NAME;
use crate::error::{CommandError, CODE_COMMAND_LINE_TOOL_NAME_TAKEN};
use std::io::{self, ErrorKind};
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

pub(super) struct Link {
    pub at: PathBuf,
    pub to: PathBuf,
}

#[derive(Debug, PartialEq, Eq)]
enum Held {
    Nothing,
    /// The link this app makes.
    Current,
    /// A link to a ReadAware that was moved, removed or is another copy.
    Older,
    /// Someone else's `ra`.
    Foreign,
}

impl Link {
    pub fn directory(&self) -> &Path {
        self.at.parent().unwrap_or(&self.at)
    }

    fn held(&self) -> io::Result<Held> {
        let there = match std::fs::symlink_metadata(&self.at) {
            Ok(there) => there,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Held::Nothing),
            Err(error) => return Err(error),
        };
        if !there.is_symlink() {
            return Ok(Held::Foreign);
        }
        let leads_to = std::fs::read_link(&self.at)?;
        Ok(if leads_to == self.to {
            Held::Current
        } else if leads_to
            .file_name()
            .is_some_and(|name| name == BUNDLED_NAME)
        {
            Held::Older
        } else {
            Held::Foreign
        })
    }

    pub fn is_ours_and_current(&self) -> Result<bool, CommandError> {
        Ok(self.held()? == Held::Current && self.to.is_file())
    }

    pub fn refuse_foreign(&self) -> Result<(), CommandError> {
        if self.held()? == Held::Foreign {
            return Err(CommandError::new(
                CODE_COMMAND_LINE_TOOL_NAME_TAKEN,
                format!("{} belongs to another program", self.at.display()),
            ));
        }
        Ok(())
    }

    /// Makes the link. Unchanged when an administrator was asked for and the
    /// reader declined.
    pub fn install(&self, prompt: &str) -> Result<(), CommandError> {
        self.refuse_foreign()?;
        if self.held()? == Held::Current {
            return Ok(());
        }
        or_as_administrator(self.make(), prompt, || {
            Ok(format!(
                "/bin/mkdir -p {} && /bin/ln -sfn {} {}",
                quoted(self.directory())?,
                quoted(&self.to)?,
                quoted(&self.at)?
            ))
        })
    }

    fn make(&self) -> io::Result<()> {
        std::fs::create_dir_all(self.directory())?;
        // Made aside and moved over: `ra` never leads nowhere in between.
        let aside = self
            .directory()
            .join(format!(".ra-{}", uuid::Uuid::new_v4()));
        symlink(&self.to, &aside)?;
        std::fs::rename(&aside, &self.at).inspect_err(|_| {
            if let Err(error) = std::fs::remove_file(&aside) {
                log::warn!("Leaving {} behind: {error}", aside.display());
            }
        })
    }

    /// Takes the link away if it is ours, a moved app's included.
    pub fn remove(&self, prompt: &str) -> Result<(), CommandError> {
        if !matches!(self.held()?, Held::Current | Held::Older) {
            return Ok(());
        }
        or_as_administrator(std::fs::remove_file(&self.at), prompt, || {
            Ok(format!("/bin/rm -f {}", quoted(&self.at)?))
        })
    }
}

/// Copies a program into place, unless it is there already. It may be running:
/// the new file takes the name, and the old one stays with whoever runs it.
pub(super) fn copy_program(from: &Path, to: &Path) -> Result<(), CommandError> {
    let program = std::fs::read(from)?;
    if std::fs::read(to).is_ok_and(|kept| kept == program) {
        return Ok(());
    }
    let directory = to.parent().unwrap_or(to);
    std::fs::create_dir_all(directory)?;
    let mut aside = tempfile::NamedTempFile::new_in(directory)?;
    io::Write::write_all(&mut aside, &program)?;
    aside
        .as_file()
        .set_permissions(std::fs::Permissions::from_mode(0o755))?;
    aside.persist(to).map_err(|failure| failure.error)?;
    Ok(())
}

pub(super) fn remove_if_present(path: &Path) -> Result<(), CommandError> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// A disk image, or the read-only place macOS runs a freshly downloaded app
/// from: a link there would lead nowhere tomorrow.
#[cfg(target_os = "macos")]
pub(super) fn on_read_only_volume(path: &Path) -> Result<bool, CommandError> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|_| super::invalid_path(path))?;
    let mut volume = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: `path` is a C string and `volume` is written before it is read.
    let volume = unsafe {
        if libc::statfs(path.as_ptr(), volume.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error().into());
        }
        volume.assume_init()
    };
    Ok(volume.f_flags & libc::MNT_RDONLY as u32 != 0)
}

/// Runs `command` as an administrator where `attempt` was not allowed to.
/// Only macOS installs outside the reader's home.
fn or_as_administrator(
    attempt: io::Result<()>,
    prompt: &str,
    command: impl FnOnce() -> Result<String, CommandError>,
) -> Result<(), CommandError> {
    #[cfg(target_os = "macos")]
    if attempt
        .as_ref()
        .is_err_and(|error| error.kind() == ErrorKind::PermissionDenied)
    {
        return as_administrator(&command()?, prompt);
    }
    let _ = (prompt, command);
    Ok(attempt?)
}

#[cfg(target_os = "macos")]
fn as_administrator(command: &str, prompt: &str) -> Result<(), CommandError> {
    const SCRIPT: &str = "on run argv
do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges
end run";
    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", SCRIPT, command, prompt])
        .output()?;
    let said = String::from_utf8_lossy(&output.stderr);
    // userCanceledErr
    if output.status.success() || said.contains("(-128)") {
        return Ok(());
    }
    Err(CommandError::new(
        "settings/unavailable",
        format!("Administrator command failed: {}", said.trim()),
    ))
}

/// A path as one word of a shell command.
fn quoted(path: &Path) -> Result<String, CommandError> {
    let path = path.to_str().ok_or_else(|| super::invalid_path(path))?;
    Ok(format!("'{}'", path.replace('\'', r"'\''")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(root: &Path) -> Link {
        let app = root.join("ReadAware.app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join(BUNDLED_NAME), "ra").unwrap();
        Link {
            at: root.join("bin/ra"),
            to: app.join(BUNDLED_NAME),
        }
    }

    #[test]
    fn installing_makes_the_directory_and_removing_takes_only_the_link() {
        let root = tempfile::tempdir().unwrap();
        let link = place(root.path());
        assert!(!link.is_ours_and_current().unwrap());
        link.install("").unwrap();
        link.install("").unwrap();
        assert!(link.is_ours_and_current().unwrap());
        assert_eq!(std::fs::read_to_string(&link.at).unwrap(), "ra");
        assert_eq!(std::fs::read_dir(link.directory()).unwrap().count(), 1);
        link.remove("").unwrap();
        link.remove("").unwrap();
        assert_eq!(link.held().unwrap(), Held::Nothing);
        assert!(link.to.is_file());
    }

    #[test]
    fn a_link_left_by_a_moved_app_is_replaced_and_can_be_removed() {
        let root = tempfile::tempdir().unwrap();
        let link = place(root.path());
        std::fs::create_dir_all(link.directory()).unwrap();
        let gone = root.path().join("Downloads").join(BUNDLED_NAME);
        symlink(&gone, &link.at).unwrap();
        assert_eq!(link.held().unwrap(), Held::Older);
        link.install("").unwrap();
        assert!(link.is_ours_and_current().unwrap());
        std::fs::remove_file(&link.at).unwrap();
        symlink(&gone, &link.at).unwrap();
        link.remove("").unwrap();
        assert_eq!(link.held().unwrap(), Held::Nothing);
    }

    #[test]
    fn another_programs_ra_is_left_alone() {
        let root = tempfile::tempdir().unwrap();
        let link = place(root.path());
        std::fs::create_dir_all(link.directory()).unwrap();
        for foreign in ["a file", "a link"] {
            if foreign == "a file" {
                std::fs::write(&link.at, "argus").unwrap();
            } else {
                symlink("/usr/bin/true", &link.at).unwrap();
            }
            let error = link.install("").unwrap_err();
            assert_eq!(error.code, CODE_COMMAND_LINE_TOOL_NAME_TAKEN, "{foreign}");
            link.remove("").unwrap();
            assert!(std::fs::symlink_metadata(&link.at).is_ok(), "{foreign}");
            std::fs::remove_file(&link.at).unwrap();
        }
    }

    #[test]
    fn a_copied_program_runs_and_follows_the_app() {
        let root = tempfile::tempdir().unwrap();
        let (from, to) = (root.path().join("mounted"), root.path().join("kept/ra"));
        for says in ["one", "two"] {
            std::fs::write(&from, format!("#!/bin/sh\necho {says}\n")).unwrap();
            copy_program(&from, &to).unwrap();
            let output = std::process::Command::new(&to).output().unwrap();
            assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), says);
        }
        assert_eq!(std::fs::read_dir(to.parent().unwrap()).unwrap().count(), 1);
        remove_if_present(&to).unwrap();
        remove_if_present(&to).unwrap();
    }

    #[test]
    fn a_path_stays_one_word_in_the_administrators_shell() {
        let path = Path::new("/Users/o'neil/My Apps/$(id)/ra");
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", &format!("printf %s {}", quoted(path).unwrap())])
            .output()
            .unwrap();
        assert_eq!(output.stdout, path.to_str().unwrap().as_bytes());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_volume_is_read_only_and_a_temporary_directory_is_not() {
        assert!(on_read_only_volume(Path::new("/usr/bin")).unwrap());
        let root = tempfile::tempdir().unwrap();
        assert!(!on_read_only_volume(root.path()).unwrap());
    }
}
