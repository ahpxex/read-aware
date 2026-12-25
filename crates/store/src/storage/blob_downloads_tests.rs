use super::super::{
    apply_connection_pragmas, delete_blob_inner, get_blob_inner, put_blob_inner,
    register_sql_functions, run_migrations, sync_adopt_account_inner,
    sync_apply_blob_deletions_inner,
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
    let (dir, mut conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let basis = blob_download_basis_inner(&conn).unwrap();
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
            &mut conn,
            dir.path(),
            key,
            &start.token,
            Some("application/epub+zip"),
            &basis,
        )
        .unwrap()
        .unwrap();
    assert_eq!(put.byte_size, 18);
    assert_eq!(
        get_blob_inner(&conn, dir.path(), key).unwrap(),
        b"first second third"
    );
    // The relay holds what was just read from it: no push is owed.
    assert_eq!(push_state(&conn, key).as_deref(), Some("synced"));
    assert!(std::fs::read_dir(dir.path().join(DOWNLOADS_DIR))
        .unwrap()
        .next()
        .is_none());
}

#[test]
fn an_interrupted_download_resumes_at_the_first_part_it_lacks() {
    let (dir, mut conn) = library();
    let key = "bookfile:b1";
    let basis = blob_download_basis_inner(&conn).unwrap();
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
        .commit(&mut conn, dir.path(), key, &resumed.token, None, &basis)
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
    let (dir, mut conn) = library();
    let key = "bookfile:b1";
    let basis = blob_download_basis_inner(&conn).unwrap();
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
        .commit(&mut conn, dir.path(), key, &newer.token, None, &basis)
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
    let (dir, mut conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let basis = blob_download_basis_inner(&conn).unwrap();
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
        .commit(&mut conn, dir.path(), key, &first.token, None, &basis)
        .is_err());
    downloads
        .commit(&mut conn, dir.path(), key, &second.token, None, &basis)
        .unwrap();
    assert_eq!(get_blob_inner(&conn, dir.path(), key).unwrap(), b"whole");
}

#[test]
fn parts_seal_in_order_and_an_incomplete_download_never_commits() {
    let (dir, mut conn) = library();
    let downloads = BlobDownloads::default();
    let key = "bookfile:b1";
    let basis = blob_download_basis_inner(&conn).unwrap();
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
        .commit(&mut conn, dir.path(), key, &start.token, None, &basis)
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

/// Download `bytes` as `key`, with `meanwhile` happening on this device
/// between the relay's answer and the landing.
fn landed(
    (dir, conn): &mut (tempfile::TempDir, Connection),
    key: &str,
    bytes: &[u8],
    meanwhile: impl FnOnce(&mut Connection, &Path),
) -> bool {
    let downloads = BlobDownloads::default();
    let basis = blob_download_basis_inner(conn).unwrap();
    let start = downloads.open(dir.path(), key, 1, None).unwrap();
    part(&downloads, dir.path(), key, &start.token, 0, bytes);
    meanwhile(conn, dir.path());
    let put = downloads
        .commit(conn, dir.path(), key, &start.token, None, &basis)
        .unwrap();
    let left = std::fs::read_dir(dir.path().join(DOWNLOADS_DIR)).unwrap();
    assert_eq!(left.count(), 0, "nothing stays staged either way");
    put.is_some()
}

#[test]
fn a_download_never_replaces_what_the_reader_chose_meanwhile() {
    let mut library = library();
    let key = "cover:b1";
    assert!(!landed(
        &mut library,
        key,
        b"from the relay",
        |conn, dir| {
            put_blob_inner(conn, dir, key, None, b"chosen here").unwrap();
        }
    ));
    let (dir, conn) = &library;
    assert_eq!(
        get_blob_inner(conn, dir.path(), key).unwrap(),
        b"chosen here"
    );
    // ... and the choice still owes the relay its bytes.
    assert_eq!(push_state(conn, key).as_deref(), Some("pending"));
}

#[test]
fn a_download_fills_a_gap_and_leaves_a_file_that_is_there() {
    let mut library = library();
    let key = "cover:b1";
    let (dir, conn) = &mut library;
    put_blob_inner(conn, dir.path(), key, None, b"chosen here").unwrap();
    // Found missing, then chosen, then asked for: the choice stands.
    assert!(!landed(&mut library, key, b"from the relay", |_, _| ()));
    assert_eq!(push_state(&library.1, key).as_deref(), Some("pending"));
    // Its file lost, the blob is read from the relay again.
    let (dir, conn) = &library;
    let (path, _) = get_blob_record_inner(conn, dir.path(), key)
        .unwrap()
        .unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(landed(&mut library, key, b"from the relay", |_, _| ()));
    let (dir, conn) = &library;
    assert_eq!(
        get_blob_inner(conn, dir.path(), key).unwrap(),
        b"from the relay"
    );
    assert_eq!(push_state(conn, key).as_deref(), Some("synced"));
}

#[test]
fn a_download_does_not_bring_back_what_was_removed_meanwhile() {
    let mut library = library();
    let key = "bookfile:b1";
    assert!(landed(&mut library, key, b"book", |_, _| ()));
    // Its file went missing: it is read again, and the book removed then.
    assert!(!landed(&mut library, key, b"book", |conn, dir| {
        delete_blob_inner(conn, dir, key).unwrap();
    }));
    let (dir, conn) = &library;
    assert!(get_blob_inner(conn, dir.path(), key).unwrap().is_empty());
    assert_eq!(push_state(conn, key), None);
}

#[test]
fn a_download_begun_after_the_removal_lands_only_what_is_still_named() {
    let mut library = library();
    let key = "userfont:f1";
    assert!(landed(&mut library, key, b"font", |_, _| ()));
    let (dir, conn) = &mut library;
    delete_blob_inner(conn, dir.path(), key).unwrap();
    assert!(!landed(&mut library, key, b"font", |_, _| ()));
    let released = sync_released_blobs_inner(&mut library.1, 10).unwrap();
    assert_eq!(released, [key], "the relay's copy is still to be deleted");

    // Imported again on another device, the font is fetched again.
    library
        .1
        .execute(
            "INSERT INTO user_fonts (id, name, format, blob_key, created_at)
             VALUES ('f1', 'Font', 'ttf', ?1, '2026-01-01T00:00:00Z')",
            params![key],
        )
        .unwrap();
    assert!(landed(&mut library, key, b"font", |_, _| ()));
    let (dir, conn) = &library;
    assert_eq!(get_blob_inner(conn, dir.path(), key).unwrap(), b"font");
}

#[test]
fn a_download_is_asked_about_again_when_a_deletion_was_read_meanwhile() {
    let mut library = library();
    let deletions_read = |conn: &mut Connection, _: &Path| {
        // Nothing is held yet, so the deletion of this very key has no row
        // to settle; only the cursor says it was read.
        sync_apply_blob_deletions_inner(conn, &["bookfile:b1".into()], false, 7).unwrap();
    };
    assert!(landed(&mut library, "bookfile:b1", b"book", deletions_read));
    assert_eq!(
        push_state(&library.1, "bookfile:b1").as_deref(),
        Some("unverified")
    );
    // Read under another account, the relay's copy says nothing about this one's.
    assert!(landed(&mut library, "bookfile:b2", b"book", |conn, _| {
        sync_adopt_account_inner(conn, "another").unwrap();
    }));
    assert_eq!(
        push_state(&library.1, "bookfile:b2").as_deref(),
        Some("unverified")
    );
}

#[test]
fn a_derived_blob_leaves_no_sync_state() {
    let mut library = library();
    assert!(landed(&mut library, "snapshot:v1:d:1", b"{}", |_, _| ()));
    assert_eq!(push_state(&library.1, "snapshot:v1:d:1"), None);
}
