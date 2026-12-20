use super::super::{
    apply_connection_pragmas, get_blob_inner, register_sql_functions, run_migrations,
};
use super::*;

fn library() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = Connection::open(dir.path().join("read-aware.db")).unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    (dir, conn)
}

fn push_state(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT push_state FROM blob_sync_state WHERE blob_key = ?1",
        [key],
        |row| row.get(0),
    )
    .ok()
}

fn part(downloads: &BlobDownloads, dir: &Path, key: &str, token: &str, index: u32, bytes: &[u8]) {
    // Two appends per part: the IPC bridge moves a part in slices.
    let (head, tail) = bytes.split_at(bytes.len() / 2);
    downloads.append(dir, key, token, head).unwrap();
    downloads.append(dir, key, token, tail).unwrap();
    downloads.seal_part(dir, key, token, index).unwrap();
}

#[test]
fn a_download_lands_part_by_part_and_commits_through_the_registry() {
    let (dir, conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let start = downloads.open(dir.path(), key, 3, None).unwrap();
    assert_eq!(start.next_part, 0);
    for (index, bytes) in [b"first ", b"second", b" third"].iter().enumerate() {
        part(
            &downloads,
            dir.path(),
            key,
            &start.token,
            index as u32,
            *bytes,
        );
    }
    let put = downloads
        .commit(
            &conn,
            dir.path(),
            key,
            &start.token,
            Some("application/epub+zip"),
        )
        .unwrap();
    assert_eq!(put.byte_size, 18);
    assert_eq!(
        get_blob_inner(&conn, dir.path(), key).unwrap(),
        b"first second third"
    );
    // Like any local write of new bytes: the registry owes the relay a push
    // until the engine marks it as fetched from there.
    assert_eq!(push_state(&conn, key).as_deref(), Some("pending"));
    assert!(std::fs::read_dir(dir.path().join(DOWNLOADS_DIR))
        .unwrap()
        .next()
        .is_none());
}

#[test]
fn an_interrupted_download_resumes_at_the_first_part_it_lacks() {
    let (dir, conn) = library();
    let key = "bookfile:b1";
    {
        let downloads = BlobDownloads::default();
        let start = downloads.open(dir.path(), key, 3, None).unwrap();
        part(&downloads, dir.path(), key, &start.token, 0, b"aaaa");
        part(&downloads, dir.path(), key, &start.token, 1, b"bbbb");
        // Part 2 is cut off mid-transfer: half its bytes, never sealed.
        downloads
            .append(dir.path(), key, &start.token, b"cc")
            .unwrap();
    }
    // A new process: nothing in memory, only the staging files.
    let downloads = BlobDownloads::default();
    let resumed = downloads.open(dir.path(), key, 3, None).unwrap();
    assert_eq!(resumed.next_part, 2);
    part(&downloads, dir.path(), key, &resumed.token, 2, b"cccc");
    downloads
        .commit(&conn, dir.path(), key, &resumed.token, None)
        .unwrap();
    assert_eq!(
        get_blob_inner(&conn, dir.path(), key).unwrap(),
        b"aaaabbbbcccc"
    );
}

#[test]
fn a_different_part_count_starts_over() {
    let (dir, _conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let first = downloads.open(dir.path(), key, 3, None).unwrap();
    part(&downloads, dir.path(), key, &first.token, 0, b"old!");
    let other = downloads.open(dir.path(), key, 2, None).unwrap();
    assert_eq!(other.next_part, 0);
    let (part_path, _) = staging_paths(dir.path(), key);
    assert_eq!(std::fs::metadata(part_path).unwrap().len(), 0);
}

#[test]
fn another_version_of_the_same_shape_starts_over() {
    let (dir, conn) = library();
    let key = "bookfile:b1";
    {
        let downloads = BlobDownloads::default();
        let start = downloads
            .open(dir.path(), key, 2, Some("version-a"))
            .unwrap();
        part(&downloads, dir.path(), key, &start.token, 0, b"old!");
    }
    let downloads = BlobDownloads::default();
    // The same version resumes after its staged part ...
    let same = downloads
        .open(dir.path(), key, 2, Some("version-a"))
        .unwrap();
    assert_eq!(same.next_part, 1);
    // ... a newer version of the blob, with as many parts, does not: its
    // part 1 must never follow the old version's part 0.
    let newer = downloads
        .open(dir.path(), key, 2, Some("version-b"))
        .unwrap();
    assert_eq!(newer.next_part, 0);
    part(&downloads, dir.path(), key, &newer.token, 0, b"new!");
    part(&downloads, dir.path(), key, &newer.token, 1, b"NEW!");
    downloads
        .commit(&conn, dir.path(), key, &newer.token, None)
        .unwrap();
    assert_eq!(get_blob_inner(&conn, dir.path(), key).unwrap(), b"new!NEW!");
    // A relay that names no versions is one more shape of its own.
    let first = downloads.open(dir.path(), "bookfile:b2", 1, None).unwrap();
    part(&downloads, dir.path(), "bookfile:b2", &first.token, 0, b"x");
    let named = downloads
        .open(dir.path(), "bookfile:b2", 1, Some("version-a"))
        .unwrap();
    assert_eq!(named.next_part, 0);
}

#[test]
fn a_newer_session_takes_the_staging_file_over() {
    let (dir, conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let first = downloads.open(dir.path(), key, 1, None).unwrap();
    let second = downloads.open(dir.path(), key, 1, None).unwrap();
    assert!(downloads
        .append(dir.path(), key, &first.token, b"x")
        .is_err());
    assert!(downloads
        .seal_part(dir.path(), key, &first.token, 0)
        .is_err());
    part(&downloads, dir.path(), key, &second.token, 0, b"whole");
    assert!(downloads
        .commit(&conn, dir.path(), key, &first.token, None)
        .is_err());
    downloads
        .commit(&conn, dir.path(), key, &second.token, None)
        .unwrap();
    assert_eq!(get_blob_inner(&conn, dir.path(), key).unwrap(), b"whole");
}

#[test]
fn parts_seal_in_order_and_an_incomplete_download_never_commits() {
    let (dir, conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let start = downloads.open(dir.path(), key, 2, None).unwrap();
    downloads
        .append(dir.path(), key, &start.token, b"aaaa")
        .unwrap();
    assert!(downloads
        .seal_part(dir.path(), key, &start.token, 1)
        .is_err());
    downloads
        .seal_part(dir.path(), key, &start.token, 0)
        .unwrap();
    assert!(downloads
        .commit(&conn, dir.path(), key, &start.token, None)
        .is_err());
    assert!(get_blob_inner(&conn, dir.path(), key).unwrap().is_empty());
    // The refused commit cleared the staging; the next attempt starts over.
    assert_eq!(
        downloads.open(dir.path(), key, 2, None).unwrap().next_part,
        0
    );
}

#[test]
fn discard_and_pruning_remove_staged_downloads() {
    let (dir, _conn) = library();
    let downloads = BlobDownloads::default();
    let start = downloads.open(dir.path(), "bookfile:b1", 2, None).unwrap();
    part(
        &downloads,
        dir.path(),
        "bookfile:b1",
        &start.token,
        0,
        b"aaaa",
    );
    downloads.discard(dir.path(), "bookfile:b1").unwrap();
    assert_eq!(
        downloads
            .open(dir.path(), "bookfile:b2", 2, None)
            .unwrap()
            .next_part,
        0
    );
    prune_stale_blob_downloads(dir.path(), STALE_BLOB_DOWNLOAD_AGE);
    assert_eq!(
        std::fs::read_dir(dir.path().join(DOWNLOADS_DIR))
            .unwrap()
            .count(),
        2,
        "a fresh download survives pruning"
    );
    prune_stale_blob_downloads(dir.path(), Duration::ZERO);
    assert_eq!(
        std::fs::read_dir(dir.path().join(DOWNLOADS_DIR))
            .unwrap()
            .count(),
        0
    );
}
