use super::super::{
    apply_connection_pragmas, apply_remote_events_inner,
    events::verify_inner,
    plugin_docs::{plugin_docs_get_inner, plugin_docs_list_inner, plugin_docs_write},
    register_sql_functions, run_migrations,
};
use super::*;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}
fn device(collections: &[&str]) -> Connection {
    let mut conn = conn();
    declare(&mut conn, collections);
    conn
}
fn declare(conn: &mut Connection, collections: &[&str]) -> SyncedCollectionsReport {
    let names: Vec<_> = collections.iter().map(|name| name.to_string()).collect();
    set_synced_collections(conn, "words", &names).unwrap()
}
fn put(conn: &mut Connection, id: &str, json: &str) -> Option<Hlc> {
    write(
        conn,
        id,
        SyncedWrite::Put {
            json: json.into(),
            book_id: None,
            anchor: None,
            at: None,
        },
    )
}
fn remove(conn: &mut Connection, id: &str) -> Option<Hlc> {
    write(conn, id, SyncedWrite::Remove)
}
fn write(conn: &mut Connection, id: &str, write: SyncedWrite) -> Option<Hlc> {
    plugin_docs_write(
        conn,
        "words",
        SyncedChange {
            collection: "saved".into(),
            id: id.into(),
            write,
        },
    )
    .unwrap()
}
fn local(conn: &Connection, id: &str, json: &str, at: &str) {
    conn.execute(
        "INSERT INTO plugin_documents (plugin_id, collection, id, json, updated_at)
         VALUES ('words', 'saved', ?1, ?2, ?3)",
        params![id, json, at],
    )
    .unwrap();
}
fn json(conn: &Connection, id: &str) -> Option<String> {
    plugin_docs_get_inner(conn, "words", "saved", id)
        .unwrap()
        .map(|row| row.json)
}
fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}
fn log(conn: &Connection) -> Vec<EventRow> {
    let mut stmt = conn
        .prepare("SELECT * FROM domain_events ORDER BY hlc_wall_ms, hlc_counter, hlc_device")
        .unwrap();
    let rows = stmt
        .query_map([], super::super::events::row_to_event)
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    rows
}
/// Hand everything `from` wrote to `to`.
fn send(from: &Connection, to: &mut Connection) {
    let dir = std::env::temp_dir();
    apply_remote_events_inner(to, &dir, &log(from), None).unwrap();
}
fn assert_replays(conn: Connection) {
    let report = verify_inner(&Db::new(conn)).unwrap();
    assert!(report.consistent, "{:?}", report.drift);
}

#[test]
fn a_synced_document_reaches_the_other_device_and_a_local_one_does_not() {
    let (mut mac, mut phone) = (device(&["saved"]), device(&["saved"]));
    assert!(put(&mut mac, "ember", r#"{"term":"ember"}"#).is_some());
    let stamp = plugin_docs_write(
        &mut mac,
        "words",
        SyncedChange {
            collection: "cache".into(),
            id: "page".into(),
            write: SyncedWrite::Put {
                json: "1".into(),
                book_id: None,
                anchor: None,
                at: None,
            },
        },
    )
    .unwrap();
    assert_eq!(stamp, None, "a local write is no event");
    send(&mac, &mut phone);
    assert_eq!(
        json(&phone, "ember").as_deref(),
        Some(r#"{"term":"ember"}"#)
    );
    assert_eq!(count(&phone, "plugin_documents"), 0);

    remove(&mut phone, "ember").unwrap();
    send(&phone, &mut mac);
    assert_eq!(json(&mac, "ember"), None);
    assert_replays(mac);
    assert_replays(phone);
}

#[test]
fn a_document_keeps_its_bytes_and_its_revision_through_a_replay() {
    let mut mac = device(&["saved"]);
    let text = r#"{"z":0.1,"a":5e-324,"n":123456789012345680000}"#;
    put(&mut mac, "numbers", text);
    let before = plugin_docs_get_inner(&mac, "words", "saved", "numbers")
        .unwrap()
        .unwrap();
    super::super::rebuild_projections_inner(&mut mac).unwrap();
    let after = plugin_docs_get_inner(&mac, "words", "saved", "numbers")
        .unwrap()
        .unwrap();
    assert_eq!(after.json, text);
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.revision.len(), 32);
    assert_eq!(after.updated_at, before.updated_at);
}

#[test]
fn a_write_that_changes_nothing_is_no_event() {
    let mut mac = device(&["saved"]);
    assert!(put(&mut mac, "ember", "1").is_some());
    assert_eq!(put(&mut mac, "ember", "1"), None);
    assert_eq!(remove(&mut mac, "unknown"), None);
    assert_eq!(count(&mac, "domain_events"), 1);
}

#[test]
fn a_synced_document_has_a_size_limit() {
    let mut mac = device(&["saved"]);
    let error = plugin_docs_write(
        &mut mac,
        "words",
        SyncedChange {
            collection: "saved".into(),
            id: "big".into(),
            write: SyncedWrite::Put {
                json: format!("\"{}\"", "x".repeat(MAX_DOCUMENT_BYTES)),
                book_id: None,
                anchor: None,
                at: None,
            },
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "plugin/quota-exceeded");
    assert_eq!(count(&mac, "domain_events"), 0);
}

#[test]
fn compare_and_swap_covers_synced_and_local_documents_in_one_commit() {
    let mut mac = device(&["saved"]);
    let change = |collection: &str, expected: Option<&str>, json: &str| -> PluginDocumentMutation {
        serde_json::from_value(serde_json::json!({
            "collection": collection, "id": "one", "expectedRevision": expected, "kind": "put", "json": json
        }))
        .unwrap()
    };
    let first = plugin_docs_apply_inner(
        &mut mac,
        "words",
        vec![change("saved", None, "1"), change("cache", None, "1")],
    )
    .unwrap();
    let PluginDocumentCommitResult::Applied { stamp, .. } = first else {
        panic!("expected a commit")
    };
    assert!(stamp.is_some());
    let revision = plugin_docs_get_inner(&mac, "words", "saved", "one")
        .unwrap()
        .unwrap()
        .revision;
    // The local half is stale, so the synced half must not land either.
    let second = plugin_docs_apply_inner(
        &mut mac,
        "words",
        vec![
            change("saved", Some(&revision), "2"),
            change("cache", None, "2"),
        ],
    )
    .unwrap();
    assert!(matches!(
        second,
        PluginDocumentCommitResult::Conflict { index: 1 }
    ));
    assert_eq!(json(&mac, "one").as_deref(), Some("1"));
    assert_eq!(count(&mac, "domain_events"), 1);
}

#[test]
fn a_collection_synced_from_now_on_takes_its_documents_along() {
    let (mut mac, mut phone) = (conn(), conn());
    local(&mac, "ember", "\"mac\"", "2026-05-02T00:00:00.000Z");
    local(&mac, "only-mac", "1", "2026-05-01T00:00:00.000Z");
    local(&phone, "ember", "\"phone\"", "2026-04-01T00:00:00.000Z");
    local(&phone, "only-phone", "1", "2026-05-03T00:00:00.000Z");
    assert!(declare(&mut mac, &["saved"]).stamp.is_some());
    assert_eq!(count(&mac, "plugin_documents"), 0);
    // Not synced yet: the phone still reads its own, whatever arrives.
    send(&mac, &mut phone);
    assert_eq!(json(&phone, "ember").as_deref(), Some("\"phone\""));
    declare(&mut phone, &["saved"]);
    send(&phone, &mut mac);
    for device in [&mac, &phone] {
        assert_eq!(json(device, "ember").as_deref(), Some("\"mac\""));
        let order: Vec<_> = plugin_docs_list_inner(device, "words", "saved", None, None, None)
            .unwrap()
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(order, ["only-phone", "ember", "only-mac"]);
    }
    // Starting again changes nothing.
    assert_eq!(declare(&mut mac, &["saved"]).stamp, None);
    assert_replays(mac);
    assert_replays(phone);
}

#[test]
fn both_devices_adopting_apart_keep_the_newer_document() {
    let (mut mac, mut phone) = (conn(), conn());
    local(&mac, "ember", "\"newer\"", "2026-05-02T00:00:00.000Z");
    local(&phone, "ember", "\"older\"", "2026-04-01T00:00:00.000Z");
    declare(&mut mac, &["saved"]);
    std::thread::sleep(std::time::Duration::from_millis(2));
    declare(&mut phone, &["saved"]);
    let (from_mac, from_phone) = (log(&mac), log(&phone));
    let dir = std::env::temp_dir();
    apply_remote_events_inner(&mut mac, &dir, &from_phone, None).unwrap();
    apply_remote_events_inner(&mut phone, &dir, &from_mac, None).unwrap();
    assert_eq!(json(&mac, "ember").as_deref(), Some("\"newer\""));
    assert_eq!(json(&phone, "ember").as_deref(), Some("\"newer\""));
}

#[test]
fn a_document_removed_elsewhere_is_not_brought_back_by_an_older_copy() {
    let mut mac = device(&["saved"]);
    put(&mut mac, "ember", "1");
    remove(&mut mac, "ember");
    // A restored backup puts an old copy back among the local documents.
    local(&mac, "ember", "1", "2020-01-01T00:00:00.000Z");
    assert_eq!(declare(&mut mac, &["saved"]).stamp, None);
    assert_eq!(json(&mac, "ember"), None);
    assert_eq!(count(&mac, "plugin_documents"), 0);
}

#[test]
fn a_document_from_a_clock_that_ran_ahead_can_still_be_changed() {
    let mut mac = conn();
    local(&mac, "ember", "1", "2199-01-01T00:00:00.000Z");
    declare(&mut mac, &["saved"]);
    put(&mut mac, "ember", "2").unwrap();
    assert_eq!(json(&mac, "ember").as_deref(), Some("2"));
}

#[test]
fn an_older_plugin_version_still_finds_every_document() {
    let (mut mac, mut phone) = (device(&["saved"]), device(&["saved"]));
    put(&mut phone, "ember", "1");
    send(&phone, &mut mac);
    declare(&mut mac, &[]);
    assert_eq!(json(&mac, "ember").as_deref(), Some("1"));
    assert_eq!(put(&mut mac, "local-again", "2"), None);
    // The newer version returns: nothing is lost and nothing is sent twice.
    let events = count(&mac, "domain_events");
    declare(&mut mac, &["saved"]);
    assert_eq!(json(&mac, "ember").as_deref(), Some("1"));
    assert_eq!(json(&mac, "local-again").as_deref(), Some("2"));
    assert_eq!(count(&mac, "domain_events"), events + 1);
}

#[test]
fn uninstalling_keeps_the_documents_unless_they_are_removed_everywhere() {
    let (mut mac, mut phone) = (device(&["saved"]), device(&["saved"]));
    put(&mut mac, "ember", "1");
    send(&mac, &mut phone);
    let tx = mac.transaction().unwrap();
    super::super::clear_plugin_data(&tx, "words").unwrap();
    tx.commit().unwrap();
    assert_eq!(json(&mac, "ember"), None, "the plugin is gone here");
    assert!(super::super::plugin_data_owners(&mac).unwrap().is_empty());
    declare(&mut mac, &["saved"]);
    assert_eq!(json(&mac, "ember").as_deref(), Some("1"));

    let tx = mac.transaction().unwrap();
    assert!(remove_synced_documents(&tx, "words").unwrap().is_some());
    tx.commit().unwrap();
    send(&mac, &mut phone);
    assert_eq!(json(&phone, "ember"), None);
}

#[test]
fn a_failed_update_takes_back_what_it_wrote_and_nothing_else() {
    let (mut mac, mut phone) = (device(&["saved"]), device(&["saved"]));
    put(&mut mac, "changed", "1");
    put(&mut mac, "deleted", "1");
    put(&mut mac, "contested", "1");
    send(&mac, &mut phone);
    let baseline = plugin_data_snapshot_inner(&mut mac, "words").unwrap();
    let dates = plugin_docs_list_inner(&mac, "words", "saved", None, None, None).unwrap();

    put(&mut mac, "changed", "2");
    remove(&mut mac, "deleted");
    put(&mut mac, "added", "2");
    put(&mut mac, "contested", "2");
    send(&mac, &mut phone);
    std::thread::sleep(std::time::Duration::from_millis(2));
    put(&mut phone, "contested", "\"the reader\"");
    send(&phone, &mut mac);

    plugin_data_restore_inner(&mut mac, "words", baseline).unwrap();
    assert_eq!(json(&mac, "changed").as_deref(), Some("1"));
    assert_eq!(json(&mac, "deleted").as_deref(), Some("1"));
    assert_eq!(json(&mac, "added"), None);
    assert_eq!(json(&mac, "contested").as_deref(), Some("\"the reader\""));
    let changed = |rows: &[PluginDocumentRow]| {
        rows.iter()
            .find(|row| row.id == "changed")
            .unwrap()
            .updated_at
            .clone()
    };
    let restored = plugin_docs_list_inner(&mac, "words", "saved", None, None, None).unwrap();
    assert_eq!(changed(&restored), changed(&dates));
    send(&mac, &mut phone);
    for id in ["changed", "deleted", "added", "contested"] {
        assert_eq!(json(&mac, id), json(&phone, id));
    }
    assert_replays(mac);
}

#[test]
fn a_failed_first_synced_version_gives_the_local_documents_back() {
    let mut mac = conn();
    local(&mac, "ember", "1", "2026-05-02T00:00:00.000Z");
    let baseline = plugin_data_snapshot_inner(&mut mac, "words").unwrap();
    declare(&mut mac, &["saved"]);
    plugin_data_restore_inner(&mut mac, "words", baseline).unwrap();
    assert_eq!(json(&mac, "ember").as_deref(), Some("1"));
    assert_eq!(count(&mac, "plugin_documents"), 1);
    declare(&mut mac, &["saved"]);
    assert_eq!(json(&mac, "ember").as_deref(), Some("1"));
}

#[test]
fn documents_follow_their_book_through_a_merge() {
    let mut mac = device(&["saved"]);
    let mut events = Vec::new();
    for (index, book) in ["keep", "copy"].into_iter().enumerate() {
        events.push(event(
            index as i64,
            "book.imported",
            serde_json::json!({ "bookId": book, "title": book, "format": "epub", "fileName": "b.epub" }),
        ));
    }
    super::super::commit_events_inner(&mut mac, &events).unwrap();
    let of_book = |conn: &mut Connection, id: &str| {
        write(
            conn,
            id,
            SyncedWrite::Put {
                json: "1".into(),
                book_id: Some("copy".into()),
                anchor: None,
                at: None,
            },
        )
    };
    of_book(&mut mac, "before");
    let merged = event(
        0,
        "book.merged",
        serde_json::json!({ "keepId": "keep", "mergedId": "copy" }),
    );
    let tx = mac.transaction().unwrap();
    let hlc = super::super::events::next_local_stamps(&tx, 1)
        .unwrap()
        .remove(0);
    super::super::events::commit_events_in_transaction(&tx, &[EventRow { hlc, ..merged }]).unwrap();
    tx.commit().unwrap();
    of_book(&mut mac, "after");
    let found = plugin_docs_list_inner(&mac, "words", "saved", Some("keep".into()), None, None);
    assert_eq!(found.unwrap().len(), 2);
    assert_replays(mac);
}

fn event(counter: i64, kind: &str, payload: Value) -> EventRow {
    EventRow {
        id: format!("{kind}-{counter}"),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms: 1_700_000_000_000,
            counter,
            device_id: "test".into(),
        },
        schema_version: None,
        aggregate_type: None,
        aggregate_id: None,
        actor_id: None,
        origin: None,
        created_at: None,
        payload,
    }
}

#[test]
fn the_change_feed_names_a_document_once() {
    let mut mac = device(&["saved"]);
    let notices = |conn: &Connection| -> Vec<(String, String, String)> {
        let mut stmt = conn
            .prepare(
                "SELECT operation, entity_id, detail FROM capability_changes
                  WHERE kind = 'document' AND plugin_id = 'words' ORDER BY seq",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    };
    put(&mut mac, "ember", "1");
    remove(&mut mac, "ember");
    let expected: Vec<(String, String, String)> = ["put", "delete"]
        .map(|operation| (operation.into(), "ember".into(), "saved".into()))
        .into();
    assert_eq!(notices(&mac), expected);
    super::super::rebuild_projections_inner(&mut mac).unwrap();
    assert_eq!(notices(&mac), expected, "a replay is no news");
}

#[test]
fn an_event_no_document_can_be_read_from_waits() {
    let mut mac = device(&["saved"]);
    let dir = std::env::temp_dir();
    let base = serde_json::json!({ "pluginId": "words", "collection": "saved", "id": "ember" });
    let mut broken = base.clone();
    broken["json"] = "{".into();
    apply_remote_events_inner(
        &mut mac,
        &dir,
        &[event(0, EVENT_PUT, base), event(1, EVENT_PUT, broken)],
        None,
    )
    .unwrap();
    assert_eq!(count(&mac, "dormant_events"), 2);
    assert_eq!(json(&mac, "ember"), None);
}
