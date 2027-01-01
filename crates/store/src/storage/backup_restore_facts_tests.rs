//! `backup.restoreChunk` / `backup.restored`: how v0.6.3–v0.6.10 recorded a
//! full-backup restore. No later release writes them, but they stay in every
//! log that holds one, so they still replay on a rebuild and still arrive by
//! sync, and must mean what they meant to the release that wrote them.
//!
//! The real thing is `tests/upgrade/fixtures/v0.6.5/restored/`: a library in
//! which v0.6.5 restored a backup with its own code (`generate.sh v0.6.5
//! --restored`), and the projections that release had afterwards. Cases that
//! need a log no healthy release wrote are built by `Restore`, which records
//! rows the way the releases' writer did (`backup_restore_events.rs` at those
//! tags): one JSON `RowPatch` per line, deletions before insertions, the
//! stream cut into 16 KiB chunks wherever a chunk fills up, and a manifest with
//! the count and SHA-256 of the whole stream.
use super::apply::backup_restore::{columns, Cell, RowPatch, CHUNK_BYTES};
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::collections::BTreeMap;

const RESTORE: &str = "0d6f1f5a-3f0c-4a55-9b1e-6a8f0b6f2f01";
const OTHER_RESTORE: &str = "0d6f1f5a-3f0c-4a55-9b1e-6a8f0b6f2f02";

// ─── The released restore ────────────────────────────────────────────────────

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/upgrade/fixtures/v0.6.5/restored")
}

fn fixture_manifest() -> Value {
    serde_json::from_slice(&std::fs::read(fixture_dir().join("manifest.json")).unwrap()).unwrap()
}

/// The restored library, opened by this build as the app does.
fn upgraded_fixture() -> (tempfile::TempDir, StoreLock, Connection) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::copy(
        fixture_dir().join("read-aware.db"),
        dir.path().join("read-aware.db"),
    )
    .unwrap();
    let lock = StoreLock::acquire(dir.path(), Wait::Fail).unwrap();
    let conn = init_db(dir.path(), &lock, Wait::Fail).unwrap();
    (dir, lock, conn)
}

fn fixture_log() -> Vec<EventRow> {
    let (_dir, _lock, conn) = upgraded_fixture();
    all_events(&conn)
}

/// Rows of every table the release compared with a replay, reduced to the
/// columns it had: what this build must still read from the same log.
fn in_the_release_columns(conn: &mut Connection, release: &Value) -> Value {
    let live = projection_snapshots(conn);
    let mut tables = serde_json::Map::new();
    for (table, rows) in release.as_object().unwrap() {
        let mut mine: Vec<Value> = Vec::new();
        for (row, count) in &live[table.as_str()] {
            let mut row: Value = serde_json::from_str(row).unwrap();
            if let Some(shape) = rows.as_array().unwrap().first() {
                row.as_object_mut()
                    .unwrap()
                    .retain(|column, _| shape.get(column).is_some());
            }
            mine.extend(std::iter::repeat_n(row, *count as usize));
        }
        tables.insert(table.clone(), Value::Array(sorted(mine)));
    }
    Value::Object(tables)
}

fn sorted(mut rows: Vec<Value>) -> Vec<Value> {
    rows.sort_by_key(Value::to_string);
    rows
}

fn expected(manifest: &Value, state: &str) -> Value {
    let tables = manifest[state].as_object().unwrap();
    tables
        .iter()
        // Context bundles left with v89; the fixture's library held none.
        .filter(|(table, _)| !table.starts_with("context_bundle"))
        .map(|(table, rows)| {
            let rows = sorted(rows.as_array().unwrap().clone());
            (table.clone(), Value::Array(rows))
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}

/// A mismatch names the table instead of printing the library.
fn assert_tables(actual: &Value, expected: &Value, what: &str) {
    for (table, rows) in expected.as_object().unwrap() {
        pretty_eq(&actual[table], rows, &format!("{what}: {table}"));
    }
}

fn pretty_eq(actual: &Value, expected: &Value, what: &str) {
    assert!(
        actual == expected,
        "{what}\n   expected {expected:#}\n   got {actual:#}"
    );
}

fn verify_consistent(conn: Connection) {
    let db = Db::new(conn);
    let report = verify_inner(&db).unwrap();
    assert!(report.consistent, "{:#?}", report.drift);
}

#[test]
fn a_library_that_restored_a_backup_upgrades_to_what_its_release_showed() {
    let manifest = fixture_manifest();
    assert!(manifest["chunks"].as_i64().unwrap() > 1);
    let (dir, _lock, mut conn) = upgraded_fixture();
    // The boot step after `init_db`: whatever an upgrade left to a replay.
    super::super::events::finalize_staged_events_inner(&mut conn, dir.path()).unwrap();
    assert_eq!(
        all_events(&conn).len() as i64,
        manifest["eventCount"].as_i64().unwrap()
    );
    let mine = in_the_release_columns(&mut conn, &expected(&manifest, "projections"));
    assert_tables(&mine, &expected(&manifest, "projections"), "upgraded");
    verify_consistent(conn);
}

#[test]
fn a_released_restore_replays_to_the_projections_its_release_had() {
    let manifest = fixture_manifest();
    let log = fixture_log();

    // Pulled whole by a device that never saw the library.
    let mut fresh = migrated_conn();
    let report = apply_remote_events_inner(&mut fresh, &log).unwrap();
    assert_eq!((report.appended, report.dormant), (log.len(), 0));
    let mine = in_the_release_columns(&mut fresh, &expected(&manifest, "projections"));
    assert_tables(&mine, &expected(&manifest, "projections"), "pulled");

    // At the restore itself, before the edits that followed it.
    let restored = log
        .iter()
        .position(|e| e.event_type == "backup.restored")
        .unwrap();
    let mut until = migrated_conn();
    apply_remote_events_inner(&mut until, &log[..=restored]).unwrap();
    let mine = in_the_release_columns(&mut until, &expected(&manifest, "projectionsAtRestore"));
    assert_tables(
        &mine,
        &expected(&manifest, "projectionsAtRestore"),
        "at the restore",
    );

    // A rebuild from the log changes nothing.
    let live = projection_snapshots(&mut fresh);
    let rebuilt = rebuild_projections_inner(&mut fresh).unwrap();
    assert_eq!(
        (rebuilt.events_replayed, rebuilt.events_dormant),
        (log.len(), 0)
    );
    assert_eq!(projection_snapshots(&mut fresh), live);
}

#[test]
fn the_recorded_rows_reencode_byte_for_byte() {
    // `Restore` below writes with these types: what they write is what the
    // release wrote.
    let mut stream = Vec::new();
    for event in fixture_log()
        .iter()
        .filter(|e| e.event_type == "backup.restoreChunk")
    {
        stream.extend(
            STANDARD
                .decode(event.payload["data"].as_str().unwrap())
                .unwrap(),
        );
    }
    let lines: Vec<&[u8]> = stream
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .collect();
    assert!(lines.len() > 100);
    for line in lines {
        let patch: RowPatch = serde_json::from_slice(line).unwrap();
        assert_eq!(serde_json::to_vec(&patch).unwrap(), line);
    }
}

// ─── Restores built the way the releases wrote them ──────────────────────────

/// What a release appended for a restore: the rows it replaced and the rows it
/// put there, as the bytes its chunks carry.
#[derive(Default)]
struct Restore {
    stream: Vec<u8>,
}

impl Restore {
    /// The releases' `reconcile`: every row the library held is deleted by its
    /// key, then every row it should hold is inserted, whole.
    fn reconciling(target: &Connection, desired: &Connection) -> Self {
        let mut restore = Restore::default();
        let inserted = apply::DERIVED_TABLES.iter().rev();
        let passes = apply::DERIVED_TABLES
            .iter()
            .map(|table| (table, true))
            .chain(inserted.map(|table| (table, false)));
        for (table, delete) in passes {
            let spec = spec_of(table);
            let conn = if delete { target } else { desired };
            let columns = columns(conn, spec, delete).unwrap();
            let sql = format!(
                "SELECT {} FROM {table} WHERE {}",
                columns.join(","),
                spec.domain_rows.unwrap_or("1")
            );
            let mut statement = conn.prepare(&sql).unwrap();
            let mut rows = statement.query([]).unwrap();
            while let Some(row) = rows.next().unwrap() {
                let values = (0..columns.len())
                    .map(|i| Cell::from_ref(row.get_ref(i).unwrap()))
                    .collect();
                restore.push(&RowPatch {
                    table: (*table).into(),
                    columns: columns.clone(),
                    values,
                    delete,
                });
            }
        }
        restore
    }

    fn push(&mut self, patch: &RowPatch) {
        serde_json::to_writer(&mut self.stream, patch).unwrap();
        self.stream.push(b'\n');
    }

    fn with(mut self, table: &str, delete: bool, row: Vec<(&str, Cell)>) -> Self {
        let (columns, values) = row.into_iter().map(|(c, v)| (c.to_string(), v)).unzip();
        self.push(&RowPatch {
            table: table.into(),
            columns,
            values,
            delete,
        });
        self
    }

    /// The restore's events: its chunks at `wall` with consecutive counters,
    /// then the manifest right after them.
    fn events(&self, id: &str, device: &str, wall: i64) -> Vec<EventRow> {
        let mut events: Vec<EventRow> = self
            .stream
            .chunks(CHUNK_BYTES)
            .enumerate()
            .map(|(index, bytes)| {
                let payload = json!({
                    "restoreId": id, "index": index, "data": STANDARD.encode(bytes),
                });
                fact(id, device, wall, index, "backup.restoreChunk", payload)
            })
            .collect();
        let payload = json!({
            "restoreId": id, "format": 1, "chunks": events.len(),
            "sha256": sha256(&self.stream),
        });
        events.push(fact(
            id,
            device,
            wall,
            events.len(),
            "backup.restored",
            payload,
        ));
        events
    }
}

fn fact(
    id: &str,
    device: &str,
    wall: i64,
    position: usize,
    kind: &str,
    payload: Value,
) -> EventRow {
    EventRow {
        id: format!("{device}-{id}-{position}"),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms: wall,
            counter: position as i64 + 1,
            device_id: device.into(),
        },
        schema_version: Some(1),
        aggregate_type: Some("backup".into()),
        aggregate_id: Some(id.into()),
        actor_id: Some("local".into()),
        origin: Some("user".into()),
        created_at: None,
        payload,
    }
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

fn spec_of(table: &str) -> &'static apply::DiffSpec {
    apply::DIFF_SPECS
        .iter()
        .find(|spec| spec.table == table)
        .unwrap()
}

fn text(value: &str) -> Cell {
    Cell::Text(STANDARD.encode(value))
}

fn int(value: i64) -> Cell {
    Cell::Integer(value.to_string())
}

fn real(value: f64) -> Cell {
    Cell::Real(format!("{:016x}", value.to_bits()))
}

fn collection_row(id: &str, name: &str) -> Vec<(&'static str, Cell)> {
    vec![
        ("id", text(id)),
        ("name", text(name)),
        ("created_at", text("2026-08-01T00:00:00.000Z")),
    ]
}

fn memory_event(device: &str, id: &str, wall: i64, memory: &str, content: &str) -> EventRow {
    let payload = json!({
        "memoryId": memory, "scope": "global", "kind": "fact",
        "content": content, "importance": 0.5,
    });
    ev_on(device, id, wall, "memory.promoted", payload)
}

fn collection_event(device: &str, id: &str, wall: i64, key: &str, name: &str) -> EventRow {
    let payload = json!({ "collectionId": key, "name": name });
    ev_on(device, id, wall, "collection.created", payload)
}

fn store_of(events: &[EventRow]) -> Connection {
    let mut conn = migrated_conn();
    apply_remote_events_inner(&mut conn, events).unwrap();
    conn
}

fn titles(conn: &Connection) -> BTreeMap<String, String> {
    book_titles(conn).into_iter().collect()
}

/// Two devices' history around a restore on device A: what A had, what it
/// restored (several chunks), what each wrote before, among and after them.
fn history_around_a_restore() -> Vec<EventRow> {
    let before = vec![
        imported("a1", 1_000, "dune", "Dune, as it was edited"),
        imported("a2", 1_100, "gone", "Imported after the backup"),
        memory_event("device-a", "a3", 1_200, "m1", "after the backup"),
        ev_on(
            "device-b",
            "b1",
            1_300,
            "book.imported",
            imported("x", 0, "peer", "Unseen by A").payload,
        ),
    ];
    let long = "恢复的记忆 ".repeat(4_000);
    let backup = store_of(&[
        imported("s1", 100, "dune", "Dune, in the backup"),
        memory_event("device-a", "s2", 200, "m1", &long),
        memory_event("device-a", "s3", 300, "m2", "only in the backup"),
    ]);
    // A had not pulled B's import when it restored.
    let library = store_of(&before[..3]);
    let restore = Restore::reconciling(&library, &backup).events(RESTORE, "device-a", 2_000);
    assert!(restore.len() > 4, "{} events", restore.len());
    let among = |counter: i64, id: &str, kind: &str, payload: Value| EventRow {
        hlc: Hlc {
            wall_ms: 2_000,
            counter,
            device_id: "device-b".into(),
        },
        ..ev(id, 2_000, kind, payload)
    };
    let mut events = before;
    events.extend(restore);
    events.extend([
        // Sorts among the chunks, before the restore takes effect: it wins.
        among(
            2,
            "b2",
            "book.metadataEdited",
            json!({ "bookId": "dune", "title": "Lost to the restore" }),
        ),
        // A row the restore never knew.
        among(
            3,
            "b3",
            "collection.created",
            json!({ "collectionId": "c1", "name": "Made meanwhile" }),
        ),
        // After it: the last word again.
        ev_on(
            "device-b",
            "b4",
            2_500,
            "book.starred",
            json!({ "bookId": "dune", "starred": true }),
        ),
        memory_event("device-a", "a4", 2_600, "m3", "after the restore"),
    ]);
    events.sort_by_key(|e| (e.hlc.wall_ms, e.hlc.counter, e.hlc.device_id.clone()));
    events
}

fn assert_history(conn: &mut Connection, expected: &impl PartialEq<Snapshot>, order: &str) {
    assert_eq!(
        scalar::<i64>(conn, "SELECT COUNT(*) FROM dormant_events"),
        0,
        "{order}"
    );
    assert!(*expected == projection_snapshots(conn), "{order}");
}

type Snapshot = BTreeMap<&'static str, BTreeMap<String, i64>>;

#[test]
fn a_restore_among_two_devices_edits_reads_the_same_in_every_arrival_order() {
    let log = history_around_a_restore();
    let mut whole = store_of(&log);
    let expected = projection_snapshots(&mut whole);
    assert_eq!(
        titles(&whole),
        BTreeMap::from([
            ("dune".into(), "Dune, in the backup".into()),
            ("peer".into(), "Unseen by A".into()),
        ])
    );
    let rows = |sql: &str| scalar::<String>(&whole, sql);
    assert_eq!(
        rows("SELECT group_concat(id) FROM (SELECT id FROM memories ORDER BY id)"),
        "m1,m2,m3"
    );
    assert_eq!(rows("SELECT name FROM collections"), "Made meanwhile");
    assert_eq!(
        scalar::<i64>(&whole, "SELECT starred FROM books WHERE id = 'dune'"),
        1
    );

    let mut reversed = log.clone();
    reversed.reverse();
    // The manifest before any chunk, the way a relay page can cut them.
    let mut manifest_first = log.clone();
    manifest_first.sort_by_key(|e| e.event_type != "backup.restored");
    // Every event of one device, then every event of the other.
    let mut by_device = log.clone();
    by_device.sort_by_key(|e| e.hlc.device_id.clone());
    let mut other_first = by_device.clone();
    other_first.sort_by_key(|e| std::cmp::Reverse(e.hlc.device_id.clone()));
    let orders = [
        ("log order", &log),
        ("reversed", &reversed),
        ("manifest first", &manifest_first),
        ("a then b", &by_device),
        ("b then a", &other_first),
    ];
    for (name, order) in orders {
        for page in [1, 4] {
            let label = format!("{name}, {page} a page");
            let mut merged = migrated_conn();
            let mut staged = migrated_conn();
            for events in order.chunks(page) {
                apply_remote_events_inner(&mut merged, events).unwrap();
                stage_remote_events_inner(&mut staged, events).unwrap();
            }
            // The next pull's start: a restore whose chunks came after it wakes.
            finalize_staged_events_inner(&mut merged).unwrap();
            finalize_staged_events_inner(&mut staged).unwrap();
            assert_history(&mut merged, &expected, &label);
            assert_history(&mut staged, &expected, &format!("{label}, staged"));
            verify_consistent(merged);
        }
    }
}

#[test]
fn a_replay_from_a_checkpoint_cut_between_the_chunks_equals_one_from_the_start() {
    let log = history_around_a_restore();
    let expected = projection_snapshots(&mut store_of(&log));
    let restored = log
        .iter()
        .position(|e| e.event_type == "backup.restored")
        .unwrap();
    for cut in 1..=restored + 1 {
        let (mut conn, dir) = conn_with_dir();
        super::super::events::apply_remote_events_inner(&mut conn, &dir, &log[..cut], None)
            .unwrap();
        create_checkpoint(&mut conn, &dir, "local", None).unwrap();
        super::super::events::stage_remote_events_inner(&mut conn, &dir, &log[cut..], None)
            .unwrap();
        let replay = super::super::events::finalize_staged_events_inner(&mut conn, &dir)
            .unwrap()
            .unwrap();
        assert!(replay.checkpoint.is_some(), "cut at {cut}");
        assert_history(&mut conn, &expected, &format!("cut at {cut}"));
    }
}

#[test]
fn two_restores_whose_chunks_interleave_each_read_only_their_own() {
    let first = store_of(&[
        imported("s1", 100, "dune", "First backup"),
        memory_event("device-a", "s2", 200, "m1", &"一".repeat(20_000)),
    ]);
    let second = store_of(&[
        imported("s3", 100, "dune", "Second backup"),
        memory_event("device-b", "s4", 200, "m2", &"二".repeat(20_000)),
    ]);
    let empty = migrated_conn();
    // Two devices restored in the same millisecond, neither having pulled the
    // other: their stamps alternate, and the second manifest is the later.
    let mut log = Restore::reconciling(&empty, &first).events(RESTORE, "device-a", 2_000);
    log.extend(Restore::reconciling(&empty, &second).events(OTHER_RESTORE, "device-b", 2_000));
    log.sort_by_key(|e| (e.hlc.wall_ms, e.hlc.counter, e.hlc.device_id.clone()));
    let kinds: Vec<&str> = log[log.len() - 2..]
        .iter()
        .map(|e| e.event_type.as_str())
        .collect();
    assert_eq!(kinds, ["backup.restored", "backup.restored"]);

    let mut whole = store_of(&log);
    assert_eq!(titles(&whole)["dune"], "Second backup");
    assert_eq!(scalar::<i64>(&whole, "SELECT COUNT(*) FROM memories"), 2);
    let expected = projection_snapshots(&mut whole);
    let mut apart = migrated_conn();
    for device in ["device-b", "device-a"] {
        let own: Vec<EventRow> = log
            .iter()
            .filter(|e| e.hlc.device_id == device)
            .cloned()
            .collect();
        apply_remote_events_inner(&mut apart, &own).unwrap();
    }
    assert_history(&mut apart, &expected, "one device at a time");
}

#[test]
fn a_restore_waits_for_its_last_chunk_whatever_else_is_waiting() {
    let backup = |title: &str| {
        let desired = store_of(&[imported("s1", 100, "dune", title)]);
        Restore::reconciling(&migrated_conn(), &desired)
    };
    let lost = backup("Never whole").events(RESTORE, "device-a", 2_000);
    let late = backup("Whole in the end").events(OTHER_RESTORE, "device-b", 3_000);
    let mut conn = store_of(&[lost.last().unwrap().clone(), late.last().unwrap().clone()]);
    let dormant = |conn: &Connection| scalar::<i64>(conn, "SELECT COUNT(*) FROM dormant_events");
    assert_eq!(dormant(&conn), 2);
    // Nothing to do yet: asking again does not replay.
    assert!(finalize_staged_events_inner(&mut conn).unwrap().is_none());

    apply_remote_events_inner(&mut conn, &late[..late.len() - 1]).unwrap();
    let replay = finalize_staged_events_inner(&mut conn).unwrap().unwrap();
    assert_eq!(replay.events_dormant, 1);
    assert_eq!(titles(&conn)["dune"], "Whole in the end");
    assert_eq!(
        scalar::<String>(&conn, "SELECT event_id FROM dormant_events"),
        lost.last().unwrap().id
    );
}

#[test]
fn redelivered_restore_events_change_nothing() {
    let log = history_around_a_restore();
    let mut conn = store_of(&log);
    let live = projection_snapshots(&mut conn);
    let again = apply_remote_events_inner(&mut conn, &log).unwrap();
    assert_eq!(
        (again.appended, again.applied, again.replayed),
        (0, 0, false)
    );
    assert!(live == projection_snapshots(&mut conn));
}

// ─── Restores that are not whole ─────────────────────────────────────────────

type DamageLog = Box<dyn Fn(&mut Vec<EventRow>)>;
type DamageEvent = Box<dyn Fn(&mut EventRow)>;

/// A library and a restore over it of four chunks, whose first rows are valid:
/// a refusal that comes late must take them back.
fn library_and_restore() -> (Vec<EventRow>, Vec<EventRow>) {
    let library = vec![
        imported("a1", 1_000, "dune", "Dune"),
        collection_event("device-a", "a2", 1_100, "c1", "Shelf"),
    ];
    let desired = store_of(&[
        imported("s1", 100, "dune", "Restored"),
        memory_event("device-a", "s2", 200, "m1", &"x".repeat(3 * CHUNK_BYTES)),
    ]);
    let events =
        Restore::reconciling(&store_of(&library), &desired).events(RESTORE, "device-a", 2_000);
    assert!(events.len() > 4);
    (library, events)
}

/// `restore` over `library` has no effect: a merge keeps it in the log and
/// waits, and this build does not write it itself.
fn assert_refused(library: &[EventRow], restore: &[EventRow], why: &str) {
    let mut conn = store_of(library);
    let live = projection_snapshots(&mut conn);
    let report = apply_remote_events_inner(&mut conn, restore).unwrap();
    assert_eq!(report.appended, restore.len(), "{why}");
    assert_eq!(report.applied, 0, "{why}");
    let waiting = "SELECT COUNT(*) FROM dormant_events
                    WHERE event_type = 'backup.restored' AND reason = 'unsupported'";
    assert_eq!(scalar::<i64>(&conn, waiting), 1, "{why}");
    assert!(
        live == projection_snapshots(&mut conn),
        "{why}: something was applied"
    );
    let rebuilt = rebuild_projections_inner(&mut conn).unwrap();
    assert_eq!(rebuilt.events_dormant, report.dormant, "{why}");
    assert!(
        live == projection_snapshots(&mut conn),
        "{why}: a rebuild differs"
    );

    let mut local = store_of(library);
    let error = commit_events_inner(&mut local, restore).unwrap_err();
    assert_eq!(error.code, "backup/invalid-archive", "{why}");
    assert_eq!(
        all_events(&local).len(),
        library.len(),
        "{why}: a refused fact was logged"
    );
}

#[test]
fn a_restore_that_is_not_whole_applies_nothing() {
    let (library, whole) = library_and_restore();
    let last = whole.len() - 1;
    let applied = {
        let mut conn = store_of(&library);
        apply_remote_events_inner(&mut conn, &whole).unwrap();
        titles(&conn)
    };
    assert_eq!(applied["dune"], "Restored", "the untouched one applies");

    let set = move |at: usize, key: &'static str, value: Value| -> DamageLog {
        Box::new(move |events| events[at].payload[key] = value.clone())
    };
    let damages: Vec<(&str, DamageLog)> = vec![
        (
            "the first chunk is missing",
            Box::new(|e| drop(e.remove(0))),
        ),
        ("a middle chunk is missing", Box::new(|e| drop(e.remove(1)))),
        (
            "the last chunk is missing",
            Box::new(move |e| drop(e.remove(last - 1))),
        ),
        (
            "every chunk is missing",
            Box::new(move |e| drop(e.drain(..last))),
        ),
        (
            "a chunk is there twice",
            Box::new(move |e| {
                let mut twice = e[1].clone();
                twice.id = "again".into();
                twice.hlc.device_id = "device-b".into();
                e.insert(2, twice);
            }),
        ),
        (
            "two chunks changed places",
            Box::new(|e| {
                let (one, two) = (e[1].payload.clone(), e[2].payload.clone());
                e[1].payload = two;
                e[2].payload = one;
            }),
        ),
        (
            "a chunk comes after the manifest",
            Box::new(move |e| e[last - 1].hlc.wall_ms = 2_001),
        ),
        (
            "one byte differs",
            Box::new(|e| {
                let mut bytes = STANDARD
                    .decode(e[2].payload["data"].as_str().unwrap())
                    .unwrap();
                // Inside the long run of one base64 letter: every row still parses.
                let middle = bytes.len() / 2;
                assert_eq!(bytes[middle..middle + 4], bytes[middle + 4..middle + 8]);
                bytes[middle] = b'A';
                e[2].payload["data"] = STANDARD.encode(bytes).into();
            }),
        ),
        (
            "a digest of something else",
            set(last, "sha256", sha256(b"else").into()),
        ),
        (
            "fewer chunks than sent",
            set(last, "chunks", (last - 1).into()),
        ),
        (
            "more chunks than sent",
            set(last, "chunks", (last + 1).into()),
        ),
        ("another format", set(last, "format", 2.into())),
        ("a manifest that says more", set(last, "note", "x".into())),
    ];
    for (why, damage) in damages {
        let mut events = whole.clone();
        damage(&mut events);
        assert_refused(&library, &events, why);
    }
}

#[test]
fn a_chunk_that_cannot_be_read_waits_with_its_restore() {
    let (library, whole) = library_and_restore();
    let set = |key: &'static str, value: Value| -> DamageEvent {
        Box::new(move |event| event.payload[key] = value.clone())
    };
    let damages: Vec<(&str, DamageEvent)> = vec![
        ("not base64", set("data", "!!!!".into())),
        ("empty", set("data", "".into())),
        (
            "one byte too long",
            set("data", STANDARD.encode(vec![b'x'; CHUNK_BYTES + 1]).into()),
        ),
        (
            "far too long",
            set("data", STANDARD.encode(vec![b'x'; 2 * CHUNK_BYTES]).into()),
        ),
        ("a negative index", set("index", (-1).into())),
        ("an unknown field", set("more", 1.into())),
        (
            "the id of another restore",
            set("restoreId", OTHER_RESTORE.into()),
        ),
        (
            "a later event schema",
            Box::new(|e| e.schema_version = Some(2)),
        ),
        (
            "another aggregate",
            Box::new(|e| e.aggregate_type = Some("book".into())),
        ),
        (
            "no aggregate",
            Box::new(|e| {
                e.aggregate_type = None;
                e.aggregate_id = None;
            }),
        ),
    ];
    for (why, damage) in damages {
        let mut events = whole.clone();
        damage(&mut events[1]);
        assert_refused(&library, &events, why);
        let mut conn = store_of(&library);
        let alone = apply_remote_events_inner(&mut conn, &events[1..2]).unwrap();
        assert_eq!((alone.applied, alone.dormant), (0, 1), "{why}");
    }
    // Neither does a restore named by anything but a UUID.
    let mut named: Vec<EventRow> = whole.clone();
    for event in &mut named {
        event.aggregate_id = Some("restore-1".into());
        event.payload["restoreId"] = "restore-1".into();
    }
    assert_refused(&library, &named, "an id that is no UUID");
    // A whole chunk that fills its size is what every one but the last is.
    let sizes: Vec<usize> = whole[..whole.len() - 1]
        .iter()
        .map(|e| {
            STANDARD
                .decode(e.payload["data"].as_str().unwrap())
                .unwrap()
                .len()
        })
        .collect();
    assert!(sizes[..sizes.len() - 1]
        .iter()
        .all(|size| *size == CHUNK_BYTES));
}

// ─── Rows a restore may write ────────────────────────────────────────────────

#[test]
fn a_restore_writes_only_whole_rows_of_the_projections() {
    let library = [imported("a1", 1_000, "dune", "Dune")];
    let valid = || Restore::default().with("collections", false, collection_row("c1", "Shelf"));
    {
        let mut conn = store_of(&library);
        apply_remote_events_inner(&mut conn, &valid().events(RESTORE, "device-a", 2_000)).unwrap();
        assert_eq!(
            scalar::<String>(&conn, "SELECT name FROM collections"),
            "Shelf"
        );
    }
    let without = |column: &str| {
        let mut row = collection_row("c2", "Other");
        row.retain(|(name, _)| *name != column);
        row
    };
    let also = |column: &'static str, cell: Cell| {
        let mut row = collection_row("c2", "Other");
        row.push((column, cell));
        row
    };
    let with_id = |cell: Cell| {
        let mut row = collection_row("c2", "Other");
        row[0].1 = cell;
        row
    };
    let message = |extra: Option<(&'static str, Cell)>| {
        let mut row = vec![
            ("id", text("t1")),
            ("conversation_id", text("book:dune")),
            ("role", text("user")),
            ("content", text("Why?")),
            ("created_at", text("2026-08-01T00:00:00.000Z")),
        ];
        row.extend(extra);
        row
    };
    type Row = Vec<(&'static str, Cell)>;
    let refused: Vec<(&str, &str, bool, Row)> = vec![
        (
            "a table of settings",
            "app_kv",
            false,
            vec![("key", text("k")), ("value_json", text("1"))],
        ),
        (
            "the log itself",
            "domain_events",
            true,
            vec![("id", text("a1"))],
        ),
        (
            "a name that is no table",
            "collections; --",
            false,
            collection_row("c2", "Other"),
        ),
        ("no columns", "collections", false, vec![]),
        ("no key", "collections", false, without("id")),
        ("a null key", "collections", false, with_id(Cell::Null)),
        (
            "an unknown column",
            "collections",
            false,
            also("color", text("red")),
        ),
        (
            "a column twice",
            "collections",
            false,
            also("name", text("Again")),
        ),
        (
            "a value that is no integer",
            "collections",
            false,
            also("last_opened_at", Cell::Integer("1.5".into())),
        ),
        (
            "text that is not base64",
            "collections",
            false,
            with_id(Cell::Text("é".into())),
        ),
        (
            "a blob that is not base64",
            "collections",
            false,
            with_id(Cell::Blob("é".into())),
        ),
        (
            "a real that is not hexadecimal",
            "collections",
            false,
            with_id(Cell::Real("0.5".into())),
        ),
        (
            "a real that is no number",
            "collections",
            false,
            with_id(real(f64::NAN)),
        ),
        (
            "a deletion by more than the key",
            "collections",
            true,
            vec![("id", text("c1")), ("name", text("Shelf"))],
        ),
        (
            "a deletion by half a key",
            "book_tags",
            true,
            vec![("book_id", text("dune"))],
        ),
        (
            "this device's rendered answer",
            "ai_messages",
            false,
            message(Some(("parts_json", text("[]")))),
        ),
        (
            "this device's display order",
            "ai_messages",
            false,
            message(Some(("seq", int(3)))),
        ),
        (
            "a conversation without its time",
            "ai_conversations",
            false,
            vec![("id", text("book:dune"))],
        ),
        ("a value the schema refuses", "collections", false, {
            let mut row = collection_row("c2", "");
            row[1].1 = Cell::Null;
            row
        }),
    ];
    for (why, table, delete, row) in refused {
        let events = valid()
            .with(table, delete, row)
            .events(RESTORE, "device-a", 2_000);
        let mut conn = store_of(&library);
        let live = projection_snapshots(&mut conn);
        let report = apply_remote_events_inner(&mut conn, &events).unwrap();
        assert_eq!((report.applied, report.dormant), (0, 1), "{why}");
        assert!(
            live == projection_snapshots(&mut conn),
            "{why}: something was applied"
        );
        let mut local = store_of(&library);
        assert!(commit_events_inner(&mut local, &events).is_err(), "{why}");
    }
}

#[test]
fn lines_that_are_not_rows_refuse_the_restore() {
    let library = [imported("a1", 1_000, "dune", "Dune")];
    let row = |json: Value| {
        let mut line = serde_json::to_vec(&json).unwrap();
        line.push(b'\n');
        line
    };
    let key = json!({ "type": "text", "value": STANDARD.encode("c2") });
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("a line cut short", b"{\"table\":\"collections\"".to_vec()),
        ("a line that is not JSON", b"DROP TABLE books;\n".to_vec()),
        ("an empty line", b"\n".to_vec()),
        (
            "fewer values than columns",
            row(json!({
                "table": "collections", "columns": ["id"], "values": [], "delete": true,
            })),
        ),
        (
            "more values than columns",
            row(json!({
                "table": "collections", "columns": ["id"], "values": [key, key], "delete": true,
            })),
        ),
        (
            "a field this format does not have",
            row(json!({
                "table": "collections", "columns": ["id"], "values": [key], "delete": true, "sql": "1",
            })),
        ),
        (
            "a value type this format does not have",
            row(json!({
                "table": "collections", "columns": ["id"], "delete": true,
                "values": [{ "type": "json", "value": "1" }],
            })),
        ),
    ];
    for (why, line) in cases {
        let mut restore =
            Restore::default().with("collections", false, collection_row("c1", "Shelf"));
        restore.stream.extend(line);
        assert_refused(&library, &restore.events(RESTORE, "device-a", 2_000), why);
    }
    // The last row needs its line end too.
    let mut open = Restore::default().with("collections", false, collection_row("c1", "Shelf"));
    open.stream.pop();
    assert_refused(
        &library,
        &open.events(RESTORE, "device-a", 2_000),
        "no last line end",
    );
    // No rows at all is a restore of an empty library into an empty one, but
    // the releases always sent at least one chunk; an empty stream still reads.
    let empty = Restore::default().events(RESTORE, "device-a", 2_000);
    let mut conn = store_of(&library);
    assert_eq!(
        apply_remote_events_inner(&mut conn, &empty)
            .unwrap()
            .dormant,
        0
    );
    assert_eq!(titles(&conn).len(), 1);
}

#[test]
fn every_kind_of_value_comes_back_exactly() {
    let mut conn = migrated_conn();
    let large = 9_007_199_254_740_993_i64; // 2^53 + 1: no f64 holds it.
    let importance = 0.1 + 0.2;
    let events = Restore::default()
        .with(
            "memories",
            false,
            vec![
                ("id", text("m1")),
                ("scope", text("global")),
                ("kind", text("fact")),
                ("content", text("Likes\0  quiet\n名")),
                ("importance", real(importance)),
                ("evidence_count", int(large)),
                ("created_at", Cell::Blob(STANDARD.encode(b"\0\xff\x10"))),
                ("updated_at", text("")),
            ],
        )
        .with("collections", false, {
            let mut row = collection_row("c1", "");
            // Half a character: SQLite holds it, and so did those libraries.
            row[1].1 = Cell::Text(STANDARD.encode(b"\"'\xe6\x81"));
            row.push(("last_opened_at", Cell::Null));
            row
        })
        .events(RESTORE, "device-a", 2_000);
    let report = apply_remote_events_inner(&mut conn, &events).unwrap();
    assert_eq!(report.dormant, 0);
    let stored = "SELECT evidence_count || '|' || typeof(evidence_count)
                      || '|' || typeof(created_at) || '|' || hex(created_at)
                      || '|' || typeof(content) || '|' || hex(content)
                    FROM memories";
    let content: String = "Likes\0  quiet\n名"
        .bytes()
        .map(|b| format!("{b:02X}"))
        .collect();
    assert_eq!(
        scalar::<String>(&conn, stored),
        format!("{large}|integer|blob|00FF10|text|{content}")
    );
    assert_eq!(
        scalar::<f64>(&conn, "SELECT importance FROM memories").to_bits(),
        importance.to_bits()
    );
    assert_eq!(
        scalar::<String>(&conn, "SELECT typeof(name) || hex(name) FROM collections"),
        "text2227E681"
    );
    // Columns added since are filled in as they are for any other write.
    assert_eq!(
        scalar::<Option<String>>(&conn, "SELECT content_key FROM memories"),
        Some(super::super::memories::memory_content_key(
            "Likes\0  quiet\n名"
        ))
    );
    // What a restore of that library would record is the same again.
    let recorded = |conn: &Connection| Restore::reconciling(&migrated_conn(), conn).stream;
    let mut copy = migrated_conn();
    let restore = Restore::reconciling(&copy, &conn).events(RESTORE, "device-a", 2_000);
    apply_remote_events_inner(&mut copy, &restore).unwrap();
    assert_eq!(recorded(&copy), recorded(&conn));
}

#[test]
fn one_row_may_span_hundreds_of_chunks() {
    let name = "page ".repeat(600 * 1024);
    let events = Restore::default()
        .with("collections", false, collection_row("c1", &name))
        .with("collections", false, collection_row("c2", "After it"))
        .events(RESTORE, "device-a", 2_000);
    assert!(events.len() > 200, "{} events", events.len());
    let conn = store_of(&events);
    assert!(scalar::<String>(&conn, "SELECT name FROM collections WHERE id = 'c1'") == name);
    assert_eq!(
        scalar::<String>(&conn, "SELECT name FROM collections WHERE id = 'c2'"),
        "After it"
    );
}

#[test]
fn a_restored_conversation_keeps_what_only_this_device_shows() {
    let at = |ms: i64| apply::iso_from_millis(ms);
    let said = |id: &str, wall: i64, role: &str, seq: i64, content: &str| {
        let payload = json!({
            "messageId": id, "conversationId": "book:dune", "role": role,
            "seq": seq, "content": content, "createdAt": at(wall),
        });
        ev_on("device-a", id, wall, "aiMessage.appended", payload)
    };
    let log = [
        imported("a1", 1_000, "dune", "Dune"),
        said("q1", 1_100, "user", 4, "Why sand?"),
        said("r1", 1_200, "assistant", 5, "Because of the worms."),
    ];
    let mut here = store_of(&log);
    here.execute_batch(
        "UPDATE ai_messages SET parts_json = '[{\"type\":\"tool\"}]' WHERE id = 'r1';
         INSERT INTO ai_messages (id, conversation_id, role, seq, content, created_at, error)
              VALUES ('stub', 'book:dune', 'assistant', 6, '', '2099-01-01T00:00:00.000Z', 'ai/network');
         UPDATE ai_conversations SET updated_at = '2099-01-01T00:00:00.000Z';",
    )
    .unwrap();
    // Another device, still on an old release, restores a backup of the same.
    let library = store_of(&log);
    let events = Restore::reconciling(&library, &library).events(RESTORE, "device-b", 2_000);

    let shown =
        "SELECT group_concat(id || ':' || seq || ':' || COALESCE(parts_json, error, ''), ' ')
                   FROM (SELECT * FROM ai_messages ORDER BY seq)";
    let before: String = scalar(&here, shown);
    assert!(
        before.contains("tool") && before.contains("stub"),
        "{before}"
    );
    apply_remote_events_inner(&mut here, &events).unwrap();
    assert_eq!(scalar::<String>(&here, shown), before);
    assert_eq!(
        scalar::<String>(&here, "SELECT updated_at FROM ai_conversations"),
        "2099-01-01T00:00:00.000Z"
    );
    assert_eq!(
        scalar::<i64>(&here, "SELECT COUNT(*) FROM projection_local_layer"),
        0
    );
    rebuild_projections_inner(&mut here).unwrap();
    assert_eq!(scalar::<String>(&here, shown), before);

    // A device that had no such chat gets it with plain defaults.
    let mut fresh = migrated_conn();
    apply_remote_events_inner(&mut fresh, &events).unwrap();
    assert_eq!(scalar::<String>(&fresh, shown), "q1:0: r1:0:");
    assert_eq!(
        scalar::<String>(&fresh, "SELECT updated_at FROM ai_conversations"),
        scalar::<String>(&fresh, "SELECT created_at FROM ai_conversations")
    );
}

// ─── The schemas that wrote them ─────────────────────────────────────────────

#[test]
fn every_column_those_releases_had_is_still_one_a_restore_may_write() {
    // v0.6.3–v0.6.7, v0.6.8–v0.6.9 and v0.6.10.
    for version in [54, 56, 59] {
        let mut released = test_conn();
        run_migrations_up_to(&mut released, version).unwrap();
        let current = migrated_conn();
        for spec in apply::DIFF_SPECS {
            if !table_exists(&released, spec.table) {
                continue;
            }
            for keys in [true, false] {
                let then = columns(&released, spec, keys).unwrap();
                let now = columns(&current, spec, keys).unwrap();
                assert!(!then.is_empty(), "{}", spec.table);
                if keys {
                    assert_eq!(then, now, "v{version}: the key of {}", spec.table);
                }
                for column in then {
                    assert!(now.contains(&column), "v{version}: {}.{column}", spec.table);
                }
            }
        }
    }
}

#[test]
fn an_upgrade_replays_a_log_that_restored_a_backup() {
    let staged = |events: &[EventRow]| {
        let mut conn = test_conn();
        run_migrations_up_to(&mut conn, 81).unwrap();
        super::lend_later_columns(&mut conn);
        commit_events_inner(&mut conn, events).unwrap();
        run_migrations(&mut conn).unwrap();
        super::super::events::projections_stale_conn(&conn).unwrap()
    };
    let (library, restore) = library_and_restore();
    assert!(!staged(&library), "a log without one is left alone");
    assert!(staged(&[library, restore].concat()));
}
