//! Resumable downloads of chunked sync blobs.
//!
//! The sync engine downloads a large blob (a book file) as sealed parts and
//! opens each one before it hands the plaintext over. This module lands those
//! verified parts in a staging file on disk as they arrive, so a book never
//! has to fit in memory, and records after every part how far the file got.
//! A download that fails part-way (network, a phone sent to the background, a
//! killed process) resumes at the first part it does not have. Only a commit
//! moves the file into the blob store and registers it, through the same
//! registry path as every other local write. While the relay was being read, the
//! reader may have chosen another file or removed the book, and the relay's copy
//! may have been deleted: a commit asks again whether the bytes are missing, and
//! compares what it had heard of the relay before the first request
//! ([`BlobDownloadBasis`]).
//!
//! Layout under `<data_dir>/blob-downloads/`, per blob key:
//!   `<file name>.part`  the plaintext of the sealed parts so far
//!   `<file name>.json`  `{partCount, version?, partsDone, byteLen}`, written
//!                       after the part's bytes are flushed
//! `version` is the relay's name for the version of the blob the parts came
//! from (core `BLOB_UPLOAD_HEADER`): parts of two versions with the same part
//! count open fine side by side, so a download only resumes the version it
//! started. Absent for a relay that does not name versions.
//! Bytes past `byteLen` are an unsealed tail (a part interrupted mid-transfer)
//! and are cut off when the download is opened again. The staging directory is
//! device-local scratch: neither the library database nor a backup knows it.
use super::*;
use crate::error::CommandError;
use rusqlite::OptionalExtension;
use schemars::JsonSchema;
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::time::{Duration, SystemTime};

const DOWNLOADS_DIR: &str = "blob-downloads";
/// A staged download nobody resumed for this long is dropped at startup.
pub const STALE_BLOB_DOWNLOAD_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Progress {
    part_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    parts_done: u32,
    byte_len: u64,
}

/// Where a download starts: `next_part` parts are already on disk, and
/// `token` names this session — a later open of the same key supersedes it.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlobDownloadStart {
    pub token: String,
    pub next_part: u32,
}

/// Which relay copies this device had heard of when it asked for a blob: the
/// account its bookkeeping was about, and how far the relay's deletion feed was
/// read (specs/sync/device-blobs.qnt).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlobDownloadBasis {
    account: Option<String>,
    deletions: Option<String>,
}

pub fn blob_download_basis_inner(conn: &Connection) -> Result<BlobDownloadBasis, CommandError> {
    let account = conn
        .query_row(
            "SELECT bookkeeping_account_id FROM sync_profile WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    Ok(BlobDownloadBasis {
        account,
        deletions: sync_cursor_get_inner(conn, BLOB_DELETIONS_FEED)?
            .and_then(|cursor| cursor.remote_cursor),
    })
}

/// Whether the reader's copy of `key` is still to be filled in. A caller finds
/// the file missing and then asks for it, and by the time the bytes are here
/// the reader may have chosen another file, which nothing downloaded may
/// replace, or removed the book, whose file would stay on disk and on the relay
/// with nobody left to delete it. A blob removed and since named again (a font
/// another device imported) is fetched on purpose.
fn still_missing(conn: &Connection, data_dir: &Path, key: &str) -> Result<bool, CommandError> {
    if get_blob_record_inner(conn, data_dir, key)?.is_some() {
        return Ok(false);
    }
    let removed = conn
        .query_row(
            "SELECT deleted_at IS NOT NULL FROM blob_objects WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(false);
    Ok(!removed || blob_reclaim::blob_key_referenced(conn, key)?)
}

/// The open download sessions, one per blob key. A second open of a key
/// (another caller fetching the same book) takes the staging file over, and
/// the first session's calls fail instead of interleaving bytes into it.
#[derive(Default)]
pub struct BlobDownloads(Mutex<HashMap<String, String>>);

fn staging_paths(data_dir: &Path, key: &str) -> (PathBuf, PathBuf) {
    let dir = data_dir.join(DOWNLOADS_DIR);
    let name = blob_file_name(key);
    (
        dir.join(format!("{name}.part")),
        dir.join(format!("{name}.json")),
    )
}

fn read_progress(path: &Path) -> Option<Progress> {
    let raw = std::fs::read(path).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn write_progress(path: &Path, progress: &Progress) -> Result<(), CommandError> {
    let tmp = path.with_extension("json.tmp");
    let raw = serde_json::to_vec(progress)
        .map_err(|e| CommandError::internal(format!("blob download progress: {e}")))?;
    {
        let mut file = File::create(&tmp)?;
        file.write_all(&raw)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn remove_if_present(path: &Path) -> Result<(), CommandError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

impl BlobDownloads {
    fn sessions(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, String>>, CommandError> {
        self.0
            .lock()
            .map_err(|_| CommandError::internal("blob download sessions lock poisoned"))
    }

    fn require<'a>(
        sessions: &'a HashMap<String, String>,
        key: &str,
        token: &str,
    ) -> Result<&'a String, CommandError> {
        match sessions.get(key) {
            Some(current) if current == token => Ok(current),
            Some(_) => Err(CommandError::internal(format!(
                "blob download for {key} was taken over by a newer one"
            ))),
            None => Err(CommandError::internal(format!(
                "no open blob download for {key}"
            ))),
        }
    }

    /// Open (or resume) the download of `key` as `part_count` parts of
    /// `version`. Staged parts of the same part count and version are kept
    /// and the unsealed tail is cut; another part count or version is other
    /// content, so it starts over.
    pub fn open(
        &self,
        data_dir: &Path,
        key: &str,
        part_count: u32,
        version: Option<&str>,
    ) -> Result<BlobDownloadStart, CommandError> {
        if part_count == 0 {
            return Err(CommandError::internal(
                "a chunked blob has at least one part",
            ));
        }
        let mut sessions = self.sessions()?;
        let (part_path, progress_path) = staging_paths(data_dir, key);
        std::fs::create_dir_all(part_path.parent().expect("staging path has a parent"))?;
        let resumable = read_progress(&progress_path).filter(|progress| {
            progress.part_count == part_count
                && progress.version.as_deref() == version
                && progress.parts_done <= part_count
                && std::fs::metadata(&part_path).is_ok_and(|meta| meta.len() >= progress.byte_len)
        });
        let progress = match resumable {
            Some(progress) => {
                OpenOptions::new()
                    .write(true)
                    .open(&part_path)?
                    .set_len(progress.byte_len)?;
                progress
            }
            None => {
                File::create(&part_path)?;
                let fresh = Progress {
                    part_count,
                    version: version.map(str::to_string),
                    parts_done: 0,
                    byte_len: 0,
                };
                write_progress(&progress_path, &fresh)?;
                fresh
            }
        };
        let token = uuid::Uuid::new_v4().to_string();
        sessions.insert(key.to_string(), token.clone());
        Ok(BlobDownloadStart {
            token,
            next_part: progress.parts_done,
        })
    }

    /// Append verified plaintext of the part in progress. It counts once the
    /// part is sealed; until then it is a tail a reopen discards.
    pub fn append(
        &self,
        data_dir: &Path,
        key: &str,
        token: &str,
        bytes: &[u8],
    ) -> Result<(), CommandError> {
        let sessions = self.sessions()?;
        Self::require(&sessions, key, token)?;
        let (part_path, _) = staging_paths(data_dir, key);
        let mut file = OpenOptions::new().append(true).open(&part_path)?;
        file.write_all(bytes)?;
        Ok(())
    }

    /// Record part `index` as complete: its bytes reach the disk first, then
    /// the progress that a resume trusts.
    pub fn seal_part(
        &self,
        data_dir: &Path,
        key: &str,
        token: &str,
        index: u32,
    ) -> Result<(), CommandError> {
        let sessions = self.sessions()?;
        Self::require(&sessions, key, token)?;
        let (part_path, progress_path) = staging_paths(data_dir, key);
        let progress = read_progress(&progress_path).ok_or_else(|| {
            CommandError::internal(format!("blob download for {key} lost its progress"))
        })?;
        if index != progress.parts_done || index >= progress.part_count {
            return Err(CommandError::internal(format!(
                "blob download for {key}: part {index} sealed out of order (next is {})",
                progress.parts_done
            )));
        }
        let file = OpenOptions::new().write(true).open(&part_path)?;
        file.sync_all()?;
        let byte_len = file.metadata()?.len();
        write_progress(
            &progress_path,
            &Progress {
                parts_done: index + 1,
                byte_len,
                ..progress
            },
        )
    }

    /// Move a complete download into the blob store and register it as bytes
    /// the relay holds — to be asked again if a deletion was read since
    /// `basis`. `None`, and the staged bytes dropped, when they are no longer
    /// missing here ([`still_missing`]). A staging file that disagrees with
    /// its progress is discarded and refused, so the next attempt starts
    /// clean.
    pub fn commit(
        &self,
        conn: &mut Connection,
        data_dir: &Path,
        key: &str,
        token: &str,
        mime_type: Option<&str>,
        basis: &BlobDownloadBasis,
    ) -> Result<Option<BlobPutResult>, CommandError> {
        let mut sessions = self.sessions()?;
        Self::require(&sessions, key, token)?;
        let (part_path, progress_path) = staging_paths(data_dir, key);
        // Derived files (a checkpoint) are never the reader's: the newest wins.
        let (_, sync_required) = blob_kind(key);
        if sync_required && !still_missing(conn, data_dir, key)? {
            sessions.remove(key);
            remove_if_present(&part_path)?;
            remove_if_present(&progress_path)?;
            return Ok(None);
        }
        let progress = read_progress(&progress_path);
        let complete = progress.as_ref().is_some_and(|progress| {
            progress.parts_done == progress.part_count
                && std::fs::metadata(&part_path).is_ok_and(|meta| meta.len() == progress.byte_len)
        });
        if !complete {
            sessions.remove(key);
            remove_if_present(&part_path)?;
            remove_if_present(&progress_path)?;
            return Err(CommandError::internal(format!(
                "blob download for {key} is incomplete; it will start over"
            )));
        }
        let (sha256, byte_size) = crate::import::hash_file(&part_path)?;
        let place = new_blob_place(conn, data_dir, key)?;
        super::book_storage::relocate_file(&part_path, &place.file(data_dir, key))?;
        remove_if_present(&progress_path)?;
        sessions.remove(key);
        // One transaction: registered alone, the bytes would owe the relay an
        // upload of what just came from it.
        let tx = conn.transaction()?;
        let put = register_blob_inner(&tx, key, mime_type, byte_size, sha256, &place)?;
        if sync_required {
            let state = if *basis == blob_download_basis_inner(&tx)? {
                "synced"
            } else {
                "unverified"
            };
            write_blob_state(&tx, key, state, None)?;
        }
        tx.commit()?;
        Ok(Some(put))
    }

    /// Drop the staged download of `key`, whoever holds it.
    pub fn discard(&self, data_dir: &Path, key: &str) -> Result<(), CommandError> {
        let mut sessions = self.sessions()?;
        sessions.remove(key);
        remove_staged_download(data_dir, key)
    }
}

/// Remove `key`'s staging files. An open session then fails on its next call.
pub fn remove_staged_download(data_dir: &Path, key: &str) -> Result<(), CommandError> {
    let (part_path, progress_path) = staging_paths(data_dir, key);
    remove_if_present(&part_path)?;
    remove_if_present(&progress_path)
}

/// Remove staged downloads untouched for `max_age` — a book deleted or a
/// device disconnected half-way leaves one behind. Best effort: a file that
/// cannot be inspected or removed stays for the next startup.
pub fn prune_stale_blob_downloads(data_dir: &Path, max_age: Duration) {
    let Ok(entries) = std::fs::read_dir(data_dir.join(DOWNLOADS_DIR)) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|modified| now.duration_since(modified).unwrap_or_default() >= max_age);
        if stale {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                log::warn!("could not remove a stale blob download: {error}");
            }
        }
    }
}

#[cfg(test)]
#[path = "blob_downloads_tests.rs"]
mod tests;
