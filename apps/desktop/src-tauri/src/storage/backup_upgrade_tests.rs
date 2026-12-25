//! Full backups released builds wrote, restored by this build.
//!
//! `crates/store/tests/upgrade/fixtures/<tag>/backup.age` is a full backup the
//! release `<tag>` captured and encrypted with its own pipeline, of the
//! library beside it (`crates/store/tests/upgrade/generate.sh <tag> --backup`).
//! A user restores one into a library this build opened: the archive's older
//! schema goes through the import's own upgrade, and the restored library
//! holds what the release had, consistent with its event log.
use super::*;
use crate::storage::backup_staging::BackupStaging;
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

/// The password `generators/desktop_backup.rs` encrypts the archives with.
const PASSWORD: &str = "upgrade fixture backup password";

fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../crates/store/tests/upgrade/fixtures")
}

#[test]
fn full_backups_from_released_builds_restore_into_this_build() {
    let mut restored = 0;
    for entry in std::fs::read_dir(fixtures_root()).unwrap() {
        let fixture = entry.unwrap().path();
        if fixture.join("backup.age").is_file() {
            restore_release_backup(&fixture);
            restored += 1;
        }
    }
    assert!(
        restored > 0,
        "no released full backup among the upgrade fixtures"
    );
}

fn restore_release_backup(fixture: &Path) {
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(fixture.join("manifest.json")).unwrap()).unwrap();
    let tag = manifest["tag"].as_str().unwrap().to_owned();
    let target = tempfile::tempdir().unwrap();
    let staging = tempfile::tempdir().unwrap();
    // The library the app has open: created by this build, empty.
    let lock =
        crate::storage::StoreLock::acquire(target.path(), crate::storage::Wait::Fail).unwrap();
    let mut conn =
        crate::storage::init_db(target.path(), &lock, crate::storage::Wait::Fail).unwrap();

    let root = BackupStaging::fixture(staging.path());
    let tasks = BackupTasks::default();
    let id = uuid::Uuid::new_v4().to_string();
    open_source(
        tasks.begin("main", &id).unwrap(),
        id.clone(),
        &fixture.join("backup.age"),
        SecretString::from(PASSWORD.to_owned()),
        &root,
        |_| Ok(()),
    )
    .unwrap_or_else(|e| panic!("{tag}: opening the release's backup: {e:?}"));
    build_plan(
        &tasks,
        "main",
        id.clone(),
        &mut conn,
        PlanRoots {
            data_dir: target.path(),
            bundled: crate::plugins::BundledPrograms::fixture(target.path()),
            staging: &root,
        },
        |_| Ok(()),
    )
    .unwrap_or_else(|e| panic!("{tag}: planning the restore: {e:?}"));
    // The choices the restore screen asks for, from the pages it reviews. The
    // library is empty, so every file the backup holds comes from it; each
    // plugin's data comes from the backup, without installing program code
    // (installing reviewed programs is `backup_restore_apply_tests`' subject).
    let review = |kind: &str| -> Vec<serde_json::Value> {
        let mut entries = Vec::new();
        let mut after: Option<String> = None;
        loop {
            let query = serde_json::json!({"kind": kind, "after": after, "limit": 100});
            let page = tasks
                .with_plan("main", &id, |plan, lease| {
                    plan.review_page(serde_json::from_value(query).unwrap(), || lease.check())
                })
                .unwrap_or_else(|e| panic!("{tag}: reviewing {kind}: {e:?}"));
            let page = serde_json::to_value(page).unwrap();
            entries.extend(page["entries"].as_array().unwrap().iter().cloned());
            match page["nextAfter"].as_str() {
                Some(next) => after = Some(next.to_owned()),
                None => return entries,
            }
        }
    };
    let files: serde_json::Map<String, serde_json::Value> = review("files")
        .into_iter()
        .filter(|file| {
            file["policy"] == "blob" && !file["source"].is_null() && file["kind"] != "same"
        })
        .map(|file| {
            (
                file["path"].as_str().unwrap().to_owned(),
                serde_json::json!("source"),
            )
        })
        .collect();
    assert!(
        !files.is_empty(),
        "{tag}: the backup holds the library's files"
    );
    let programs: serde_json::Map<String, serde_json::Value> = review("programs")
        .into_iter()
        .map(|plugin| {
            let id = plugin["id"].as_str().unwrap().to_owned();
            (id, serde_json::json!({"program": null, "data": "source"}))
        })
        .collect();
    let documents = manifest["pluginDocuments"].as_array().unwrap();
    assert!(!documents.is_empty(), "{tag}: the release kept plugin data");
    for document in documents {
        let plugin = document["pluginId"].as_str().unwrap();
        assert!(
            programs.contains_key(plugin),
            "{tag}: the backup holds the data of {plugin}"
        );
    }
    assert!(
        review("credentials").is_empty(),
        "{tag}: fixture backups hold no credentials"
    );
    let request = serde_json::json!({
        "files": files, "programs": programs, "programResults": {}, "credentials": {},
    });
    let receipt = execute_plan(
        &tasks,
        "main",
        id,
        &mut conn,
        target.path(),
        serde_json::from_value(request).unwrap(),
        |_| Ok(()),
    )
    .unwrap_or_else(|e| panic!("{tag}: restoring the release's backup: {e:?}"));
    assert!(receipt.restored.domain_rows > 0, "{tag}: rows restored");
    assert_eq!(root.cleanup().unwrap().active, 0, "{tag}: staging released");

    // The release's shelf, annotations, settings and files, in this build's schema.
    assert_eq!(
        crate::storage::schema_version(&conn).unwrap(),
        crate::storage::SCHEMA_VERSION
    );
    let books: std::collections::BTreeSet<String> = crate::storage::list_books_inner(&conn)
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    let expected: std::collections::BTreeSet<String> = manifest["books"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert_eq!(books, expected, "{tag}: restored shelf");
    let annotations: std::collections::BTreeSet<String> =
        crate::storage::annotations_list_inner(&conn, None)
            .unwrap()
            .into_iter()
            .map(|a| a.id)
            .collect();
    let expected: std::collections::BTreeSet<String> = manifest["annotations"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert_eq!(annotations, expected, "{tag}: restored annotations");
    for (key, value) in manifest["kv"].as_object().unwrap() {
        assert_eq!(
            crate::storage::get_kv_inner(&conn, key).unwrap().as_deref(),
            value.as_str(),
            "{tag}: restored setting {key}"
        );
    }
    for doc in manifest["pluginDocuments"].as_array().unwrap() {
        let json: Option<String> = conn
            .query_row(
                "SELECT json FROM plugin_documents WHERE plugin_id=?1 AND collection=?2 AND id=?3",
                [&doc["pluginId"], &doc["collection"], &doc["id"]].map(|v| v.as_str().unwrap()),
                |row| row.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(
            json.as_deref(),
            doc["json"].as_str(),
            "{tag}: restored plugin document {}",
            doc["id"]
        );
    }
    for (key, want) in manifest["blobs"].as_object().unwrap() {
        let (path, _) = crate::storage::get_blob_record_inner(&conn, target.path(), key)
            .unwrap()
            .unwrap_or_else(|| panic!("{tag}: restored blob {key} is missing"));
        let sha: String = Sha256::digest(std::fs::read(path).unwrap())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            sha,
            want["sha256"].as_str().unwrap(),
            "{tag}: restored bytes of {key}"
        );
    }
    drop(conn);
    let db =
        Db::new(crate::storage::init_db(target.path(), &lock, crate::storage::Wait::Fail).unwrap());
    let report = crate::storage::verify_inner(&db).unwrap();
    assert!(
        report.consistent,
        "{tag}: restored projections differ from a replay: {:#?}",
        report.drift
    );
}
