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
        "ra failed: {}",
        String::from_utf8_lossy(&output.stderr)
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
