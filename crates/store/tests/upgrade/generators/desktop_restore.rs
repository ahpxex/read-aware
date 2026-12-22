//! A library that restored a full backup with the release's own pipeline.
//!
//! v0.6.3–v0.6.10 recorded a restore as events: the reviewed rows, chunked
//! into `backup.restoreChunk`, and the `backup.restored` that applies them.
//! Later releases write neither, but every log holding them still replays and
//! still syncs, so the events must keep meaning what they meant to the release
//! that wrote them.
//!
//! Not compiled in this repository: `generate.sh <tag> --restored` copies it
//! into a checkout of the release tag as
//! `apps/desktop/src-tauri/src/storage/upgrade_fixture_restore.rs`, a child of
//! `backup_import.rs`, whose steps (open, plan, choose, apply) the restore
//! screen ran. The library is the tag's fixture, the backup is the fixture's
//! `backup.age`, captured from it; the reader went on using the library
//! before restoring, and after.
use super::*;
use crate::storage::{self, apply, events, EventRow, Hlc};
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

/// The password `desktop_backup.rs` encrypted the archive with.
const PASSWORD: &str = "upgrade fixture backup password";

const GARDEN: &str = "6f1d2a4e-0000-4000-8000-00000000a001";
const TALES: &str = "6f1d2a4e-0000-4000-8000-00000000a003";
const RIVER: &str = "6f1d2a4e-0000-4000-8000-00000000a004";
const THREAD: &str = "thread-7a7a0000-0000-4000-8000-000000000001";

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).unwrap();
        }
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

struct Writer {
    device: String,
    seq: usize,
}
impl Writer {
    /// Domain events of this device, stamped as the frontend's HLC does.
    fn commit(&mut self, conn: &mut Connection, drafts: &[(&str, &str, &str, Value)]) {
        let (mut wall, mut counter): (i64, i64) = conn
            .query_row(
                "SELECT hlc_wall_ms, hlc_counter FROM domain_events
                  ORDER BY hlc_wall_ms DESC, hlc_counter DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let events: Vec<EventRow> = drafts
            .iter()
            .map(|(event_type, aggregate, key, payload)| {
                self.seq += 1;
                let now = now_ms();
                (wall, counter) = if now > wall { (now, 0) } else { (wall, counter + 1) };
                EventRow {
                    id: format!("fixture-restore-event-{:04}", self.seq),
                    event_type: event_type.to_string(),
                    hlc: Hlc {
                        wall_ms: wall,
                        counter,
                        device_id: self.device.clone(),
                    },
                    schema_version: Some(1),
                    aggregate_type: Some(aggregate.to_string()),
                    aggregate_id: payload[*key].as_str().map(str::to_string),
                    actor_id: Some("local".into()),
                    origin: Some("user".into()),
                    created_at: None,
                    payload: payload.clone(),
                }
            })
            .collect();
        events::commit_events_inner(conn, &events).unwrap();
    }
}

/// Every projection as this release compares it with a replay: domain columns
/// of domain rows.
fn projections(conn: &mut Connection) -> Value {
    let tx = conn.transaction().unwrap();
    let mut tables = Map::new();
    for spec in apply::DIFF_SPECS {
        let mut rows = Vec::new();
        for (row, count) in events::snapshot_table(&tx, spec).unwrap() {
            for _ in 0..count {
                rows.push(serde_json::from_str(&row).unwrap());
            }
        }
        tables.insert(spec.table.to_string(), Value::Array(rows));
    }
    Value::Object(tables)
}

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh --restored"]
fn generate_restored_library() {
    let fixture =
        PathBuf::from(std::env::var("RA_UPGRADE_FIXTURE").expect("RA_UPGRADE_FIXTURE"));
    let out =
        PathBuf::from(std::env::var("RA_UPGRADE_FIXTURE_OUT").expect("RA_UPGRADE_FIXTURE_OUT"));
    let library = out.join("library");
    copy_dir(&fixture.join("library"), &library);
    let mut conn = Connection::open(library.join("read-aware.db")).unwrap();
    storage::apply_connection_pragmas(&conn).unwrap();
    storage::register_sql_functions(&conn).unwrap();
    // As in `desktop_backup.rs`: this release refuses a library holding the
    // virtual book's empty blob key.
    conn.execute("DELETE FROM blob_objects WHERE key = ''", [])
        .unwrap();
    // The app closed the session left open here when it captured the backup;
    // its event comes back with the backup's history.
    conn.execute("DELETE FROM reading_sessions_pending", [])
        .unwrap();
    let mut writer = Writer {
        device: storage::ensure_local_device(&conn).unwrap(),
        seq: 0,
    };

    // ── After the backup was made ──────────────────────────────────────────
    let read_at = now_ms();
    let read_iso = apply::iso_from_millis(read_at);
    writer.commit(
        &mut conn,
        &[
            // The restore brings these back to what the backup holds.
            ("book.metadataEdited", "book", "bookId", json!({"bookId": GARDEN, "title": "Renamed after the backup"})),
            ("highlight.removed", "highlight", "highlightId", json!({"highlightId": "hl-0001"})),
            ("note.updated", "note", "noteId", json!({"noteId": "nt-0002", "body": "Rewritten after the backup."})),
            ("book.removed", "book", "bookId", json!({"bookId": RIVER})),
            ("collection.renamed", "collection", "collectionId", json!({"collectionId": "c0110000-0000-4000-8000-000000000001", "name": "Renamed too"})),
            ("aiConversation.cleared", "conversation", "conversationId", json!({"conversationId": THREAD})),
            ("memory.revised", "memory", "memoryId", json!({"memoryId": "mem-0002", "content": "Revised after the backup.", "evidenceCount": 4})),
            // A later, further position the reader gives up by restoring.
            ("book.sessionRecorded", "book", "bookId", json!({"bookId": TALES, "ms": 60_000,
                "startedAt": read_at - 60_000, "endedAt": read_at, "localDay": &read_iso[..10],
                "localHour": read_iso[11..13].parse::<i64>().unwrap(),
                "progress": {"locator": "txt:4:4", "currentLocation": 4, "totalLocations": 4, "progressPercent": 1.0,
                    "status": "reading", "observedAt": read_at}})),
            // The backup knows nothing of these: they stay.
            ("highlight.created", "highlight", "highlightId", json!({"highlightId": "hl-0100", "bookId": TALES,
                "anchor": "txt:1:4", "text": "made after the backup", "color": "pink"})),
            ("memory.promoted", "memory", "memoryId", json!({"memoryId": "mem-0100", "kind": "fact", "scope": "user",
                "content": "Learned after the backup.", "importance": 0.4})),
            ("collection.created", "collection", "collectionId", json!({"collectionId": "c0110000-0000-4000-8000-000000000100", "name": "Made after the backup"})),
        ],
    );

    // ── The restore: open, plan, take the backup's side everywhere, apply ──
    let staging_dir = out.join("staging");
    std::fs::create_dir_all(&staging_dir).unwrap();
    let staging = BackupStaging::fixture(&staging_dir);
    let tasks = BackupTasks::default();
    let id = uuid::Uuid::new_v4().to_string();
    open_source(
        tasks.begin("main", &id).unwrap(),
        id.clone(),
        &fixture.join("backup.age"),
        SecretString::from(PASSWORD.to_owned()),
        &staging,
        |_| Ok(()),
    )
    .unwrap();
    build_plan(
        &tasks,
        "main",
        id.clone(),
        &mut conn,
        PlanRoots {
            data_dir: &library,
            bundled: crate::plugins::BundledPrograms::fixture(&library),
            staging: &staging,
        },
        |_| Ok(()),
    )
    .unwrap();
    let request = tasks
        .with_plan("main", &id, |plan, lease| {
            let mut revision = None;
            for table in plan.rows().tables.keys() {
                let mut after = 0;
                loop {
                    let page = plan.rows().page(table, after, 100)?;
                    let current = revision.get_or_insert(page.decision_revision.clone()).clone();
                    let edits: Vec<Value> = page
                        .entries
                        .iter()
                        .filter(|row| row.selectable)
                        .map(|row| json!({"table": table, "entryId": row.entry_id, "choice": "source"}))
                        .collect();
                    if !edits.is_empty() {
                        let request = json!({"expectedRevision": current, "edits": edits});
                        revision = Some(
                            plan.choose_rows(serde_json::from_value(request).unwrap(), || lease.check())?
                                .revision,
                        );
                    }
                    match page.next_after {
                        Some(next) => after = next,
                        None => break,
                    }
                }
            }
            let review = |kind: &str| {
                let query = serde_json::from_value(json!({"kind": kind, "after": null, "limit": 100}));
                let page = plan.review_page(query.unwrap(), || lease.check()).unwrap();
                let page = serde_json::to_value(page).unwrap();
                assert!(page["nextAfter"].is_null(), "{kind}: one page is enough");
                page["entries"].as_array().unwrap().clone()
            };
            let files: Map<String, Value> = review("files")
                .into_iter()
                .filter(|f| f["policy"] == "blob" && !f["source"].is_null() && f["kind"] != "same")
                .map(|f| (f["path"].as_str().unwrap().to_owned(), json!("source")))
                .collect();
            let programs: Map<String, Value> = review("programs")
                .into_iter()
                .map(|p| (p["id"].as_str().unwrap().to_owned(), json!({"program": null, "data": "source"})))
                .collect();
            Ok(json!({"rowRevision": revision.unwrap(), "files": files, "programs": programs,
                "programResults": {}, "credentials": {}}))
        })
        .unwrap();
    let receipt = execute_plan(
        &tasks,
        "main",
        id,
        &mut conn,
        &library,
        serde_json::from_value(request).unwrap(),
        |_| Ok(()),
    )
    .unwrap();
    assert!(!receipt.restored.cleanup_pending);
    let restored = projections(&mut conn);

    // ── And the library is used again ──────────────────────────────────────
    writer.commit(
        &mut conn,
        &[
            ("highlight.recolored", "highlight", "highlightId", json!({"highlightId": "hl-0001", "color": "green"})),
            ("book.starred", "book", "bookId", json!({"bookId": RIVER, "starred": true})),
        ],
    );
    let after = projections(&mut conn);
    // What this release's own replay of the log makes of it.
    {
        let tx = conn.transaction().unwrap();
        events::replay_into(&tx).unwrap();
        tx.rollback().unwrap();
    }

    let ids = |sql: &str| -> BTreeSet<String> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
    let manifest = json!({
        "tag": std::env::var("RA_UPGRADE_TAG").unwrap(),
        "commit": std::env::var("RA_UPGRADE_COMMIT").unwrap(),
        "schemaVersion": storage::SCHEMA_VERSION,
        "restoreId": receipt.restored.restore_id,
        "restoredRows": receipt.restored.domain_rows,
        "chunks": count("SELECT count(*) FROM domain_events WHERE type = 'backup.restoreChunk'"),
        "eventCount": count("SELECT count(*) FROM domain_events"),
        "books": ids("SELECT id FROM books"),
        "projectionsAtRestore": restored,
        "projections": after,
    });
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
    conn.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get::<_, String>(0))
        .unwrap();
    std::fs::write(
        out.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap() + "\n",
    )
    .unwrap();
}
