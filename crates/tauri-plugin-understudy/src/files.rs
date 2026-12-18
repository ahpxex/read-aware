//! The session file holds a bearer token, so it is written for the owner only
//! and without following links someone else may have planted.

use std::path::Path;

/// Writes `contents` to `path` atomically, readable by the owner only. The
/// staging file gets an unpredictable name and must not exist yet, so a link
/// planted beside the target is never followed; the final rename replaces a
/// link at `path` itself rather than writing through it.
pub(crate) fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let staging = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&staging)?;
    let written = file
        .write_all(contents)
        .and_then(|()| file.sync_all())
        .and_then(|()| {
            drop(file);
            std::fs::rename(&staging, path)
        });
    if written.is_err() {
        // Best effort: the staging file is ours and useless once the write failed.
        let _ = std::fs::remove_file(&staging);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::write_private;

    fn scratch() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("understudy-test-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn private_files_replace_atomically() {
        let dir = scratch();
        let path = dir.join("nested").join("session.json");
        write_private(&path, b"one").unwrap();
        write_private(&path, b"two").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn private_files_replace_a_planted_link_instead_of_following_it() {
        let dir = scratch();
        std::fs::create_dir_all(&dir).unwrap();
        let victim = dir.join("victim");
        std::fs::write(&victim, b"keep").unwrap();
        let path = dir.join("session.json");
        std::os::unix::fs::symlink(&victim, &path).unwrap();
        write_private(&path, b"session").unwrap();
        assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
        assert!(!std::fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read(&path).unwrap(), b"session");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
