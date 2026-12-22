//! Exporting several books at once, into the folder a grant names.
use super::*;
use crate::test_shell::{epub, file_count, Shell};
use serde_json::json;

fn grant(shell: &Shell, target: FolderTarget) -> String {
    shell
        .app()
        .state::<SaveTargets>()
        .issue_folder(target, Instant::now())
        .unwrap()
}

#[test]
fn books_are_copied_into_the_granted_folder_once_each_and_every_failure_is_reported() {
    let shell = Shell::new();
    let bytes = epub("Exported");
    let first = shell.import("first.epub", &bytes);
    let twin = shell.import("twin.epub", &epub("Exported "));
    let remote = shell.import("remote.epub", &epub("Elsewhere"));
    shell.db(|conn| {
        conn.execute(
            "UPDATE blob_objects SET storage_uri = NULL WHERE key LIKE 'bookfile:%' AND key LIKE ?1",
            [format!("%{remote}%")],
        )
        .unwrap()
    });
    let folder = shell.user_dir().join("exported");
    std::fs::create_dir(&folder).unwrap();
    let token = grant(&shell, FolderTarget::Path(folder.clone()));
    let request = json!({ "bookIds": [first, remote, twin, first], "token": token });
    let outcome = shell.call("library_export_books", request.clone()).unwrap();
    assert_eq!(outcome["cancelled"], false);
    let results = outcome["results"].as_array().unwrap();
    assert_eq!(
        results.len(),
        3,
        "a book named twice is exported once: {outcome}"
    );
    assert_eq!(results[0]["status"], "exported");
    assert_eq!(results[0]["bookId"], json!(first));
    assert_eq!(
        results[1],
        json!({ "status": "unavailable", "bookId": remote })
    );
    assert_eq!(results[2]["bookId"], json!(twin));
    // Two books of one title keep both files.
    let name = |index: usize| results[index]["fileName"].as_str().unwrap();
    assert_ne!(name(0), name(2));
    assert_eq!(std::fs::read(folder.join(name(0))).unwrap(), bytes);
    assert!(folder.join(name(2)).is_file());
    assert_eq!(file_count(&folder), 2);
    // The page learns what became of each book, not where the user keeps files.
    assert!(results.iter().all(|result| result.get("path").is_none()));

    // The grant is spent, and no other token stands in for one.
    for token in [
        token.as_str(),
        "",
        "../exported",
        &folder.display().to_string(),
    ] {
        assert_eq!(
            shell.refused(
                "library_export_books",
                json!({ "bookIds": [first], "token": token })
            ),
            "export/target-invalid"
        );
    }
    assert_eq!(file_count(&folder), 2);
}

/// A folder of another platform's kind is never taken for a directory here.
#[cfg(desktop)]
#[test]
fn a_grant_for_another_platform_exports_nothing() {
    let shell = Shell::new();
    let id = shell.import("book.epub", &epub("Kept"));
    for target in [
        FolderTarget::Export,
        FolderTarget::Tree("content://tree".into()),
    ] {
        let token = grant(&shell, target);
        assert_eq!(
            shell.refused(
                "library_export_books",
                json!({ "bookIds": [id], "token": token })
            ),
            "internal"
        );
    }
}
