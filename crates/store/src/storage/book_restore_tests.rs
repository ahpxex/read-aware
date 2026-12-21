use super::super::{
    apply_connection_pragmas, checkpoints, commit_events_inner, dormant, ensure_local_device,
    events::{apply_remote_events_inner, finalize_staged_events_inner, stage_remote_events_inner},
    register_sql_functions, run_migrations, Hlc,
};
use super::*;
use serde_json::{json, Value};

const BOOK: &str = "book-dune";
const PHONE: &str = "device-phone";

fn store() -> (Connection, tempfile::TempDir, String) {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    let here = ensure_local_device(&conn).unwrap();
    (conn, tempfile::tempdir().unwrap(), here)
}

fn event(id: &str, kind: &str, device: &str, wall_ms: i64, payload: Value) -> EventRow {
    let aggregate = payload
        .get("bookId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    EventRow {
        id: id.into(),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms,
            counter: 0,
            device_id: device.into(),
        },
        schema_version: None,
        aggregate_type: Some("book".into()),
        aggregate_id: Some(aggregate),
        actor_id: None,
        origin: Some("user".into()),
        created_at: None,
        payload,
    }
}

fn imported(device: &str, wall_ms: i64) -> EventRow {
    event(
        "import",
        "book.imported",
        device,
        wall_ms,
        json!({ "bookId": BOOK, "title": "Dune", "format": "epub", "fileName": "dune.epub" }),
    )
}

fn highlight(id: &str, device: &str, wall_ms: i64) -> EventRow {
    event(
        id,
        "highlight.created",
        device,
        wall_ms,
        json!({ "highlightId": id, "bookId": BOOK, "text": "the spice must flow",
                "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:19)", "color": "yellow" }),
    )
}

fn removed(id: &str, device: &str, wall_ms: i64) -> EventRow {
    event(
        id,
        "book.removed",
        device,
        wall_ms,
        json!({ "bookId": BOOK }),
    )
}

fn restored(id: &str, device: &str, wall_ms: i64) -> EventRow {
    event(
        id,
        "book.restored",
        device,
        wall_ms,
        json!({ "bookId": BOOK }),
    )
}

fn has_book(conn: &Connection) -> bool {
    book_present(conn, BOOK).unwrap()
}

fn highlights(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM annotations WHERE book_id = ?1",
        [BOOK],
        |row| row.get(0),
    )
    .unwrap()
}

/// This device read the book and highlighted it; the phone then removed it.
fn removed_by_the_phone() -> (Connection, tempfile::TempDir, String) {
    let (mut conn, dir, here) = store();
    commit_events_inner(
        &mut conn,
        &[imported(&here, 1_000), highlight("hl-1", &here, 1_100)],
    )
    .unwrap();
    apply_remote_events_inner(
        &mut conn,
        dir.path(),
        &[removed("rm-1", PHONE, 2_000)],
        None,
    )
    .unwrap();
    assert!(!has_book(&conn));
    (conn, dir, here)
}

#[test]
fn a_book_removed_on_another_device_is_said_so_and_kept_with_what_it_held() {
    let (mut conn, dir, here) = removed_by_the_phone();
    let removal = book_removal(&conn, BOOK)
        .unwrap()
        .expect("the book is removed");
    assert!(removal.removed_elsewhere);

    let receipt = restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-1", &here, 3_000),
    )
    .unwrap();

    assert!(receipt.restored);
    assert!(has_book(&conn));
    assert_eq!(
        highlights(&conn),
        1,
        "the highlight comes back with the book"
    );
    assert!(book_removal(&conn, BOOK).unwrap().is_none());
    // The fact goes to the other devices like any local write.
    let owed: String = conn
        .query_row(
            "SELECT push_state FROM event_sync_state WHERE event_id = 'keep-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(owed, "pending");
    // And the projections are what the log says.
    let tx = conn.transaction().unwrap();
    let before = highlights(&tx);
    events::replay_into(&tx).unwrap();
    assert!(book_present(&tx, BOOK).unwrap());
    assert_eq!(highlights(&tx), before);
}

#[test]
fn this_devices_own_removal_is_not_said_to_come_from_elsewhere() {
    let (mut conn, _dir, here) = store();
    commit_events_inner(
        &mut conn,
        &[imported(&here, 1_000), removed("rm-here", &here, 2_000)],
    )
    .unwrap();
    assert!(
        !book_removal(&conn, BOOK)
            .unwrap()
            .unwrap()
            .removed_elsewhere
    );
}

#[test]
fn the_device_that_removed_the_book_gets_it_back_with_its_highlights() {
    // The phone's own store: the book and a highlight synced in from this
    // device, its own removal, then this device's restore arriving.
    let (mut phone, dir, _) = store();
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[
            imported("device-mac", 1_000),
            highlight("hl-1", "device-mac", 1_100),
        ],
        None,
    )
    .unwrap();
    // A checkpoint cut after the removal must not serve as the replay base.
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[removed("rm-1", PHONE, 2_000)],
        None,
    )
    .unwrap();
    checkpoints::create_checkpoint(&mut phone, dir.path(), "local", None).unwrap();
    assert_eq!(highlights(&phone), 0);

    let report = apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[restored("keep-1", "device-mac", 3_000)],
        None,
    )
    .unwrap();

    assert!(report.replayed);
    assert!(has_book(&phone));
    assert_eq!(highlights(&phone), 1);
}

#[test]
fn a_restore_in_a_staged_backlog_brings_the_book_back_when_it_settles() {
    let (mut phone, dir, _) = store();
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[
            imported("device-mac", 1_000),
            highlight("hl-1", "device-mac", 1_100),
        ],
        None,
    )
    .unwrap();
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[removed("rm-1", PHONE, 2_000)],
        None,
    )
    .unwrap();
    checkpoints::create_checkpoint(&mut phone, dir.path(), "local", None).unwrap();

    stage_remote_events_inner(
        &mut phone,
        dir.path(),
        &[restored("keep-1", "device-mac", 3_000)],
        None,
    )
    .unwrap();
    finalize_staged_events_inner(&mut phone, dir.path()).unwrap();

    assert!(has_book(&phone));
    assert_eq!(highlights(&phone), 1);
}

#[test]
fn removing_the_book_again_after_keeping_it_stands() {
    let (mut conn, dir, here) = removed_by_the_phone();
    restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-1", &here, 3_000),
    )
    .unwrap();

    apply_remote_events_inner(
        &mut conn,
        dir.path(),
        &[removed("rm-2", PHONE, 4_000)],
        None,
    )
    .unwrap();

    assert!(!has_book(&conn));
    assert_eq!(highlights(&conn), 0);
}

#[test]
fn a_removal_that_arrives_late_behind_the_restore_is_void_too() {
    // Two devices removed it; this one kept it after seeing only the first.
    let (mut conn, dir, here) = removed_by_the_phone();
    restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-1", &here, 3_000),
    )
    .unwrap();

    apply_remote_events_inner(
        &mut conn,
        dir.path(),
        &[removed("rm-tablet", "device-tablet", 2_500)],
        None,
    )
    .unwrap();

    assert!(has_book(&conn));
    assert_eq!(highlights(&conn), 1);
}

#[test]
fn an_older_build_that_left_the_restore_dormant_brings_the_book_back_once_updated() {
    // The phone ran a build that did not know `book.restored`: the event is
    // in its log, dormant, and the book stayed removed.
    let (mut phone, dir, _) = store();
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[
            imported("device-mac", 1_000),
            highlight("hl-1", "device-mac", 1_100),
        ],
        None,
    )
    .unwrap();
    apply_remote_events_inner(
        &mut phone,
        dir.path(),
        &[removed("rm-1", PHONE, 2_000)],
        None,
    )
    .unwrap();
    checkpoints::create_checkpoint(&mut phone, dir.path(), "local", None).unwrap();
    let keep = restored("keep-1", "device-mac", 3_000);
    {
        let tx = phone.transaction().unwrap();
        events::insert_event_row(&tx, &keep, events::EventSource::Remote).unwrap();
        dormant::record(
            &tx,
            &keep,
            dormant::REASON_UNSUPPORTED,
            "unknown event type",
        )
        .unwrap();
        tx.commit().unwrap();
    }
    assert!(!has_book(&phone));

    // The updated build settles what it can now apply (boot, every pull).
    finalize_staged_events_inner(&mut phone, dir.path()).unwrap();

    assert!(has_book(&phone));
    assert_eq!(highlights(&phone), 1);
}

#[test]
fn keeping_answers_only_for_a_removed_book_and_its_own_event() {
    let (mut conn, dir, here) = removed_by_the_phone();
    // Another book's restore, or a payload with more in it, is refused.
    let mut other = restored("keep-x", &here, 3_000);
    other.payload = json!({ "bookId": "book-other" });
    assert_eq!(
        restore_book(&mut conn, dir.path(), BOOK, &other)
            .unwrap_err()
            .code,
        "library/invalid-input"
    );
    let mut extra = restored("keep-x", &here, 3_000);
    extra.payload["title"] = json!("Dune");
    assert!(restore_book(&mut conn, dir.path(), BOOK, &extra).is_err());
    // Another device's stamp is not this device's to mint.
    assert!(restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-x", PHONE, 3_000)
    )
    .is_err());
    assert!(!has_book(&conn));

    // A book that is in the library has nothing to keep.
    restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-1", &here, 3_000),
    )
    .unwrap();
    let again = restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-2", &here, 3_100),
    )
    .unwrap();
    assert!(!again.restored);

    // One that never existed here cannot be kept.
    let mut unknown = restored("keep-3", &here, 3_200);
    unknown.payload = json!({ "bookId": "book-unknown" });
    unknown.aggregate_id = Some("book-unknown".into());
    assert_eq!(
        restore_book(&mut conn, dir.path(), "book-unknown", &unknown)
            .unwrap_err()
            .code,
        "library/book-not-found"
    );
}

#[test]
fn the_generic_commit_path_refuses_a_restore() {
    let (mut conn, _dir, here) = removed_by_the_phone();
    let error = commit_events_inner(&mut conn, &[restored("keep-1", &here, 3_000)]).unwrap_err();
    assert_eq!(error.code, "library/invalid-input");
    assert!(!has_book(&conn));
}

#[test]
fn a_kept_books_file_still_here_is_asked_after_on_the_relay_again() {
    let (mut conn, dir, here) = removed_by_the_phone();
    super::super::blobs::put_blob_inner(
        &conn,
        dir.path(),
        &format!("bookfile:{BOOK}"),
        None,
        b"dune",
    )
    .unwrap();
    conn.execute(
        "UPDATE blob_sync_state SET push_state = 'synced' WHERE blob_key = ?1",
        [format!("bookfile:{BOOK}")],
    )
    .unwrap();

    restore_book(
        &mut conn,
        dir.path(),
        BOOK,
        &restored("keep-1", &here, 3_000),
    )
    .unwrap();

    let state: String = conn
        .query_row(
            "SELECT push_state FROM blob_sync_state WHERE blob_key = ?1",
            [format!("bookfile:{BOOK}")],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "unverified");
}
