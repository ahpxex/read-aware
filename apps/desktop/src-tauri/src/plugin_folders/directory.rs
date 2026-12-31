//! A folder that is a directory of this device: on the desktop, and on iOS
//! once its bookmark is resolved. Held as a `cap_std` directory, so nothing in
//! it, a link included, leads out of it.
use super::{changed, folder_path, unavailable, FolderFiles};
use crate::error::CommandError;
use crate::resources::directories::{self, Entry};
use cap_std::fs::{Dir, OpenOptions};
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::path::Path;

pub(super) struct Directory {
    dir: Dir,
    #[cfg(target_os = "ios")]
    path: std::path::PathBuf,
}

impl Directory {
    pub(super) fn open(path: &Path) -> Result<Self, CommandError> {
        match Dir::open_ambient_dir(path, cap_std::ambient_authority()) {
            Ok(dir) => Ok(Self {
                dir,
                #[cfg(target_os = "ios")]
                path: path.to_owned(),
            }),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                Err(unavailable(format!(
                    "Folder {} is not there: {error}",
                    path.display()
                )))
            }
            Err(error) => Err(CommandError::context(
                &format!("Failed to open folder {}", path.display()),
                error,
            )),
        }
    }

    /// iCloud Drive leaves `.Book.md.icloud` in place of a file it has not
    /// brought to this device. The file exists: taking it for absent would
    /// write a second one over it.
    fn kept_in_icloud(&self, relative: &str) -> bool {
        let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
        let placeholder = directories::child_path(parent, &format!(".{name}.icloud"));
        cfg!(any(target_os = "macos", target_os = "ios"))
            && self.dir.symlink_metadata(placeholder).is_ok()
    }

    #[cfg(target_os = "ios")]
    fn fetch(&self, relative: &str) -> Result<File, CommandError> {
        if super::ios::fetch(&self.path.join(relative))? {
            directories::file(&self.dir, relative)
        } else {
            Err(unavailable(format!("{relative} is still in iCloud")))
        }
    }
    #[cfg(not(target_os = "ios"))]
    fn fetch(&self, relative: &str) -> Result<File, CommandError> {
        Err(unavailable(format!("{relative} is still in iCloud")))
    }

    /// The directory a file goes in, made if need be, and the file's own name.
    fn place<'a>(&self, relative: &'a str) -> Result<(Dir, &'a str), CommandError> {
        let Some((parent, name)) = relative.rsplit_once('/') else {
            return Ok((self.dir.try_clone()?, relative));
        };
        self.dir.create_dir_all(parent)?;
        Ok((self.dir.open_dir(parent)?, name))
    }
}

/// Moves a finished file to a name nothing has. A hard link is refused where
/// something is; a file system without them only lets us look first.
fn settle(folder: &Dir, from: &Dir, staged: &str, name: &str) -> std::io::Result<()> {
    match from.hard_link(staged, folder, name) {
        Ok(()) => from.remove_file(staged),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Err(error),
        Err(_) => match folder.symlink_metadata(name) {
            Ok(_) => Err(ErrorKind::AlreadyExists.into()),
            Err(error) if error.kind() == ErrorKind::NotFound => from.rename(staged, folder, name),
            Err(error) => Err(error),
        },
    }
}

fn taken(relative: &str) -> impl Fn(std::io::Error) -> CommandError + '_ {
    move |error| match error.kind() {
        ErrorKind::AlreadyExists => changed(relative),
        _ => error.into(),
    }
}

impl FolderFiles for Directory {
    fn entries(&self, relative: &str) -> Result<(Vec<Entry>, usize), CommandError> {
        directories::entries(&self.dir, relative, &|name| {
            folder_path(name, false).is_ok()
        })
    }

    fn open(&self, relative: &str) -> Result<Option<File>, CommandError> {
        match self.dir.symlink_metadata(relative) {
            Ok(_) => directories::file(&self.dir, relative).map(Some),
            // A folder on the way that is a file leaves nothing there either.
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                if self.kept_in_icloud(relative) {
                    self.fetch(relative).map(Some)
                } else {
                    Ok(None)
                }
            }
            Err(error) => Err(error.into()),
        }
    }

    fn write(
        &self,
        relative: &str,
        source: &mut dyn Read,
        replaces: bool,
    ) -> Result<(), CommandError> {
        let (folder, name) = self.place(relative)?;
        // Beside the file, so that taking its place is one step: a program
        // watching the folder never sees half a file.
        let staged = format!(".readaware-{}.tmp", uuid::Uuid::new_v4());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = folder.open_with(&staged, &options)?.into_std();
        let written = (|| {
            std::io::copy(source, &mut file)?;
            file.flush()?;
            file.sync_all()?;
            drop(file);
            if replaces {
                let found = folder.symlink_metadata(name)?;
                if !found.is_file() {
                    return Err(super::invalid("A link is never replaced by a file"));
                }
                folder.set_permissions(&staged, found.permissions())?;
                folder.rename(&staged, &folder, name)?;
                Ok(())
            } else {
                settle(&folder, &folder, &staged, name).map_err(taken(relative))
            }
        })();
        if written.is_err() {
            if let Err(error) = folder.remove_file(&staged) {
                if error.kind() != ErrorKind::NotFound {
                    log::warn!("an unfinished file stayed in a plugin's folder: {error}");
                }
            }
        }
        written
    }

    fn remove(&self, relative: &str) -> Result<(), CommandError> {
        Ok(self.dir.remove_file(relative)?)
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), CommandError> {
        let (folder, name) = self.place(to)?;
        settle(&folder, &self.dir, from, name).map_err(taken(to))
    }
}
