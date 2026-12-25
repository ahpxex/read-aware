use super::super::{
    apply_connection_pragmas, register_sql_functions, run_migrations, run_migrations_up_to,
    set_projections_stale_conn, sync_cursor_get_inner, sync_mark_blobs_inner,
};
use super::*;

const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn book(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO books(id,title,author,format,file_name,file_size,created_at,updated_at)
         VALUES (?1,?1,'Test','epub','test.epub',4,'2026-09-09','2026-09-09')",
        [id],
    )
    .unwrap();
}

fn queued(conn: &Connection) -> Vec<String> {
    let mut stmt = conn
        .prepare("SELECT blob_key FROM blob_remote_release ORDER BY blob_key")
        .unwrap();
    let rows = stmt.query_map([], |row| row.get(0)).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

fn state(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT push_state FROM blob_sync_state WHERE blob_key = ?1",
        [key],
        |row| row.get(0),
    )
    .ok()
}

/// Put `key` and confirm it on the relay, as a finished upload leaves it.
fn synced(conn: &mut Connection, dir: &Path, key: &str) {
    put_blob_inner(conn, dir, key, None, b"bytes").unwrap();
    sync_mark_blobs_inner(conn, &[key.to_string()], "synced", None).unwrap();
}

#[test]
fn tombstoning_a_synced_kind_queues_it_and_a_revival_cancels() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    for key in ["bookfile:b1", "booktext:b1", "snapshot:v70:d:1-2"] {
        synced(&mut conn, dir.path(), key);
        delete_blob_inner(&conn, dir.path(), key).unwrap();
    }
    // Derived caches and checkpoints never reach the relay's ledger this way.
    assert_eq!(queued(&conn), ["bookfile:b1"]);
    // Tombstoning again does not duplicate; re-putting the key revives it.
    delete_blob_inner(&conn, dir.path(), "bookfile:b1").unwrap();
    assert_eq!(queued(&conn), ["bookfile:b1"]);
    put_blob_inner(&conn, dir.path(), "bookfile:b1", None, b"bytes").unwrap();
    assert!(queued(&conn).is_empty());
}

#[test]
fn only_keys_no_projection_names_are_released() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    book(&conn, "live");
    book(&conn, "keeper");
    conn.execute(
        "INSERT INTO book_aliases (merged_id, keep_id) VALUES ('merged', 'keeper')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO book_covers (book_id, source, blob_key, updated_at)
         VALUES ('live', 'user', ?1, '2026-09-09')",
        [format!("cover:live:{SHA}")],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_fonts (id, name, format, blob_key, created_at)
         VALUES ('f1', 'Font', 'ttf', 'userfont:f1', '2026-09-09')",
        [],
    )
    .unwrap();
    let kept = [
        "bookfile:live".to_string(),
        "cover:live".to_string(),
        "bookfile:merged".to_string(),
        format!("cover:live:{SHA}"),
        "userfont:f1".to_string(),
        "eventbody:0f1e".to_string(),
        "mystery:x".to_string(),
        "cover:gone:not-a-sha".to_string(),
    ];
    let released = [
        "bookfile:gone".to_string(),
        "cover:gone".to_string(),
        format!("cover:live:{}", SHA.replace('0', "f")),
        "userfont:f2".to_string(),
    ];
    for key in kept.iter().chain(released.iter()) {
        synced(&mut conn, dir.path(), key);
        delete_blob_inner(&conn, dir.path(), key).unwrap();
    }
    assert_eq!(queued(&conn).len(), kept.len() + released.len());

    let mut releasable = sync_released_blobs_inner(&mut conn, 100).unwrap();
    releasable.sort();
    let mut expected = released.to_vec();
    expected.sort();
    assert_eq!(releasable, expected);
    // Named keys are no longer this device's to release: they left the queue.
    assert_eq!(queued(&conn), expected);
    assert_eq!(sync_released_blobs_inner(&mut conn, 1).unwrap().len(), 1);

    sync_mark_blobs_released_inner(&mut conn, &released[..2]).unwrap();
    assert_eq!(queued(&conn).len(), 2);
}

#[test]
fn a_key_live_or_named_again_leaves_the_queue() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    synced(&mut conn, dir.path(), "bookfile:b1");
    delete_blob_inner(&conn, dir.path(), "bookfile:b1").unwrap();
    // A replayed import brings the book back before the engine got to it.
    book(&conn, "b1");
    assert!(sync_released_blobs_inner(&mut conn, 10).unwrap().is_empty());
    assert!(queued(&conn).is_empty());
}

#[test]
fn nothing_is_released_while_projections_are_stale() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    synced(&mut conn, dir.path(), "bookfile:gone");
    delete_blob_inner(&conn, dir.path(), "bookfile:gone").unwrap();
    set_projections_stale_conn(&conn, true).unwrap();
    assert!(sync_released_blobs_inner(&mut conn, 10).unwrap().is_empty());
    assert_eq!(queued(&conn), ["bookfile:gone"]);
    set_projections_stale_conn(&conn, false).unwrap();
    assert_eq!(
        sync_released_blobs_inner(&mut conn, 10).unwrap(),
        ["bookfile:gone"]
    );
}

#[test]
fn nothing_is_released_while_the_log_holds_an_event_not_in_effect() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    synced(&mut conn, dir.path(), "bookfile:gone");
    delete_blob_inner(&conn, dir.path(), "bookfile:gone").unwrap();
    // A newer device's event this build cannot apply, or one held back until
    // its time comes, may name the key once it takes effect.
    for reason in ["unsupported", "ahead"] {
        conn.execute(
            "INSERT INTO dormant_events
                (event_id, event_type, reason, hlc_wall_ms, hlc_counter, hlc_device)
             VALUES ('e1', 'book.added', ?1, 1, 0, 'peer')",
            [reason],
        )
        .unwrap();
        assert!(sync_released_blobs_inner(&mut conn, 10).unwrap().is_empty());
        assert_eq!(queued(&conn), ["bookfile:gone"]);
        // A deletion another device reports of bytes held here, which nothing
        // in effect names, is verified rather than forgotten.
        synced(&mut conn, dir.path(), "bookfile:held");
        assert_eq!(
            sync_apply_blob_deletions_inner(&mut conn, &["bookfile:held".into()], false, 1)
                .unwrap(),
            1
        );
        assert_eq!(state(&conn, "bookfile:held").as_deref(), Some("unverified"));
        conn.execute("DELETE FROM dormant_events", []).unwrap();
    }
    assert_eq!(
        sync_released_blobs_inner(&mut conn, 10).unwrap(),
        ["bookfile:gone"]
    );
}

#[test]
fn a_remote_deletion_reverifies_what_is_still_named_and_forgets_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    book(&conn, "live");
    for key in [
        "bookfile:live",
        "bookfile:gone",
        "bookfile:pending",
        "cover:live",
    ] {
        put_blob_inner(&conn, dir.path(), key, None, b"bytes").unwrap();
    }
    sync_mark_blobs_inner(
        &mut conn,
        &["bookfile:live".into(), "bookfile:gone".into()],
        "synced",
        None,
    )
    .unwrap();
    // A refusal for room may not apply any more; one for size still does.
    sync_mark_blobs_inner(
        &mut conn,
        &["cover:live".into()],
        "rejected",
        Some("sync/file-too-large"),
    )
    .unwrap();
    // Tombstoned here: nothing to put back.
    synced(&mut conn, dir.path(), "bookfile:released");
    delete_blob_inner(&conn, dir.path(), "bookfile:released").unwrap();

    let keys: Vec<String> = [
        "bookfile:live",
        "bookfile:gone",
        "bookfile:pending",
        "cover:live",
        "bookfile:released",
        "bookfile:unknown",
    ]
    .map(String::from)
    .to_vec();
    assert_eq!(
        sync_apply_blob_deletions_inner(&mut conn, &keys, false, 1).unwrap(),
        1
    );
    assert_eq!(state(&conn, "bookfile:live").as_deref(), Some("unverified"));
    assert_eq!(state(&conn, "bookfile:gone"), None);
    assert_eq!(state(&conn, "bookfile:pending").as_deref(), Some("pending"));
    assert_eq!(state(&conn, "cover:live").as_deref(), Some("rejected"));
    // The forgotten row asks the relay before a same-content re-put is trusted.
    put_blob_inner(&conn, dir.path(), "bookfile:gone", None, b"bytes").unwrap();
    assert_eq!(state(&conn, "bookfile:gone").as_deref(), Some("unverified"));

    // A quota refusal of a named key is asked about again too.
    sync_mark_blobs_inner(
        &mut conn,
        &["bookfile:live".into()],
        "rejected",
        Some("sync/quota"),
    )
    .unwrap();
    assert_eq!(
        sync_apply_blob_deletions_inner(&mut conn, &["bookfile:live".into()], false, 1).unwrap(),
        1
    );
    assert_eq!(state(&conn, "bookfile:live").as_deref(), Some("unverified"));
}

#[test]
fn the_upgrade_queues_files_released_before_the_queue_existed() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations_up_to(&mut conn, 69).unwrap();
    // This build's blob store writes the files; it needs its own tables (v83).
    let (_, _, placement) = MIGRATIONS.iter().find(|(v, _, _)| *v == 83).unwrap();
    conn.execute_batch(placement).unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:old", None, b"bytes").unwrap();
    put_blob_inner(&conn, dir.path(), "booktext:old", None, b"bytes").unwrap();
    put_blob_inner(&conn, dir.path(), "bookfile:kept", None, b"bytes").unwrap();
    delete_blob_inner(&conn, dir.path(), "bookfile:old").unwrap();
    delete_blob_inner(&conn, dir.path(), "booktext:old").unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(queued(&conn), ["bookfile:old"]);
    assert_eq!(
        sync_released_blobs_inner(&mut conn, 10).unwrap(),
        ["bookfile:old"]
    );
}

#[test]
fn a_pruned_feed_reverifies_everything_believed_on_the_relay() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = conn();
    book(&conn, "live");
    synced(&mut conn, dir.path(), "bookfile:live");
    synced(&mut conn, dir.path(), "bookfile:gone");
    put_blob_inner(&conn, dir.path(), "bookfile:pending", None, b"bytes").unwrap();
    assert_eq!(
        sync_apply_blob_deletions_inner(&mut conn, &[], true, 9).unwrap(),
        1
    );
    // The cursor moved with them.
    let cursor = sync_cursor_get_inner(&conn, BLOB_DELETIONS_FEED).unwrap();
    assert_eq!(cursor.unwrap().remote_cursor.as_deref(), Some("9"));
    assert_eq!(state(&conn, "bookfile:live").as_deref(), Some("unverified"));
    assert_eq!(state(&conn, "bookfile:gone"), None);
    assert_eq!(state(&conn, "bookfile:pending").as_deref(), Some("pending"));
}
