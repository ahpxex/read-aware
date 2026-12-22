//! A library backed up from one install and restored into another, through the
//! commands and in their order, as the settings page runs them.
use super::*;
use crate::save_targets::{SaveTarget, SaveTargets};
use crate::storage::DataDir;
use crate::test_shell::{epub, file_count, image, Shell};
use serde_json::{json, Value};
use tauri_plugin_dialog::FilePath;

const PASSWORD: &str = "a long backup password";
const CHANNEL: &str = "__CHANNEL__:7";

fn task() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn capture(shell: &Shell, id: &str) -> Result<Value, String> {
    shell
        .call(
            "backup_export_capture",
            json!({ "taskId": id, "progress": CHANNEL }),
        )
        .map_err(|failure| failure.code)
}

/// What the save dialog leaves behind when the user names a file.
fn choose(shell: &Shell, id: &str, path: &Path) {
    shell
        .app()
        .state::<SaveTargets>()
        .bind_session("main", id, SaveTarget::Picked(FilePath::Path(path.into())))
        .unwrap();
}

fn write(shell: &Shell, id: &str) -> Result<Value, String> {
    shell
        .call(
            "backup_export_write",
            json!({ "taskId": id, "password": PASSWORD }),
        )
        .map_err(|failure| failure.code)
}

fn open(shell: &Shell, id: &str, source: &Path, password: &str) -> Result<Value, String> {
    shell
        .call(
            "backup_import_open",
            json!({ "taskId": id, "source": source, "password": password, "progress": CHANNEL }),
        )
        .map_err(|failure| failure.code)
}

/// The plaintext snapshots and plans a task still holds.
fn staged(shell: &Shell) -> usize {
    let staging = shell.app().state::<BackupStaging>();
    staging.cleanup().unwrap().active as usize
}

#[test]
fn a_library_is_written_only_encrypted_and_only_where_the_user_chose() {
    let shell = Shell::new();
    shell.import("book.epub", &epub("A Private Title"));
    let archive = shell.user_dir().join("library.age");

    // Without a destination chosen for this task nothing is written.
    let id = task();
    capture(&shell, &id).unwrap();
    assert_eq!(write(&shell, &id).unwrap_err(), "export/target-invalid");
    assert_eq!(staged(&shell), 0, "a failed write drops the snapshot");

    // Nor into the library itself, however the dialog answered.
    let id = task();
    let inside = shell.data_dir().join("library.age");
    capture(&shell, &id).unwrap();
    choose(&shell, &id, &inside);
    assert_eq!(write(&shell, &id).unwrap_err(), "backup/invalid-archive");
    assert!(!inside.exists());

    // Cancelled, the task and its destination are both gone.
    let id = task();
    capture(&shell, &id).unwrap();
    choose(&shell, &id, &archive);
    shell
        .call("backup_export_cancel", json!({ "taskId": id }))
        .unwrap();
    assert_eq!(staged(&shell), 0);
    assert_eq!(write(&shell, &id).unwrap_err(), "backup/changed");
    assert!(!archive.exists());

    let id = task();
    capture(&shell, &id).unwrap();
    choose(&shell, &id, &archive);
    assert_eq!(write(&shell, &id).unwrap(), true);
    assert_eq!(staged(&shell), 0);
    let bytes = std::fs::read(&archive).unwrap();
    assert!(bytes.starts_with(b"age-encryption.org/v1"));
    assert!(!bytes.windows(15).any(|part| part == b"A Private Title"));
    assert_eq!(write(&shell, &id).unwrap_err(), "backup/changed");
    assert_eq!(
        capture(&shell, "not-a-task").unwrap_err(),
        "backup/invalid-archive"
    );
}

#[test]
fn blobs_a_backup_would_miss_are_named_before_it_is_taken() {
    let shell = Shell::new();
    let id = shell.import("book.epub", &epub("Missing"));
    let sources = || shell.call("backup_export_sources", json!({})).unwrap();
    assert_eq!(sources(), json!([]));
    let book = shell.db(|conn| {
        conn.query_row(
            "SELECT key FROM blob_objects WHERE key LIKE 'bookfile:%'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    });
    assert!(book.contains(&id));
    let data = shell.data_dir();
    std::fs::remove_file(
        data.join("blobs")
            .join(crate::storage::blob_file_name(&book)),
    )
    .unwrap();
    assert_eq!(sources(), json!([book]));
    assert_eq!(capture(&shell, &task()).unwrap_err(), "backup/incomplete");
}

#[test]
fn a_backup_restores_into_another_install_with_its_book_cover_and_credentials() {
    let source = Shell::new();
    let bytes = epub("Restored");
    let book = source.import("book.epub", &bytes);
    source
        .call(
            "secret_set",
            json!({ "key": "read-aware-provider-key", "value": "sk-private" }),
        )
        .unwrap();
    let archive = source.user_dir().join("library.age");
    let id = task();
    capture(&source, &id).unwrap();
    choose(&source, &id, &archive);
    write(&source, &id).unwrap();

    let target = Shell::new();
    let own = target.import("own.epub", &epub("Already Here"));
    let id = task();
    // The wrong password, or a file that is no backup, opens nothing.
    assert_eq!(
        open(&target, &task(), &archive, "another password").unwrap_err(),
        "backup/unlock-failed"
    );
    let picture = target.user_file("photo.age", &image(image::ImageFormat::Png));
    assert!(open(&target, &task(), &picture, PASSWORD)
        .unwrap_err()
        .starts_with("backup/"));
    assert_eq!(
        open(&target, &task(), Path::new("library.age"), PASSWORD).unwrap_err(),
        "backup/invalid-archive"
    );
    assert_eq!(staged(&target), 0);

    let receipt = open(&target, &id, &archive, PASSWORD).unwrap();
    assert_eq!(receipt["taskId"], json!(id));
    assert_eq!(receipt["credentials"], 1);
    assert_eq!(receipt["blobs"], 2, "the book and its cover");
    let step = |command: &str, args: Value| {
        let mut request = json!({ "taskId": id });
        request
            .as_object_mut()
            .unwrap()
            .extend(args.as_object().unwrap().clone());
        target
            .call(command, request)
            .map_err(|failure| failure.code)
    };
    // The steps run in order: nothing is reviewed or applied unplanned.
    let review = |kind: &str| {
        step(
            "backup_import_review",
            json!({ "query": { "kind": kind, "after": null, "limit": 100 } }),
        )
    };
    let nothing = json!({ "files": {}, "programs": {}, "programResults": {}, "credentials": {} });
    let apply = |request: Value| {
        step(
            "backup_import_apply",
            json!({ "request": request, "progress": CHANNEL }),
        )
    };
    assert_eq!(review("files").unwrap_err(), "backup/changed");
    assert_eq!(apply(nothing.clone()).unwrap_err(), "backup/changed");
    let plan = step("backup_import_plan", json!({ "progress": CHANNEL })).unwrap();
    assert_eq!(plan["conflictingEvents"], 0);

    let entries = |page: Value| page["entries"].as_array().unwrap().clone();
    let files: serde_json::Map<String, Value> = entries(review("files").unwrap())
        .iter()
        .filter(|file| file["policy"] == "blob" && file["kind"] == "sourceOnly")
        .map(|file| (file["path"].as_str().unwrap().to_owned(), json!("source")))
        .collect();
    assert_eq!(files.len(), 2);
    let credentials: serde_json::Map<String, Value> = entries(review("credentials").unwrap())
        .iter()
        .map(|entry| {
            (
                entry["slot"].as_str().unwrap().to_owned(),
                json!("sourceLocal"),
            )
        })
        .collect();
    // Each built-in plugin stays the one this install carries.
    let mut programs = serde_json::Map::new();
    let mut results = serde_json::Map::new();
    for fact in entries(review("programs").unwrap()) {
        assert_eq!(fact["builtin"], true);
        let kept = fact["candidates"].as_array().unwrap();
        let kept = kept.iter().find(|c| c["side"] == "target").unwrap();
        let program = json!({
            "side": "target", "root": kept["root"], "sha256": kept["sha256"],
        });
        let id = fact["id"].as_str().unwrap().to_owned();
        programs.insert(id.clone(), json!({ "program": program, "data": "target" }));
        results.insert(
            id,
            json!({
                "program": program, "consented": false, "hasMigration": false, "migrated": null,
            }),
        );
    }

    let request = json!({
        "files": files, "programs": programs, "programResults": results,
        "credentials": credentials,
    });
    let restored = apply(request.clone()).unwrap();
    // This install had no credential yet, so its key file is written as well.
    assert_eq!(restored["files"], 3);
    assert_eq!(restored["credentials"], 1);
    assert_eq!(staged(&target), 0);
    assert_eq!(
        apply(request).unwrap_err(),
        "backup/changed",
        "one plan, one restore"
    );

    // The restored book opens here, beside the one that was already here.
    let titles = target.db(|conn| {
        let mut rows = conn
            .prepare("SELECT title FROM books ORDER BY title")
            .unwrap();
        let titles = rows.query_map([], |row| row.get(0)).unwrap();
        titles.collect::<Result<Vec<String>, _>>().unwrap()
    });
    assert_eq!(titles, ["Already Here", "Restored"]);
    for id in [&own, &book] {
        assert_eq!(target.get(&format!("cover/{id}")).status(), 200, "{id}");
    }
    assert_eq!(
        target
            .call("secret_get", json!({ "key": "read-aware-provider-key" }))
            .unwrap(),
        "sk-private"
    );
    assert!(file_count(&target.app().state::<DataDir>().0.join("blobs")) >= 4);
}

#[test]
fn an_import_called_off_leaves_neither_its_plan_nor_its_plaintext() {
    let shell = Shell::new();
    shell.import("book.epub", &epub("Kept"));
    let archive = shell.user_dir().join("library.age");
    let id = task();
    capture(&shell, &id).unwrap();
    choose(&shell, &id, &archive);
    write(&shell, &id).unwrap();
    let id = task();
    open(&shell, &id, &archive, PASSWORD).unwrap();
    assert_eq!(staged(&shell), 1);
    let cancel = || shell.call("backup_import_cancel", json!({ "taskId": id }));
    cancel().unwrap();
    assert_eq!(staged(&shell), 0);
    assert_eq!(
        shell.refused(
            "backup_import_plan",
            json!({ "taskId": id, "progress": CHANNEL })
        ),
        "backup/changed"
    );
}
