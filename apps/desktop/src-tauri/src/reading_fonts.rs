//! The faces of the app's own reading fonts, once downloaded: files of this
//! device, served to pages as `rablob://localhost/reading-font/<key>`.
//!
//! The webview could keep them itself, but the only address it can give bytes
//! of its own is a `blob:` one, which lasts as long as WebKit's network
//! process. iOS ends that process while the app is in the background, and every
//! page set after that fell back to the default font. An address the shell
//! answers outlives it.
//!
//! Re-downloadable, so no SQLite, blob store, event, backup or sync; but kept
//! with the library, not in the cache directory the system empties, since a
//! book is read in its font offline too. Keys are hashes of a face's address,
//! never paths.
use crate::error::{CommandError, CODE_FONT_INVALID, CODE_FONT_TOO_LARGE};
use crate::storage::DataDir;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// A face is a slice of a font, some dozens of KB.
const MAX_FACE: usize = 4 * 1024 * 1024;
const WOFF2: &[u8] = b"wOF2";
const EXTENSION: &str = "woff2";
/// Header naming the face a `reading_font_keep` body is the bytes of.
const KEY_HEADER: &str = "x-font-key";

fn is_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn directory(data_dir: &Path) -> PathBuf {
    data_dir.join("reading-fonts")
}

fn face_path(root: &Path, key: &str) -> Option<PathBuf> {
    is_key(key).then(|| root.join(format!("{key}.{EXTENSION}")))
}

fn stored(root: &Path) -> Result<Vec<String>, CommandError> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut keys = Vec::new();
    for entry in entries {
        let name = entry?.file_name();
        let key = name
            .to_str()
            .and_then(|name| name.strip_suffix(".woff2"))
            .filter(|key| is_key(key));
        keys.extend(key.map(str::to_owned));
    }
    keys.sort();
    Ok(keys)
}

fn keep(root: &Path, key: &str, bytes: &[u8]) -> Result<(), CommandError> {
    let path = face_path(root, key)
        .ok_or_else(|| CommandError::new(CODE_FONT_INVALID, "Invalid reading font key"))?;
    if !bytes.starts_with(WOFF2) {
        return Err(CommandError::new(
            CODE_FONT_INVALID,
            "A reading font face must be WOFF2",
        ));
    }
    if bytes.len() > MAX_FACE {
        return Err(CommandError::new(
            CODE_FONT_TOO_LARGE,
            format!(
                "Font face is {} bytes; the limit is {MAX_FACE}",
                bytes.len()
            ),
        ));
    }
    std::fs::create_dir_all(root)?;
    // Whole or not at all: a face cut short would be served as a broken font.
    let mut temporary = tempfile::NamedTempFile::new_in(root)?;
    temporary.write_all(bytes)?;
    temporary
        .persist(path)
        .map_err(|error| CommandError::from(error.error))?;
    Ok(())
}

/// The keys of the faces on this device.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reading_fonts_stored<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<String>, CommandError> {
    crate::storage::blocking("reading_fonts_stored", move || {
        stored(&directory(&app.state::<DataDir>().0))
    })
    .await
}

/// Keep one downloaded face: its bytes are the body, its key a header.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reading_font_keep<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), CommandError> {
    let key = request
        .headers()
        .get(KEY_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| CommandError::new(CODE_FONT_INVALID, "Missing reading font key"))?
        .to_owned();
    let bytes = crate::ipc::body_bytes(&request)
        .map_err(|error| CommandError::new(CODE_FONT_INVALID, error))?;
    crate::storage::blocking("reading_font_keep", move || {
        keep(&directory(&app.state::<DataDir>().0), &key, &bytes)
    })
    .await
}

/// `rablob://localhost/reading-font/<key>`: the face's bytes, or None when it
/// is not on this device.
pub(crate) fn serve<R: tauri::Runtime>(app: &tauri::AppHandle<R>, key: &str) -> Option<Vec<u8>> {
    let path = face_path(&directory(&app.state::<DataDir>().0), key)?;
    match std::fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("reading font face could not be read: {error}");
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_shell::{Shell, CARRIERS};
    use serde_json::json;

    const FACE: &[u8] = b"wOF2 the face";

    #[test]
    fn a_face_kept_is_listed_and_served_on_every_platform() {
        for carrier in CARRIERS {
            let shell = Shell::new();
            let key = "0f".repeat(32);
            let listed = || shell.call("reading_fonts_stored", json!({})).unwrap();
            assert_eq!(listed(), json!([]));
            assert_eq!(shell.get(&format!("reading-font/{key}")).status(), 404);

            shell
                .send(carrier, "reading_font_keep", &[(KEY_HEADER, &key)], FACE)
                .unwrap();
            assert_eq!(listed(), json!([key]), "{carrier:?}");
            let served = shell.get(&format!("reading-font/{key}"));
            assert_eq!(served.status(), 200);
            assert_eq!(served.body(), FACE);
            assert_eq!(served.headers()["content-type"], "font/woff2");
            // A book's page is another origin than the shell's scheme.
            assert_eq!(served.headers()["access-control-allow-origin"], "*");
        }
    }

    #[test]
    fn only_faces_are_kept_and_only_by_a_hash() {
        let shell = Shell::new();
        let key = "a".repeat(64);
        let refused = |headers: &[(&str, &str)], bytes: &[u8]| {
            shell
                .send(CARRIERS[0], "reading_font_keep", headers, bytes)
                .unwrap_err()
                .code
        };
        assert_eq!(refused(&[], FACE), CODE_FONT_INVALID);
        for bad in ["", "../outside", &"A".repeat(64), &"a".repeat(63)] {
            assert_eq!(refused(&[(KEY_HEADER, bad)], FACE), CODE_FONT_INVALID);
            assert_eq!(shell.get(&format!("reading-font/{bad}")).status(), 404);
        }
        assert_eq!(refused(&[(KEY_HEADER, &key)], b"<html>"), CODE_FONT_INVALID);
        let huge = [FACE, &vec![0; MAX_FACE]].concat();
        assert_eq!(refused(&[(KEY_HEADER, &key)], &huge), CODE_FONT_TOO_LARGE);
        assert_eq!(
            shell.call("reading_fonts_stored", json!({})).unwrap(),
            json!([])
        );
    }

    #[test]
    fn what_is_not_a_face_in_the_directory_is_not_listed() {
        let root = tempfile::tempdir().unwrap();
        keep(root.path(), &"b".repeat(64), FACE).unwrap();
        std::fs::write(root.path().join(".tmpAbc"), b"cut short").unwrap();
        std::fs::write(root.path().join("notes.woff2"), FACE).unwrap();
        assert_eq!(stored(root.path()).unwrap(), ["b".repeat(64)]);
    }
}
