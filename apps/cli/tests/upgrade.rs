//! `ra` on libraries released builds wrote: the first command a user runs
//! after updating upgrades the library (the store's upgrade itself is checked
//! in `crates/store/tests/upgrade_fixtures.rs`), then reads, exports and
//! imports through it like any other.
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn upgrade_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/store/tests/upgrade")
}

fn ra(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_ra"))
        .arg("--data-dir")
        .arg(dir)
        .args(args)
        .env_remove("READAWARE_DATA_DIR")
        .output()
        .expect("ra runs")
}

fn json(output: &Output) -> serde_json::Value {
    assert!(
        output.status.success(),
        "ra failed: {}{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "not JSON ({error}): {}",
            String::from_utf8_lossy(&output.stdout)
        )
    })
}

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

fn schema_version(library: &Path) -> i64 {
    // The CLI has no schema command; read the migration ledger.
    let conn = rusqlite::Connection::open(library.join("read-aware.db")).unwrap();
    conn.query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
        row.get(0)
    })
    .unwrap()
}

#[test]
fn ra_upgrades_every_released_library_and_works_on_it() {
    let fixtures = upgrade_dir().join("fixtures");
    let mut tags: Vec<String> = std::fs::read_dir(&fixtures)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    tags.sort();
    assert!(
        !tags.is_empty(),
        "no upgrade fixtures in {}",
        fixtures.display()
    );
    for tag in tags {
        upgrade_with_ra(&fixtures.join(&tag), &tag);
    }
}

fn upgrade_with_ra(fixture: &Path, tag: &str) {
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(fixture.join("manifest.json")).unwrap()).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let library = temp.path().join("library");
    copy_dir(&fixture.join("library"), &library);
    let released = schema_version(&library);

    // The first command upgrades and lists exactly the release's shelf.
    let listed = json(&ra(&library, &["--json", "books", "list"]));
    let expected = manifest["books"].as_object().unwrap();
    let books = listed["books"].as_array().unwrap();
    assert_eq!(books.len(), expected.len(), "{tag}: books listed");
    for book in books {
        let id = book["id"].as_str().unwrap();
        let want = &expected
            .get(id)
            .unwrap_or_else(|| panic!("{tag}: ra lists {id}, which the release did not have"));
        assert_eq!(book["title"], want["title"], "{tag}: title of {id}");
        assert_eq!(book["author"], want["author"], "{tag}: author of {id}");
    }
    // The latest release's library may already have this build's schema.
    let upgraded = schema_version(&library);
    assert_eq!(
        upgraded,
        read_aware_store::storage::SCHEMA_VERSION,
        "{tag}: ra upgraded the library from v{released}"
    );

    reads_what_was_kept_beside_the_books(&library, &manifest, tag);

    // Every book with a file exports byte for byte the file once imported.
    let out = temp.path().join("exported");
    let exported = json(&ra(
        &library,
        &[
            "--json",
            "books",
            "export",
            "--all",
            "--to",
            out.to_str().unwrap(),
        ],
    ));
    let results = exported["results"].as_array().unwrap();
    let with_files = expected
        .values()
        .filter(|b| b["fileSize"].as_i64() > Some(0))
        .count();
    assert_eq!(results.len(), with_files, "{tag}: books exported");
    for result in results {
        assert_eq!(result["status"], "exported", "{tag}: {result}");
        let id = result["bookId"].as_str().unwrap();
        let original = upgrade_dir()
            .join("books")
            .join(expected[id]["fileName"].as_str().unwrap());
        let copy = out.join(result["fileName"].as_str().unwrap());
        assert_eq!(
            std::fs::read(copy).unwrap(),
            std::fs::read(original).unwrap(),
            "{tag}: exported file of {id}"
        );
    }

    // A new import lands in the upgraded library.
    let book = temp.path().join("after the upgrade - a reader.txt");
    std::fs::write(&book, "Written after the upgrade.\n").unwrap();
    let imported = json(&ra(&library, &["--json", "import", book.to_str().unwrap()]));
    assert_eq!(
        imported["results"][0]["status"], "imported",
        "{tag}: {imported}"
    );
    let listed = json(&ra(&library, &["--json", "books", "list"]));
    assert_eq!(
        listed["books"].as_array().unwrap().len(),
        expected.len() + 1,
        "{tag}: books after import"
    );
    assert_eq!(
        schema_version(&library),
        upgraded,
        "{tag}: a second open migrates nothing"
    );
}

/// The notes, memories, profile and conversations of a released library, as
/// its manifest lists them.
fn reads_what_was_kept_beside_the_books(library: &Path, manifest: &serde_json::Value, tag: &str) {
    let ids = |list: &serde_json::Value| {
        let mut ids: Vec<String> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort();
        ids
    };
    let kept = |section: &str, keep: &dyn Fn(&serde_json::Value) -> bool| {
        let mut ids: Vec<String> = manifest[section]
            .as_object()
            .unwrap()
            .iter()
            .filter(|(_, item)| keep(item))
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    };

    let notes = json(&ra(library, &["--json", "notes", "list"]));
    assert_eq!(
        ids(&notes["notes"]),
        kept("annotations", &|mark| mark["type"] == "highlight"
            || mark["type"] == "note"),
        "{tag}: notes listed"
    );
    for note in notes["notes"].as_array().unwrap() {
        let want = &manifest["annotations"][note["id"].as_str().unwrap()];
        assert_eq!(note["text"], want["text"], "{tag}: {note}");
        assert_eq!(note["content"], want["content"], "{tag}: {note}");
        assert_eq!(
            note["bookTitle"],
            manifest["books"][want["bookId"].as_str().unwrap()]["title"],
            "{tag}: {note}"
        );
    }

    let memories = json(&ra(library, &["--json", "memories", "list"]));
    assert_eq!(
        ids(&memories["memories"]),
        kept("memories", &|memory| memory["status"] == "active"),
        "{tag}: memories listed"
    );

    // Releases that kept the profile apart from the log left it for the app to
    // move: until then ra says so instead of showing an empty one.
    let conn = rusqlite::Connection::open(library.join("read-aware.db")).unwrap();
    let left_for_the_app: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM app_kv WHERE key = 'read-aware-agent-profile')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    if left_for_the_app {
        let refused = ra(library, &["--json", "profile"]);
        assert_eq!(refused.status.code(), Some(1), "{tag}: profile");
        let refused: serde_json::Value = serde_json::from_slice(&refused.stdout).unwrap();
        assert_eq!(refused["error"]["code"], "memory/conflict", "{tag}");
        conn.execute(
            "DELETE FROM app_kv WHERE key = 'read-aware-agent-profile'",
            [],
        )
        .unwrap();
    }
    let profile = json(&ra(library, &["--json", "profile"]));
    assert_eq!(
        profile["profile"]["summary"], manifest["profileSummary"],
        "{tag}: profile"
    );

    let chats = json(&ra(library, &["--json", "chats", "list"]));
    assert_eq!(
        ids(&chats["chats"]),
        kept("conversations", &|_| true),
        "{tag}: conversations listed"
    );
    for (id, said) in manifest["conversations"].as_object().unwrap() {
        let chat = json(&ra(library, &["--json", "chats", "show", id]));
        // What the release's readers and ReadAware said, without the answers
        // that failed.
        let text = |messages: &serde_json::Value| -> Vec<serde_json::Value> {
            let messages = messages.as_array().unwrap().iter();
            messages.map(|message| message["content"].clone()).collect()
        };
        assert_eq!(text(&chat["messages"]), text(said), "{tag}: chat {id}");
    }
}
