//! Resolve user-picked path strings for commands that read picked files
//! (books, plugin resources, plugin archives).
//!
//! Desktop dialogs hand over plain filesystem paths. Android's document
//! picker hands over `content://` URIs — openable through the fs plugin's
//! resolver, but invisible to `std::fs`. Commands that need a real path (the
//! metadata extractors, the blob copy) call [`materialize`]: plain paths and
//! `file://` URLs pass through untouched; URI-backed picks are drained into a
//! temp file in the app's private cache that lives exactly as long as the
//! returned guard.

use crate::tauri_error::tauri_error;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

use crate::error::CommandError;

#[cfg(test)]
mod tests;

pub(crate) struct MaterializedPath {
    pub path: PathBuf,
    /// Deletes the staged copy on drop; `None` for pass-through paths.
    _staged: Option<tempfile::NamedTempFile>,
}

pub(crate) fn materialize<R: tauri::Runtime>(
    app: &AppHandle<R>,
    raw: &str,
) -> Result<MaterializedPath, CommandError> {
    let parsed = raw
        .parse::<FilePath>()
        .map_err(|error| CommandError::internal(format!("Invalid file path: {error}")))?;
    let url = match parsed {
        FilePath::Path(path) => {
            return Ok(MaterializedPath {
                path,
                _staged: None,
            })
        }
        FilePath::Url(url) => url,
    };
    if url.scheme() == "file" {
        if let Ok(path) = url.to_file_path() {
            return Ok(MaterializedPath {
                path,
                _staged: None,
            });
        }
    }

    let mut options = OpenOptions::new();
    options.read(true);
    let source = app
        .fs()
        .open(FilePath::Url(url), options)
        .map_err(|error| CommandError::context("Failed to open the selected file", error))?;
    materialize_reader(app, source)
}

/// The `name` subdirectory of the app's private cache; callers create it.
///
/// Native scratch files belong here, never in `std::env::temp_dir()` or the
/// `tempfile` defaults that read it: before Android 13 the default is
/// `/data/local/tmp`, which ordinary apps cannot write, so every such file
/// fails with "Permission denied" (HarmonyOS 4 reports Android 12).
pub(crate) fn private_cache_dir<R: tauri::Runtime>(
    app: &AppHandle<R>,
    name: &str,
) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|error| {
            CommandError::context("Failed to locate the app cache", tauri_error(error))
        })?
        .join(name))
}

pub(crate) fn materialize_reader<R: tauri::Runtime>(
    app: &AppHandle<R>,
    source: impl Read,
) -> Result<MaterializedPath, CommandError> {
    stage_reader(source, &private_cache_dir(app, "book-imports")?)
}

fn stage_reader(mut source: impl Read, cache_dir: &Path) -> Result<MaterializedPath, CommandError> {
    std::fs::create_dir_all(cache_dir)
        .map_err(|error| CommandError::context("Failed to create the import cache", error))?;
    let mut staged = tempfile::NamedTempFile::new_in(cache_dir)
        .map_err(|error| CommandError::context("Failed to create an import staging file", error))?;
    std::io::copy(&mut source, staged.as_file_mut())
        .map_err(|error| CommandError::context("Failed to stage the selected file", error))?;
    Ok(MaterializedPath {
        path: staged.path().to_path_buf(),
        _staged: Some(staged),
    })
}
