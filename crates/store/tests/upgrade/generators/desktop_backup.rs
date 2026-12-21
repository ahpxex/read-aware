//! A full backup of a generated upgrade fixture, written by the release's own
//! backup pipeline (v0.6.5 on: `backup_snapshot` captures the library,
//! `backup_archive` encrypts it, as `backup_export_capture` and
//! `backup_export_write` do).
//!
//! Not compiled in this repository: `generate.sh` copies it into a checkout of
//! the release tag as `apps/desktop/src-tauri/src/storage/upgrade_fixture_backup.rs`
//! and runs it after the generator wrote the library. It captures a copy, so
//! the fixture library stays exactly as its manifest describes it.
use super::*;
use age::secrecy::SecretString;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The password `crates/store/tests/upgrade` restores the archives with.
const PASSWORD: &str = "upgrade fixture backup password";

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

/// `closeReadingSessionsForBackup`: capture refuses open reading sessions,
/// so the app first records each as its `sessionDraft`, origin `system`.
fn close_reading_sessions(conn: &mut Connection) {
    let buckets: Vec<Value> = reading_sessions_pending_inner(conn)
        .unwrap()
        .iter()
        .map(|bucket| serde_json::to_value(bucket).unwrap())
        .filter(|b| b["ms"].as_i64() > Some(0) || !b["progress"].is_null())
        .collect();
    if buckets.is_empty() {
        return;
    }
    let device = ensure_local_device(conn).unwrap();
    let (mut wall, mut counter): (i64, i64) = conn
        .query_row(
            "SELECT hlc_wall_ms, hlc_counter FROM domain_events
              ORDER BY hlc_wall_ms DESC, hlc_counter DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let events: Vec<EventRow> = buckets
        .iter()
        .enumerate()
        .map(|(i, b)| {
            (wall, counter) = if now > wall { (now, 0) } else { (wall, counter + 1) };
            let mut payload = json!({
                "bookId": b["bookId"], "ms": b["ms"], "startedAt": b["startedAt"], "endedAt": b["lastAt"],
                "localDay": b["localDay"], "localHour": b["localHour"],
            });
            if !b["progress"].is_null() {
                let mut progress = b["progress"].clone();
                match (&b["positionAt"], b.get("positionCounter")) {
                    (Value::Null, _) => progress["observedAt"] = b["lastAt"].clone(),
                    (at, Some(Value::Number(n))) => {
                        progress["observedAt"] = at.clone();
                        progress["observedCounter"] = json!(n);
                    }
                    (at, _) => progress["observedAt"] = at.clone(),
                }
                payload["progress"] = progress;
            }
            serde_json::from_value(json!({
                "id": format!("fixture-backup-session-{i}"),
                "type": "book.sessionRecorded",
                "hlc": {"wallMs": wall, "counter": counter, "deviceId": device},
                "schemaVersion": 1,
                "aggregateType": "book",
                "aggregateId": b["bookId"],
                "actorId": "local",
                "origin": "system",
                "payload": payload,
            }))
            .unwrap()
        })
        .collect();
    reading_session_flush_inner(conn, &events).unwrap();
}

#[test]
#[ignore = "writes an upgrade fixture's backup; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture_backup() {
    let out =
        PathBuf::from(std::env::var("RA_UPGRADE_FIXTURE_OUT").expect("RA_UPGRADE_FIXTURE_OUT"));
    let work = out.join("backup-work");
    let library = work.join("library");
    copy_dir(&out.join("library"), &library);
    let mut conn = Connection::open(library.join("read-aware.db")).unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    close_reading_sessions(&mut conn);
    // Every release up to v0.7.1 registered a virtual book's empty
    // `sourceBlobKey` as a blob without bytes, and its capture refuses a
    // library holding one ("registered blob is unavailable"): no library with
    // a plugin feed could be backed up. Migration v76 removes that row; this
    // copy drops it the same way so the release can capture everything else.
    conn.execute("DELETE FROM blob_objects WHERE key = ''", [])
        .unwrap();
    let snapshot =
        super::backup_snapshot::capture_fixture(&mut conn, &library, &work.join("staging"), |_| {
            Ok(())
        })
        .unwrap();
    super::backup_archive::write_archive(
        &snapshot,
        SecretString::from(PASSWORD.to_owned()),
        &out.join("backup.age"),
        || Ok(()),
    )
    .unwrap();
}
