//! End-to-end runs of the `ra` binary against a temporary library.
use read_aware_store::book_text;
use serde_json::json;
use std::path::Path;
use std::process::{Command, Output};

fn ra(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_ra"))
        .arg("--data-dir")
        .arg(dir)
        .args(args)
        .env_remove("READAWARE_DATA_DIR")
        .output()
        .expect("ra runs")
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn json(output: &Output) -> serde_json::Value {
    serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|error| panic!("not JSON ({error}): {}", stdout(output)))
}

const PROSE: &str = "It was the best of times, it was the worst of times.\n";

#[test]
fn a_missing_library_is_not_created_by_accident() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("nowhere");
    let output = ra(&library, &["books", "list"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("ra init"), "{}", stderr(&output));
    assert!(!library.join("read-aware.db").exists());
    let output = ra(&library, &["--json", "books", "list"]);
    assert_eq!(json(&output)["error"]["code"], "fs/not-found");
}

#[test]
fn init_import_list_and_show_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    let init = ra(&library, &["--json", "init"]);
    assert!(init.status.success(), "{}", stderr(&init));
    assert_eq!(json(&init)["created"], true);
    let again = ra(&library, &["init"]);
    assert!(stdout(&again).contains("already exists"));

    let book = dir
        .path()
        .join("a tale of two cities - charles dickens.txt");
    std::fs::write(&book, PROSE).unwrap();
    let imported = ra(&library, &["--json", "import", book.to_str().unwrap()]);
    assert!(imported.status.success(), "{}", stderr(&imported));
    let result = &json(&imported)["results"][0];
    assert_eq!(result["status"], "imported");
    assert_eq!(result["book"]["title"], "A Tale Of Two Cities");
    assert_eq!(result["book"]["author"], "Charles Dickens");
    let id = result["book"]["id"].as_str().unwrap().to_owned();

    // The same file again is a duplicate, reported, not an error.
    let duplicate = ra(&library, &["import", book.to_str().unwrap()]);
    assert!(duplicate.status.success());
    assert!(
        stdout(&duplicate).starts_with("duplicate"),
        "{}",
        stdout(&duplicate)
    );

    let list = ra(&library, &["--json", "books", "list"]);
    let books = json(&list)["books"].as_array().unwrap().clone();
    assert_eq!(books.len(), 1);
    assert_eq!(books[0]["id"], id.as_str());
    let text = ra(&library, &["books", "list"]);
    assert!(stdout(&text).contains("A Tale Of Two Cities — Charles Dickens"));
    assert!(stdout(&text).contains("1 book"));

    // A unique id prefix is enough.
    let show = ra(&library, &["books", "show", &id[..6]]);
    assert!(show.status.success(), "{}", stderr(&show));
    assert!(stdout(&show).contains(&id));
    let missing = ra(&library, &["--json", "books", "show", "zzzz"]);
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(json(&missing)["error"]["code"], "library/book-not-found");
}

#[test]
fn a_batch_imports_what_it_can_and_fails_with_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let good = dir.path().join("good.txt");
    std::fs::write(&good, PROSE).unwrap();
    let junk = dir.path().join("junk.bin");
    std::fs::write(
        &junk,
        (0..256).map(|i| (i * 37 + 11) as u8).collect::<Vec<_>>(),
    )
    .unwrap();
    let missing = dir.path().join("missing.epub");
    let output = ra(
        &library,
        &[
            "--json",
            "import",
            good.to_str().unwrap(),
            junk.to_str().unwrap(),
            missing.to_str().unwrap(),
        ],
    );
    assert_eq!(output.status.code(), Some(1));
    let results = json(&output)["results"].as_array().unwrap().clone();
    let statuses: Vec<_> = results
        .iter()
        .map(|r| r["status"].as_str().unwrap())
        .collect();
    assert_eq!(statuses, ["imported", "failed", "failed"]);
    assert_eq!(results[1]["error"]["code"], "book/unsupported-format");
}

#[test]
fn the_version_is_the_apps() {
    let config = include_str!("../../desktop/src-tauri/tauri.conf.json");
    let config: serde_json::Value = serde_json::from_str(config).unwrap();
    let output = ra(Path::new("unused"), &["--version"]);
    assert_eq!(
        stdout(&output).trim(),
        format!("ra {}", config["version"].as_str().unwrap())
    );
}

#[test]
fn usage_errors_exit_with_two() {
    let dir = tempfile::tempdir().unwrap();
    let output = ra(dir.path(), &["import"]);
    assert_eq!(output.status.code(), Some(2));
    let output = ra(dir.path(), &["--bogus"]);
    assert_eq!(output.status.code(), Some(2));
}

#[test]
fn a_library_held_for_maintenance_is_reported_not_waited_on() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    // Another process (here: this test) holds the library exclusively, as the
    // app does during a full restore.
    let holder = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(library.join("store.lock"))
        .unwrap();
    holder.lock().unwrap();
    let output = ra(&library, &["--json", "books", "list"]);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(json(&output)["error"]["code"], "store/in-use");
    holder.unlock().unwrap();
    assert!(ra(&library, &["books", "list"]).status.success());
}

/// No character in `text` other than line breaks and tabs is a control
/// character a terminal could act on.
fn terminal_safe(text: &str) -> bool {
    !text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

/// A minimal EPUB whose metadata is whatever the file says.
fn epub(path: &Path, title: &str, author: &str) {
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let mut writer = ZipWriter::new(std::fs::File::create(path).unwrap());
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    writer.start_file("mimetype", options).unwrap();
    writer.write_all(b"application/epub+zip").unwrap();
    writer
        .start_file("META-INF/container.xml", options)
        .unwrap();
    writer
        .write_all(
            br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
        )
        .unwrap();
    writer.start_file("content.opf", options).unwrap();
    write!(
        writer,
        r#"<package><metadata><dc:title xmlns:dc="dc">{title}</dc:title><dc:creator xmlns:dc="dc">{author}</dc:creator></metadata><manifest/></package>"#
    )
    .unwrap();
    writer.finish().unwrap();
}

#[test]
fn book_metadata_cannot_drive_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    // U+009B is the 8-bit control sequence introducer: valid in XML, and a
    // title or author can carry it.
    let book = dir.path().join("hostile.epub");
    epub(&book, "Evil\u{9b}2JTitle", "\u{9b}31mAuthor");
    let imported = ra(&library, &["import", book.to_str().unwrap()]);
    assert!(imported.status.success(), "{}", stderr(&imported));
    let id = json(&ra(&library, &["--json", "books", "list"]))["books"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for output in [
        imported,
        ra(&library, &["books", "list"]),
        ra(&library, &["books", "show", &id]),
    ] {
        assert!(terminal_safe(&stdout(&output)), "{:?}", stdout(&output));
        assert!(terminal_safe(&stderr(&output)), "{:?}", stderr(&output));
    }
    // JSON keeps the real value, escaped.
    let listed = ra(&library, &["--json", "books", "list"]);
    assert_eq!(json(&listed)["books"][0]["title"], "Evil\u{9b}2JTitle");
}

/// Unix file names may carry control characters; Windows refuses them.
#[cfg(unix)]
#[test]
fn file_names_cannot_drive_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let hostile = dir.path().join("evil\u{1b}[2Jtitle.txt");
    std::fs::write(&hostile, PROSE).unwrap();
    let imported = ra(&library, &["import", hostile.to_str().unwrap()]);
    assert!(imported.status.success(), "{}", stderr(&imported));
    for output in [imported, ra(&library, &["books", "list"])] {
        assert!(terminal_safe(&stdout(&output)), "{:?}", stdout(&output));
        assert!(terminal_safe(&stderr(&output)), "{:?}", stderr(&output));
    }
}

#[test]
fn export_copies_originals_without_replacing_anything() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let book = dir
        .path()
        .join("a tale of two cities - charles dickens.txt");
    std::fs::write(&book, PROSE).unwrap();
    let imported = ra(&library, &["--json", "import", book.to_str().unwrap()]);
    let id = json(&imported)["results"][0]["book"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let out = dir.path().join("exported");
    let out_arg = out.to_str().unwrap();
    let first = ra(&library, &["books", "export", &id[..8], "--to", out_arg]);
    assert!(first.status.success(), "{}", stderr(&first));
    let name = "A Tale Of Two Cities - Charles Dickens.txt";
    assert_eq!(std::fs::read_to_string(out.join(name)).unwrap(), PROSE);

    // A second export keeps the first file and takes the next free name.
    std::fs::write(out.join(name), "edited by hand").unwrap();
    let second = ra(
        &library,
        &["--json", "books", "export", "--all", "--to", out_arg],
    );
    assert!(second.status.success(), "{}", stderr(&second));
    let result = &json(&second)["results"][0];
    assert_eq!(result["status"], "exported");
    assert_eq!(
        result["fileName"],
        "A Tale Of Two Cities - Charles Dickens (2).txt"
    );
    assert_eq!(
        std::fs::read_to_string(out.join(name)).unwrap(),
        "edited by hand"
    );

    // An unknown id fails without writing anything.
    let missing = ra(
        &library,
        &["--json", "books", "export", "nope", "--to", out_arg],
    );
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(json(&missing)["error"]["code"], "library/book-not-found");
    assert_eq!(std::fs::read_dir(&out).unwrap().count(), 2);

    // Ids and --all are alternatives; neither is a usage error.
    assert_eq!(ra(&library, &["books", "export"]).status.code(), Some(2));
    assert_eq!(
        ra(&library, &["books", "export", "--all", &id])
            .status
            .code(),
        Some(2)
    );
}

#[test]
fn export_writes_everything_into_one_new_file() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let id = import_text(&library, dir.path(), "cities.txt", PROSE);
    let file = dir.path().join("all.zip");
    let arg = file.to_str().unwrap();

    let whole = ra(&library, &["--json", "export", arg]);
    assert!(whole.status.success(), "{}", stdout(&whole));
    let report = json(&whole);
    assert_eq!(report["counts"]["books"], 1);
    assert_eq!(report["missingBookFiles"], 0);
    assert_eq!(report["size"], file.metadata().unwrap().len());
    let open = || zip::ZipArchive::new(std::fs::File::open(&file).unwrap()).unwrap();
    let books: serde_json::Value =
        serde_json::from_reader(open().by_name("data/books.json").unwrap()).unwrap();
    assert_eq!(books[0]["id"], id.as_str());
    let mut text = String::new();
    std::io::Read::read_to_string(
        &mut open().by_name(books[0]["file"].as_str().unwrap()).unwrap(),
        &mut text,
    )
    .unwrap();
    assert_eq!(text, PROSE);

    // A file that is there stays, and nothing half-written is left beside it.
    let before = std::fs::read(&file).unwrap();
    let again = ra(&library, &["--json", "export", arg]);
    assert_eq!(again.status.code(), Some(1));
    assert_eq!(json(&again)["error"]["code"], "export/target-invalid");
    assert_eq!(std::fs::read(&file).unwrap(), before);
    let here = std::fs::read_dir(dir.path()).unwrap().count();

    let records = dir.path().join("records.zip");
    let lean = ra(
        &library,
        &["export", records.to_str().unwrap(), "--records-only"],
    );
    assert!(lean.status.success(), "{}", stderr(&lean));
    assert!(stdout(&lean).contains("1  books"));
    let lean = zip::ZipArchive::new(std::fs::File::open(&records).unwrap()).unwrap();
    assert!(lean.file_names().all(|name| !name.starts_with("books/")));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), here + 1);
}

/// The rows of an existing library, for what no `ra` command writes.
fn edit(library: &Path, sql: &str) {
    let conn = rusqlite::Connection::open(library.join("read-aware.db")).unwrap();
    // The search indexes' triggers call the store's own functions.
    read_aware_store::storage::schema::register_sql_functions(&conn).unwrap();
    conn.execute_batch(sql).unwrap();
}

/// Import `text` as `name`; the book's id.
fn import_text(library: &Path, dir: &Path, name: &str, text: &str) -> String {
    let file = dir.join(name);
    std::fs::write(&file, text).unwrap();
    let imported = ra(library, &["--json", "import", file.to_str().unwrap()]);
    assert!(imported.status.success(), "{}", stdout(&imported));
    json(&imported)["results"][0]["book"]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// `ra` with its stdout (or stderr) connected to a pipe nobody reads any more,
/// as in `ra books list | head -1`.
fn ra_into_a_closed_pipe(dir: &Path, args: &[&str], stderr: bool) -> Output {
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let mut command = Command::new(env!("CARGO_BIN_EXE_ra"));
    command
        .arg("--data-dir")
        .arg(dir)
        .args(args)
        .env_remove("READAWARE_DATA_DIR");
    if stderr {
        command.stderr(writer).stdout(std::process::Stdio::piped());
    } else {
        command.stdout(writer).stderr(std::process::Stdio::piped());
    }
    command.spawn().unwrap().wait_with_output().unwrap()
}

#[test]
fn a_reader_that_closed_the_pipe_ends_no_command_early() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let files: Vec<_> = ["one.txt", "two.txt"]
        .iter()
        .map(|name| {
            let path = dir.path().join(name);
            std::fs::write(&path, format!("{name}: {PROSE}")).unwrap();
            path.to_str().unwrap().to_owned()
        })
        .collect();
    // Every file is still imported, and the exit code is the import's own.
    let imported = ra_into_a_closed_pipe(&library, &["import", &files[0], &files[1]], false);
    assert_eq!(
        (imported.status.code(), stderr(&imported).as_str()),
        (Some(0), "")
    );
    for args in [&["books", "list"][..], &["--json", "books", "list"][..]] {
        let listed = ra_into_a_closed_pipe(&library, args, false);
        assert_eq!(
            (listed.status.code(), stderr(&listed).as_str()),
            (Some(0), "")
        );
    }
    let listed = ra(&library, &["--json", "books", "list"]);
    assert_eq!(json(&listed)["books"].as_array().unwrap().len(), 2);
    // A failure keeps its exit code when nobody reads why.
    let missing = ra_into_a_closed_pipe(&library, &["books", "show", "zzzz"], true);
    assert_eq!(missing.status.code(), Some(1));
    let missing = ra_into_a_closed_pipe(&library, &["--json", "books", "show", "zzzz"], false);
    assert_eq!(missing.status.code(), Some(1));
}

/// Output that is lost any other way is a failure: a script that redirects to
/// a full disk must not take an empty file for an empty library.
#[cfg(target_os = "linux")]
#[test]
fn output_that_cannot_be_written_fails_the_command() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let full = std::fs::File::create("/dev/full").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_ra"))
        .arg("--data-dir")
        .arg(&library)
        .args(["books", "list"])
        .stdout(full)
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap()
        .wait_with_output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(
        stderr(&output).contains("cannot write the output"),
        "{}",
        stderr(&output)
    );
}

/// Unix file names are bytes, JSON is Unicode: such a name is reported with a
/// replacement character, in both formats, and the rest of the batch goes on.
#[cfg(unix)]
#[test]
fn a_file_name_that_is_not_text_is_reported_like_any_other() {
    use std::os::unix::ffi::OsStrExt;
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let good = dir.path().join("good.txt");
    std::fs::write(&good, PROSE).unwrap();
    let run = |json: bool| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_ra"));
        command.arg("--data-dir").arg(&library);
        if json {
            command.arg("--json");
        }
        command
            .arg("import")
            .arg(std::ffi::OsStr::from_bytes(b"nowhere\xff.epub"))
            .arg(&good)
            .output()
            .unwrap()
    };
    let output = run(true);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    let report = json(&output);
    assert_eq!(report["results"][0]["file"], "nowhere\u{fffd}.epub");
    assert_eq!(report["results"][0]["status"], "failed");
    assert_eq!(report["results"][1]["status"], "imported");
    let output = run(false);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("nowhere\u{fffd}.epub"));
    assert!(stdout(&output).starts_with("duplicate"));

    // The folder an export writes to; macOS refuses to create such a name.
    #[cfg(target_os = "linux")]
    {
        let out = dir.path().join(std::ffi::OsStr::from_bytes(b"out\xff"));
        let output = Command::new(env!("CARGO_BIN_EXE_ra"))
            .arg("--data-dir")
            .arg(&library)
            .args(["--json", "books", "export", "--all", "--to"])
            .arg(&out)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(0), "{}", stderr(&output));
        let report = json(&output);
        assert!(report["dir"].as_str().unwrap().ends_with("out\u{fffd}"));
        assert_eq!(report["results"][0]["status"], "exported");
        assert!(out.join("Good.txt").is_file());
    }
}

#[test]
fn a_library_this_build_cannot_read_is_refused_and_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let newer = dir.path().join("newer");
    assert!(ra(&newer, &["init"]).status.success());
    edit(
        &newer,
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (99999, 'the_future', '2030-01-01T00:00:00Z')",
    );
    let damaged = dir.path().join("damaged");
    std::fs::create_dir(&damaged).unwrap();
    let junk = b"this is not a database, however long it goes on for".repeat(40);
    std::fs::write(damaged.join("read-aware.db"), &junk).unwrap();

    for command in [
        &["books", "list"][..],
        &["books", "show", "a"],
        &["books", "export", "--all"],
        &["import", "anything.txt"],
        &["init"],
    ] {
        let mut args = vec!["--json"];
        args.extend(command);
        let output = ra(&newer, &args);
        assert_eq!(output.status.code(), Some(1), "{command:?}");
        assert_eq!(json(&output)["error"]["code"], "store/schema-newer");
        let output = ra(&damaged, &args);
        assert_eq!(output.status.code(), Some(1), "{command:?}");
        assert_eq!(json(&output)["error"]["code"], "db/error", "{command:?}");
    }
    let output = ra(&newer, &["books", "list"]);
    assert_eq!(stdout(&output), "");
    assert!(stderr(&output).starts_with("ra: library schema v99999 is newer"));
    assert_eq!(std::fs::read(damaged.join("read-aware.db")).unwrap(), junk);
}

#[test]
fn an_id_prefix_must_name_one_book() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let ids: Vec<String> = ["one", "two"]
        .iter()
        .map(|name| import_text(&library, dir.path(), &format!("{name}.txt"), name))
        .collect();
    // Two ids that share their beginning, one of them a prefix of nothing.
    edit(
        &library,
        &format!(
            "UPDATE books SET id = 'aaaa1' WHERE id = '{}';
             UPDATE books SET id = 'aaaa2' WHERE id = '{}';",
            ids[0], ids[1]
        ),
    );
    let out = dir.path().join("out");
    for command in [
        &["--json", "books", "show", "aaaa"][..],
        &[
            "--json",
            "books",
            "export",
            "aaaa1",
            "aaaa",
            "--to",
            out.to_str().unwrap(),
        ],
    ] {
        let output = ra(&library, command);
        assert_eq!(output.status.code(), Some(1));
        let error = &json(&output)["error"];
        assert_eq!(error["code"], "library/invalid-query");
        assert_eq!(
            error["message"],
            "2 books start with aaaa; give more of the id"
        );
    }
    assert!(!out.exists(), "an ambiguous id must export nothing");
    let shown = ra(&library, &["--json", "books", "show", "aaaa2"]);
    assert_eq!(json(&shown)["book"]["id"], "aaaa2");
}

#[test]
fn an_export_reports_each_book_and_fails_when_one_has_no_file_here() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let here = import_text(&library, dir.path(), "here.txt", "here");
    let gone = import_text(&library, dir.path(), "gone.txt", "gone");
    // As a book synced in without its file is recorded.
    edit(
        &library,
        &format!("UPDATE blob_objects SET storage_uri = NULL WHERE key = 'bookfile:{gone}'"),
    );
    let out = dir.path().join("out");
    let to = out.to_str().unwrap();
    let output = ra(
        &library,
        &["--json", "books", "export", &gone, &here, "--to", to],
    );
    assert_eq!(output.status.code(), Some(1));
    let report = json(&output);
    assert_eq!(report["dir"], to);
    assert_eq!(
        report["results"][0],
        serde_json::json!({ "status": "unavailable", "bookId": gone })
    );
    assert_eq!(report["results"][1]["status"], "exported");
    assert_eq!(
        std::fs::read_to_string(out.join("Here.txt")).unwrap(),
        "here"
    );

    let output = ra(&library, &["books", "export", &gone, &here, "--to", to]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("its file is not on this device"));
    assert!(stdout(&output).contains("1 of 2 books exported to"));

    // `--all` means every book that can be exported.
    let output = ra(&library, &["books", "export", "--all", "--to", to]);
    assert_eq!(output.status.code(), Some(0), "{}", stderr(&output));
    assert!(stdout(&output).contains("1 of 1 book exported to"));

    // A destination that is a file is no folder.
    let file = dir.path().join("here.txt");
    let output = ra(
        &library,
        &[
            "--json",
            "books",
            "export",
            "--all",
            "--to",
            file.to_str().unwrap(),
        ],
    );
    assert_eq!(output.status.code(), Some(1));
    assert!(json(&output)["error"]["message"]
        .as_str()
        .unwrap()
        .starts_with("Cannot create"));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "here");

    // A file that disappeared from the library's own folder fails its book.
    std::fs::remove_dir_all(library.join("blobs")).unwrap();
    let output = ra(&library, &["--json", "books", "export", &here, "--to", to]);
    assert_eq!(output.status.code(), Some(1));
    assert_ne!(json(&output)["results"][0]["status"], "exported");
}

#[test]
fn what_is_no_book_file_fails_its_own_line() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let folder = dir.path().join("folder.epub");
    std::fs::create_dir(&folder).unwrap();
    let good = dir.path().join("good.txt");
    std::fs::write(&good, PROSE).unwrap();
    let files = [
        folder.to_str().unwrap(),
        "absent.pdf",
        good.to_str().unwrap(),
    ];
    let output = ra(&library, &[&["import"][..], &files].concat());
    assert_eq!(output.status.code(), Some(1));
    let problems = stderr(&output);
    assert_eq!(problems.lines().count(), 2, "{problems}");
    assert!(problems.contains("is not a file"), "{problems}");
    assert!(problems.contains("Cannot read absent.pdf"), "{problems}");
    assert_eq!(stdout(&output).lines().count(), 1, "{}", stdout(&output));
    assert!(stdout(&output).starts_with("imported"));

    let output = ra(&library, &[&["--json", "import"][..], &files].concat());
    let results = json(&output)["results"].as_array().unwrap().clone();
    assert_eq!(results[0]["error"]["code"], "fs/not-found");
    assert_eq!(results[1]["error"]["code"], "fs/not-found");
    assert_eq!(results[1]["file"], "absent.pdf");
    assert_eq!(results[2]["status"], "duplicate");
}

#[test]
fn the_library_directory_is_the_flag_then_the_environment() {
    let dir = tempfile::tempdir().unwrap();
    let (flag, env) = (dir.path().join("flag"), dir.path().join("env"));
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_ra"))
            .args(args)
            .env("READAWARE_DATA_DIR", &env)
            .output()
            .unwrap()
    };
    let created = run(&["--json", "init"]);
    assert_eq!(json(&created)["dir"], env.to_str().unwrap());
    let created = run(&["--json", "--data-dir", flag.to_str().unwrap(), "init"]);
    assert_eq!(json(&created)["dir"], flag.to_str().unwrap());
    assert!(env.join("read-aware.db").is_file() && flag.join("read-aware.db").is_file());
    // The two flags name different libraries.
    let both = run(&[
        "--dev",
        "--data-dir",
        flag.to_str().unwrap(),
        "books",
        "list",
    ]);
    assert_eq!(both.status.code(), Some(2));
}

/// Windows takes the user's folder from the system, not from a variable a test
/// can point elsewhere.
#[cfg(unix)]
#[test]
fn without_a_directory_the_apps_own_library_is_used() {
    let home = tempfile::tempdir().unwrap();
    let run = |args: &[&str], env: &str| {
        Command::new(env!("CARGO_BIN_EXE_ra"))
            .args(args)
            .env("HOME", home.path())
            .env("XDG_DATA_HOME", home.path().join("data"))
            .env("READAWARE_DATA_DIR", env)
            .output()
            .unwrap()
    };
    let created = run(&["--json", "init"], "");
    let app = json(&created)["dir"].as_str().unwrap().to_owned();
    assert!(app.starts_with(home.path().to_str().unwrap()), "{app}");
    assert!(app.ends_with("/com.readaware.app"), "{app}");
    // `--dev` asks for the development library whatever the environment says.
    let created = run(&["--json", "--dev", "init"], "/nowhere");
    let dev = json(&created)["dir"].as_str().unwrap().to_owned();
    assert_eq!(dev, format!("{app}.dev"));
}

#[test]
fn diagnostics_go_to_stderr_and_leave_the_report_alone() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let book = dir.path().join("book.txt");
    std::fs::write(&book, PROSE).unwrap();
    let output = ra(
        &library,
        &["-v", "--json", "import", book.to_str().unwrap()],
    );
    assert_eq!(json(&output)["results"][0]["status"], "imported");
    assert!(stderr(&output).contains("[INFO] "), "{}", stderr(&output));
    let again = ra(&library, &["--json", "import", book.to_str().unwrap()]);
    assert_eq!(stderr(&again), "", "only warnings without -v");
}

#[test]
fn show_prints_what_the_library_knows_of_a_book() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let id = import_text(&library, dir.path(), "emma - jane austen.txt", PROSE);
    let bare = stdout(&ra(&library, &["books", "show", &id]));
    for absent in ["opened", "rating", "tags", "folder", "metadata "] {
        assert!(!bare.contains(&format!("  {absent}")), "{bare}");
    }
    edit(
        &library,
        &format!(
            "UPDATE books SET rating = 4.5, last_opened_at = '2026-01-02T03:04:05.000Z',
               progress_percent = 41.6, reading_status = 'reading',
               source_path = 'shelf/austen', metadata_status = 'deferred' WHERE id = '{id}';
             INSERT INTO book_tags (book_id, tag_key, name)
               VALUES ('{id}', 'novel', 'novel');"
        ),
    );
    let shown = ra(&library, &["books", "show", &id]);
    let text = stdout(&shown);
    for line in [
        "Emma",
        "  author      Jane Austen",
        "  format      txt",
        &format!("  id          {id}"),
        &format!(
            "  file        emma - jane austen.txt ({} bytes)",
            PROSE.len()
        ),
        "  folder      shelf/austen",
        "  status      reading, 42% read",
        "  metadata    waiting for the ReadAware app to read it",
        "  opened      2026-01-02T03:04:05.000Z",
        "  rating      4.5 / 5",
        "  tags        novel",
    ] {
        assert!(
            text.lines().any(|shown| shown == line),
            "{line:?} in {text}"
        );
    }
    let listed = stdout(&ra(&library, &["books", "list"]));
    assert!(
        listed.starts_with(&format!("{}  Emma — Jane Austen  [txt, 42%]", &id[..8])),
        "{listed}"
    );
}

/// Highlights, a note and a question in two books, the later book first in the
/// store.
fn marked_library(dir: &Path) -> (std::path::PathBuf, String, String) {
    let library = dir.join("library");
    assert!(ra(&library, &["init"]).status.success());
    let tale = import_text(&library, dir, "a tale of two cities - dickens.txt", PROSE);
    let emma = import_text(&library, dir, "emma - jane austen.txt", "Emma Woodhouse.\n");
    edit(
        &library,
        &format!(
            "INSERT INTO annotations(id,book_id,type,chapter_href,text,content,created_at,updated_at) VALUES
              ('n2','{tale}','note','two.xhtml#p3','the worst of times','Two lines:\nof a note.','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z'),
              ('n1','{tale}','highlight','one.xhtml','the best of times',NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
              ('n3','{tale}','ask',NULL,'It was',NULL,'2026-01-03T00:00:00.000Z','2026-01-03T00:00:00.000Z'),
              ('n4','{emma}','highlight',NULL,'Woodhouse',NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');"
        ),
    );
    (library, tale, emma)
}

/// A chapter of a prepared text: its title, its address, and its paragraphs.
type Chapter<'a> = (&'a str, &'a str, &'a [&'a str]);

fn raw(value: serde_json::Value) -> Box<serde_json::value::RawValue> {
    serde_json::value::to_raw_value(&value).unwrap()
}

fn units(text: &str) -> u64 {
    text.encode_utf16().count() as u64
}

/// Begin preparing `book`'s text of the file it has now, one section to a
/// chapter, as the app does: the connection, the generation and the file's
/// version.
fn begin_text(library: &Path, book: &str, sections: u32) -> (rusqlite::Connection, String, String) {
    let shelf = rusqlite::Connection::open(library.join("read-aware.db")).unwrap();
    let version = read_aware_store::storage::file_content_version(&shelf, book)
        .unwrap()
        .expect("the book has a file");
    let mut text = book_text::open(library, book).unwrap();
    let required: Vec<u32> = (0..sections).collect();
    let run = book_text::begin(&mut text, book, &version, sections, &required, true).unwrap();
    (text, run.run.generation, version)
}

fn put_section(text: &mut rusqlite::Connection, generation: &str, index: u32, content: &str) {
    let section = book_text::PieceItem {
        section_index: index,
        part: 0,
        text: content.to_owned(),
        done: Some(book_text::PieceDone {
            parts: 1,
            chars: units(content),
            href: None,
            has_text: !content.is_empty(),
            cuts: raw(json!({ "starts": [], "anchors": [] })),
            layout: raw(json!({ "blocks": [0] })),
            outline: None,
        }),
    };
    book_text::put_pieces(text, generation, vec![section], Vec::new()).unwrap();
}

/// Prepare `book`'s text through the store's own writers; its file's version.
fn prepare(library: &Path, book: &str, chapters: &[Chapter]) -> String {
    let (mut text, generation, version) = begin_text(library, book, chapters.len() as u32);
    for (index, (title, href, paragraphs)) in (0..).zip(chapters) {
        let content = paragraphs.join(" ");
        put_section(&mut text, &generation, index, &content);
        let mut starts = Vec::new();
        let mut at = 0;
        for paragraph in *paragraphs {
            starts.push(at);
            at += units(paragraph) + 1;
        }
        let chapter = book_text::ChapterItem {
            chapter_index: index,
            part: 0,
            done: Some(book_text::ChapterDone {
                parts: 1,
                chars: units(&content),
                title: (!title.is_empty()).then(|| (*title).to_owned()),
                hrefs: vec![(*href).to_owned()],
                sources: Vec::new(),
                blocks: starts.len() as u32,
                unit: "paragraph".to_owned(),
                layout: raw(json!({
                    "unit": "paragraph", "paragraphs": starts, "sentences": starts,
                })),
            }),
            text: content,
        };
        book_text::put_chapters(&mut text, &generation, vec![chapter]).unwrap();
    }
    book_text::finalize(&mut text, &generation, chapters.len() as u32, None).unwrap();
    version
}

const TALE: &[Chapter] = &[
    (
        "The Period",
        "one.xhtml",
        &["It was the best of times,", "it was the worst of times."],
    ),
    (
        "The Mail",
        "two.xhtml",
        &["The Dover mail lay beyond.", "Recalled to life 😀 he said."],
    ),
    ("", "three.xhtml", &["The Night Shadows lay on Dover."]),
];

/// The book's text, for the names of its chapters.
fn publish_chapters(library: &Path, book: &str) -> String {
    prepare(library, book, TALE)
}

fn ids(list: &serde_json::Value) -> Vec<&str> {
    let items = list.as_array().unwrap().iter();
    items.map(|item| item["id"].as_str().unwrap()).collect()
}

#[test]
fn notes_are_listed_by_book_in_the_order_they_were_made() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, emma) = marked_library(dir.path());
    publish_chapters(&library, &tale);

    let all = json(&ra(&library, &["--json", "notes", "list"]));
    assert_eq!(ids(&all["notes"]), ["n1", "n2", "n4"]);
    let note = &all["notes"][1];
    assert_eq!(note["bookTitle"], "A Tale Of Two Cities");
    assert_eq!(note["chapterTitle"], "The Mail");
    assert_eq!(note["content"], "Two lines:\nof a note.");
    // A book the app has not read the text of has no chapter names yet.
    assert_eq!(all["notes"][2]["chapterTitle"], serde_json::Value::Null);

    let text = stdout(&ra(&library, &["notes", "list"]));
    assert!(
        text.contains(
            "2026-01-02  note  The Mail\n  > the worst of times\n  Two lines:\n  of a note.\n"
        ),
        "{text}"
    );
    assert!(text.ends_with("3 notes in 2 books\n"), "{text}");

    let listed = |args: &[&str]| {
        let args: Vec<&str> = ["--json", "notes", "list"]
            .iter()
            .chain(args)
            .copied()
            .collect();
        let output = json(&ra(&library, &args));
        ids(&output["notes"]).join(" ")
    };
    assert_eq!(listed(&["--book", &emma[..8]]), "n4");
    assert_eq!(listed(&["--kind", "ask"]), "n3");
    assert_eq!(listed(&["--kind", "ask", "--kind", "note"]), "n2 n3");
    assert_eq!(listed(&["--search", "worst"]), "n2");
    assert_eq!(listed(&["--search", "nowhere"]), "");
    let missing = ra(&library, &["--json", "notes", "list", "--book", "zzzz"]);
    assert_eq!(json(&missing)["error"]["code"], "library/book-not-found");
    let unknown = ra(&library, &["notes", "list", "--kind", "doodle"]);
    assert_eq!(unknown.status.code(), Some(2));
}

#[test]
fn chapter_summaries_are_those_of_the_file_the_book_has_now() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, _) = marked_library(dir.path());
    let version = publish_chapters(&library, &tale);
    edit(
        &library,
        &format!(
            r#"INSERT INTO chapter_digests(book_id,chapter_index,chapter_href,summary,characters_json,updated_at,content_version) VALUES
                ('{tale}',0,'one.xhtml','An age of opposites.','[{{"name":"Jarvis"}}]','now','{version}'),
                ('{tale}',1,'two.xhtml','Of an older file.','[]','now','sha256:replaced');"#
        ),
    );
    let output = json(&ra(&library, &["--json", "books", "summaries", &tale[..8]]));
    assert_eq!(output["bookId"], tale.as_str());
    let summaries = output["summaries"].as_array().unwrap();
    assert_eq!(summaries.len(), 1, "{output}");
    assert_eq!(summaries[0]["chapterTitle"], "The Period");
    // The number `books read` takes.
    assert_eq!(summaries[0]["chapter"], 1);
    assert_eq!(summaries[0]["summary"], "An age of opposites.");
    assert_eq!(summaries[0]["characters"][0]["name"], "Jarvis");
    let text = stdout(&ra(&library, &["books", "summaries", &tale]));
    assert!(
        text.contains("1. The Period\n  An age of opposites.\n"),
        "{text}"
    );
    assert!(text.ends_with("1 chapter summarized\n"), "{text}");
}

#[test]
fn memories_of_every_scope_are_listed_however_many_there_are() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, emma) = marked_library(dir.path());
    // More books than one query of the store takes, and more memories than one
    // of its pages holds.
    for number in 0..18 {
        import_text(
            &library,
            dir.path(),
            &format!("more {number:02} - someone.txt"),
            &format!("Book {number}.\n"),
        );
    }
    let mut rows = String::new();
    for number in 0..130 {
        rows += &format!("('u{number}','user','fact','Fact {number}.',0.5,1,0,'active','2026-01-01','2026-01-01'),");
    }
    edit(
        &library,
        &format!(
            "INSERT INTO memories(id,scope,kind,content,importance,evidence_count,pinned,status,created_at,updated_at) VALUES {rows}
              ('g','global','fact','Reads on trains.',0.5,1,1,'active','2026-01-01','2026-01-01'),
              ('t','book:{tale}','fact','Likes Carton.',0.5,1,0,'active','2026-01-01','2026-01-01'),
              ('e','book:{emma}','fact','Doubts Emma.',0.5,1,0,'active','2026-01-01','2026-01-01'),
              ('old','user','fact','Forgotten.',0.5,1,0,'forgotten','2026-01-01','2026-01-01');"
        ),
    );
    let all = json(&ra(&library, &["--json", "memories", "list"]));
    let listed = ids(&all["memories"]);
    assert_eq!(listed.len(), 133);
    assert!(!listed.contains(&"old"));
    assert_eq!(listed[130..], ["g", "t", "e"]);
    assert_eq!(all["memories"][131]["bookTitle"], "A Tale Of Two Cities");

    let of_book = json(&ra(
        &library,
        &["--json", "memories", "list", "--book", &emma],
    ));
    assert_eq!(ids(&of_book["memories"]), ["e"]);
    let text = stdout(&ra(&library, &["memories", "list", "--search", "trains"]));
    assert_eq!(
        text,
        "Across books\n  2026-01-01  fact, pinned\n    Reads on trains.\n\n1 memory\n"
    );
}

#[test]
fn a_profile_is_shown_once_there_is_one() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let none = ra(&library, &["profile"]);
    assert!(none.status.success(), "{}", stderr(&none));
    assert!(stdout(&none).contains("no profile"), "{}", stdout(&none));
    edit(
        &library,
        r#"INSERT OR REPLACE INTO user_profile(id,summary,traits_json,created_at,updated_at,updated_event_id)
           VALUES('local','Reads slowly.','{"consolidated":{"version":99}}','now','now','e1');"#,
    );
    let profile = json(&ra(&library, &["--json", "profile"]));
    assert_eq!(profile["profile"]["summary"], "Reads slowly.");
    assert_eq!(profile["profile"]["derived"], serde_json::Value::Null);
    assert_eq!(stdout(&ra(&library, &["profile"])), "Reads slowly.\n");
}

#[test]
fn a_conversation_is_shown_as_it_was_said() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, _) = marked_library(dir.path());
    edit(
        &library,
        &format!(
            r#"INSERT INTO ai_conversations(id,created_at,updated_at,title) VALUES
                ('{tale}','2026-01-01','2026-01-02T00:00:00.000Z',NULL),
                ('thread-1','2026-01-01','2026-01-03T00:00:00.000Z','What next'),
                ('gone-book','2026-01-01','2026-01-01T00:00:00.000Z',NULL);
               INSERT INTO ai_messages(id,conversation_id,role,seq,content,created_at,attachments_json,error) VALUES
                ('m1','{tale}','user',1,'Why both?','2026-01-01T00:00:00.000Z','[{{"kind":"selection","text":"the best of times"}}]',NULL),
                ('m2','{tale}','assistant',2,'Because of the age.','2026-01-01T00:00:00.000Z',NULL,NULL),
                ('m3','{tale}','assistant',3,'','2026-01-02T00:00:00.000Z',NULL,'timed out'),
                ('m4','thread-1','user',1,'What shall I read?','2026-01-03T00:00:00.000Z',NULL,NULL),
                ('m5','gone-book','user',1,'Still here?','2026-01-01T00:00:00.000Z',NULL,NULL);
               INSERT OR REPLACE INTO app_kv(key,value_json,updated_at)
                VALUES('read-aware-agent-insights','{{"book:{tale}":"On opposites."}}','now');"#
        ),
    );
    let chats = json(&ra(&library, &["--json", "chats", "list"]));
    assert_eq!(
        ids(&chats["chats"]),
        ["thread-1", tale.as_str(), "gone-book"]
    );
    assert_eq!(chats["chats"][1]["bookTitle"], "A Tale Of Two Cities");
    let text = stdout(&ra(&library, &["chats", "list"]));
    assert!(
        text.starts_with("thread-1  2026-01-03  What next  [1 message]\n"),
        "{text}"
    );

    let text = stdout(&ra(&library, &["chats", "show", &tale[..8]]));
    assert_eq!(
        text,
        "A Tale Of Two Cities — Dickens\n\nIn short\n  On opposites.\n\nReader  2026-01-01\n  > the best of times\n  Why both?\n\nReadAware  2026-01-01\n  Because of the age.\n"
    );
    // A conversation outlives its book.
    let gone = json(&ra(&library, &["--json", "chats", "show", "gone-book"]));
    assert_eq!(gone["messages"][0]["content"], "Still here?");
    let missing = ra(&library, &["--json", "chats", "show", "zzzz"]);
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(json(&missing)["error"]["code"], "ui/invalid-target");
}

/// The library's files that hold text, with what is in them. SQLite's own
/// `-shm` changes with every reader.
fn text_files(library: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let Ok(entries) = std::fs::read_dir(book_text::directory(library)) else {
        return Vec::new();
    };
    let mut files: Vec<_> = entries
        .map(|entry| entry.unwrap().path())
        .filter(|path| !path.to_str().unwrap().ends_with("-shm"))
        .map(|path| (path.clone(), std::fs::read(path).unwrap()))
        .filter(|(_, content)| !content.is_empty())
        .collect();
    files.sort();
    files
}

/// The reader is in the chapter at `href`.
fn reading(library: &Path, book: &str, status: &str, href: Option<&str>) {
    let progress = json!({ "href": href });
    edit(
        library,
        &format!(
            "UPDATE books SET reading_status = '{status}', progress_json = '{progress}'
              WHERE id = '{book}'"
        ),
    );
}

#[test]
fn a_book_is_read_by_its_chapters() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, _) = marked_library(dir.path());
    prepare(&library, &tale, TALE);
    reading(&library, &tale, "reading", Some("two.xhtml#p3"));

    let toc = json(&ra(&library, &["--json", "books", "toc", &tale[..8]]));
    assert_eq!(toc["bookId"], tale.as_str());
    assert_eq!(
        (&toc["readerChapter"], &toc["finished"]),
        (&json!(2), &json!(false))
    );
    assert_eq!(
        toc["chapters"],
        json!([
            { "chapter": 1, "title": "The Period", "chars": 52 },
            { "chapter": 2, "title": "The Mail", "chars": 55 },
            { "chapter": 3, "title": null, "chars": 31 },
        ])
    );
    let text = stdout(&ra(&library, &["books", "toc", &tale]));
    assert!(
        text.ends_with(
            "\n  1. The Period  [52]\n  2. The Mail  [55]  ← the reader is here\n  3. (untitled)  [31]\n3 chapters\n"
        ),
        "{text}"
    );

    let text = stdout(&ra(&library, &["books", "read", &tale, "1"]));
    assert_eq!(
        text,
        "A Tale Of Two Cities — Dickens\n  1. The Period  [0–52 of 52]\n\nIt was the best of times,\nit was the worst of times.\n"
    );
    // A stretch ends with a sentence and says where the next begins, so a
    // chapter of any length is read whole in pieces.
    let text = stdout(&ra(
        &library,
        &["books", "read", &tale, "2", "--limit", "40"],
    ));
    assert!(
        text.ends_with(&format!(
            "\nThe Dover mail lay beyond.\n\nMore: ra books read {} 2 --offset 27\n",
            &tale[..8]
        )),
        "{text}"
    );
    let (mut whole, mut offset) = (String::new(), json!(0));
    while !offset.is_null() {
        let at = offset.to_string();
        let part = json(&ra(
            &library,
            &[
                "--json", "books", "read", &tale, "2", "--limit", "9", "--offset", &at,
            ],
        ));
        assert_eq!((&part["offset"], &part["chars"]), (&offset, &json!(55)));
        whole += part["text"].as_str().unwrap();
        offset = part["nextOffset"].clone();
    }
    assert_eq!(
        whole,
        "The Dover mail lay beyond.\nRecalled to life 😀 he said."
    );

    // What is not there is an error, not an empty text.
    for (args, message) in [
        (&["4"][..], "has 3 chapters; there is no chapter 4"),
        (&["1", "--offset", "52"], "is 52 units long"),
    ] {
        let output = ra(
            &library,
            &[&["--json", "books", "read", &tale][..], args].concat(),
        );
        assert_eq!(output.status.code(), Some(1));
        let error = &json(&output)["error"];
        assert_eq!(error["code"], "library/invalid-query");
        assert!(
            error["message"].as_str().unwrap().contains(message),
            "{error}"
        );
    }
    for args in [&["0"][..], &["1", "--limit", "0"], &["one"]] {
        let output = ra(&library, &[&["books", "read", &tale][..], args].concat());
        assert_eq!(output.status.code(), Some(2), "{args:?}");
    }
}

#[test]
fn a_search_finds_passages_in_one_book_or_in_all_that_have_text() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, emma) = marked_library(dir.path());
    prepare(&library, &tale, TALE);
    let search = |args: &[&str]| {
        let output = ra(
            &library,
            &[&["--json", "books", "search"][..], args].concat(),
        );
        assert_eq!(output.status.code(), Some(0), "{}", stdout(&output));
        json(&output)
    };
    let places = |found: &serde_json::Value| -> Vec<(u64, u64)> {
        let hits = found["hits"].as_array().unwrap().iter();
        hits.map(|hit| {
            (
                hit["chapter"].as_u64().unwrap(),
                hit["offset"].as_u64().unwrap(),
            )
        })
        .collect()
    };

    let found = search(&["Dover", "--book", &tale[..8]]);
    assert_eq!(places(&found), [(2, 4), (3, 25)]);
    assert_eq!(found["hits"][0]["bookTitle"], "A Tale Of Two Cities");
    assert_eq!(found["hits"][0]["chapterTitle"], "The Mail");
    assert_eq!(found["hits"][0]["match"], "exact");
    // An offset found is an offset to read from.
    let at = found["hits"][1]["offset"].to_string();
    let read = json(&ra(
        &library,
        &["--json", "books", "read", &tale, "3", "--offset", &at],
    ));
    assert_eq!(read["text"], "Dover.");
    let found = search(&["Dover", "--book", &tale, "--limit", "1"]);
    assert_eq!(
        (places(&found), &found["truncated"]),
        (vec![(2, 4)], &json!(true))
    );
    // Letter case does not matter: the same places, however the word is typed.
    for typed in ["dover", "DOVER"] {
        let found = search(&[typed, "--book", &tale]);
        assert_eq!(places(&found), [(2, 4), (3, 25)], "{typed}");
        assert_eq!(found["hits"][0]["match"], "exact");
    }

    // The other book has no text yet: the answer covers one book of two.
    let found = search(&["Dover"]);
    assert_eq!(places(&found), [(2, 4), (3, 25)]);
    assert_eq!(
        (&found["searched"], &found["books"]),
        (&json!(1), &json!(2))
    );
    assert_eq!(found["notSearched"][0]["status"], "missing");
    assert_eq!(found["notSearched"][0]["count"], 1);
    assert_eq!(found["notSearched"][0]["books"][0]["bookId"], emma.as_str());
    let text = stdout(&ra(&library, &["books", "search", "nowhere"]));
    assert_eq!(
        text,
        "0 passages; 1 of 2 books searched\nNot searched:\n  1 not prepared yet; opening a book in the app prepares it: “Emma”\n"
    );
    let text = stdout(&ra(&library, &["books", "search", "Dover"]));
    assert!(
        text.starts_with(&format!(
            "{}  A Tale Of Two Cities — Dickens\n\n  2. The Mail  [4]\n    The Dover mail",
            &tale[..8]
        )),
        "{text}"
    );

    prepare(
        &library,
        &emma,
        &[("I", "i.xhtml", &["Emma never saw Dover."])],
    );
    let found = search(&["Dover"]);
    assert_eq!(
        (
            found["hits"].as_array().unwrap().len(),
            &found["notSearched"]
        ),
        (3, &json!([]))
    );

    let blank = ra(&library, &["--json", "books", "search", " "]);
    assert_eq!(json(&blank)["error"]["code"], "library/invalid-query");
    for args in [
        &["Dover", "--through", "1"][..],
        &["Dover", "--book", &tale, "--through", "1", "--so-far"],
        &["Dover", "--limit", "101"],
    ] {
        let output = ra(&library, &[&["books", "search"][..], args].concat());
        assert_eq!(output.status.code(), Some(2), "{args:?}");
    }
}

#[test]
fn reading_and_search_can_stop_short_of_what_the_reader_has_not_read() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, emma) = marked_library(dir.path());
    prepare(&library, &tale, TALE);
    prepare(
        &library,
        &emma,
        &[("I", "i.xhtml", &["Emma never lay on Dover."])],
    );
    let chapters = |args: &[&str]| -> Vec<u64> {
        let output = ra(
            &library,
            &[&["--json", "books", "search", "lay"][..], args].concat(),
        );
        assert_eq!(output.status.code(), Some(0), "{}", stdout(&output));
        let found = json(&output);
        let hits = found["hits"].as_array().unwrap().iter();
        hits.map(|hit| hit["chapter"].as_u64().unwrap()).collect()
    };
    let so_far = |args: &[&str]| {
        let output = ra(
            &library,
            &[&["--json", "books"][..], args, &["--so-far"]].concat(),
        );
        (output.status.code().unwrap(), json(&output))
    };
    assert_eq!(chapters(&["--book", &tale]), [2, 3]);
    assert_eq!(chapters(&["--book", &tale, "--through", "2"]), [2]);

    reading(&library, &tale, "reading", Some("three.xhtml"));
    assert_eq!(chapters(&["--book", &tale, "--so-far"]), [2]);
    assert_eq!(so_far(&["read", &tale, "2"]).0, 0);
    let (code, refused) = so_far(&["read", &tale, "3"]);
    assert_eq!(
        (code, &refused["error"]["code"]),
        (1, &json!("library/invalid-query"))
    );

    // Each book of the shelf goes as far as its own reader; one nobody began
    // is not searched, and that is said.
    let (code, found) = so_far(&["search", "lay"]);
    assert_eq!((code, found["hits"].as_array().unwrap().len()), (0, 1));
    assert_eq!(found["notSearched"][0]["status"], "nothingFinished");
    assert_eq!(found["notSearched"][0]["books"][0]["bookId"], emma.as_str());

    for (status, href, why) in [
        ("reading", Some("one.xhtml"), "nothingFinished"),
        ("reading", Some("elsewhere.xhtml"), "placeUnknown"),
        ("unread", None, "nothingFinished"),
    ] {
        reading(&library, &tale, status, href);
        for command in [
            &["search", "lay", "--book", &tale][..],
            &["read", &tale, "1"],
        ] {
            let (code, refused) = so_far(command);
            assert_eq!(
                (code, &refused["error"]["text"]["status"]),
                (1, &json!(why))
            );
        }
    }
    reading(&library, &tale, "finished", Some("one.xhtml"));
    assert_eq!(chapters(&["--book", &tale, "--so-far"]), [2, 3]);
}

#[test]
fn a_book_whose_text_is_not_prepared_says_so_and_why() {
    let dir = tempfile::tempdir().unwrap();
    let library = dir.path().join("library");
    assert!(ra(&library, &["init"]).status.success());
    let import = |name: &str| import_text(&library, dir.path(), &format!("{name}.txt"), name);
    let missing = import("missing");
    let elsewhere = import("elsewhere");
    edit(
        &library,
        &format!("UPDATE blob_objects SET storage_uri = NULL WHERE key = 'bookfile:{elsewhere}'"),
    );
    let preparing = import("preparing");
    let (mut text, generation, _) = begin_text(&library, &preparing, 3);
    put_section(&mut text, &generation, 0, "Read.");
    let failed = import("failed");
    let (mut text, generation, _) = begin_text(&library, &failed, 2);
    let failure = book_text::Failure {
        section_index: 1,
        code: "library/text-extraction-failed".to_owned(),
    };
    book_text::put_outcomes(&mut text, &generation, &[failure], &[]).unwrap();
    let scan = import("scan");
    let (mut text, generation, _) = begin_text(&library, &scan, 1);
    put_section(&mut text, &generation, 0, "");
    book_text::finalize(&mut text, &generation, 0, None).unwrap();
    let replaced = import("replaced");
    prepare(&library, &replaced, TALE);
    edit(
        &library,
        &format!("UPDATE blob_objects SET sha256 = 'other' WHERE key = 'bookfile:{replaced}'"),
    );
    let format = |name: &str, format: i64| {
        let book = import(name);
        prepare(&library, &book, TALE);
        let text = book_text::open(&library, &book).unwrap();
        text.execute_batch(&format!("PRAGMA user_version = {format}"))
            .unwrap();
        book
    };
    let older = format("older", book_text::FORMAT - 1);
    let newer = format("newer", book_text::FORMAT + 1);
    let damaged = import("damaged");
    std::fs::write(
        book_text::file_path(&library, &damaged),
        "no database at all",
    )
    .unwrap();
    drop(text);

    let before = text_files(&library);
    let unavailable = "library/content-unavailable";
    let failed_code = "library/text-extraction-failed";
    let none = "library/text-unsupported";
    let cases = [
        (
            &missing,
            "missing",
            unavailable,
            "Open the book in the ReadAware app",
        ),
        (
            &elsewhere,
            "fileElsewhere",
            unavailable,
            "not on this device",
        ),
        (&preparing, "preparing", unavailable, "only 1 of 3 sections"),
        (
            &failed,
            "failed",
            failed_code,
            "could not read 1 of 2 sections",
        ),
        (&scan, "noText", none, "has no text"),
        (&replaced, "replaced", unavailable, "earlier file"),
        (&older, "olderFormat", unavailable, "older ReadAware"),
        (
            &newer,
            "newerFormat",
            "store/schema-newer",
            "Update ReadAware",
        ),
        (&damaged, "damaged", unavailable, "damaged"),
    ];
    for (book, status, code, says) in &cases {
        for command in [
            &["toc", book][..],
            &["read", book, "1"],
            &["search", "Dover", "--book", book],
        ] {
            let output = ra(&library, &[&["--json", "books"][..], command].concat());
            assert_eq!(output.status.code(), Some(1), "{command:?}");
            let error = &json(&output)["error"];
            assert_eq!(error["text"]["status"], *status, "{command:?}");
            assert_eq!(error["code"], *code, "{command:?}");
            assert_eq!(error["bookId"], book.as_str());
            let output = ra(&library, &[&["books"][..], command].concat());
            assert_eq!(
                (output.status.code(), stdout(&output).as_str()),
                (Some(1), "")
            );
            assert!(stderr(&output).contains(says), "{}", stderr(&output));
        }
    }

    // A search of a shelf with no text at all has not found nothing: it
    // could not look.
    let output = ra(&library, &["--json", "books", "search", "Dover"]);
    assert_eq!(output.status.code(), Some(1));
    let error = &json(&output)["error"];
    assert_eq!(error["code"], unavailable);
    let mut reasons: Vec<&str> = error["notSearched"]
        .as_array()
        .unwrap()
        .iter()
        .map(|reason| reason["status"].as_str().unwrap())
        .collect();
    reasons.sort_unstable();
    let mut expected: Vec<&str> = cases.iter().map(|case| case.1).collect();
    expected.sort_unstable();
    assert_eq!(reasons, expected);
    let output = ra(&library, &["books", "search", "Dover"]);
    assert_eq!(
        (output.status.code(), stdout(&output).as_str()),
        (Some(1), "")
    );
    assert_eq!(
        stderr(&output).lines().count(),
        1 + cases.len(),
        "{}",
        stderr(&output)
    );

    // Nothing was made, changed or thrown away for the asking.
    assert_eq!(text_files(&library), before);
}

#[test]
fn text_is_read_beside_the_app_that_has_it_open() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, emma) = marked_library(dir.path());
    prepare(&library, &tale, TALE);
    // The app keeps its connection to a book open, and is in the middle of
    // preparing another.
    let app = book_text::connection(&library, &tale).unwrap();
    let (mut text, generation, _) = begin_text(&library, &emma, 2);
    text.execute_batch("BEGIN IMMEDIATE; UPDATE run SET has_text = 1;")
        .unwrap();
    let before = text_files(&library);
    let read = ra(&library, &["--json", "books", "read", &tale, "3"]);
    assert_eq!(json(&read)["text"], "The Night Shadows lay on Dover.");
    let found = json(&ra(&library, &["--json", "books", "search", "Dover"]));
    assert_eq!(found["searched"], 1);
    assert_eq!(found["notSearched"][0]["status"], "preparing");
    assert_eq!(text_files(&library), before);

    // The app goes on as if nobody had been there.
    text.execute_batch("COMMIT").unwrap();
    put_section(&mut text, &generation, 0, "Emma.");
    let mut app = app.lock().unwrap();
    let run = book_text::state(&app).unwrap().unwrap();
    book_text::begin(&mut app, &tale, &run.content_version, 1, &[0], true).unwrap();
    let rebuilding = ra(&library, &["--json", "books", "toc", &tale]);
    assert_eq!(json(&rebuilding)["error"]["text"]["status"], "preparing");
}

#[test]
fn a_plugins_book_is_read_as_the_app_last_had_it() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, _) = marked_library(dir.path());
    prepare(&library, &tale, TALE);
    // A book a plugin provides has no file.
    edit(
        &library,
        &format!(
            "UPDATE books SET format = 'virtual' WHERE id = '{tale}';
             DELETE FROM blob_objects WHERE key = 'bookfile:{tale}';"
        ),
    );
    let toc = json(&ra(&library, &["--json", "books", "toc", &tale]));
    assert_eq!(toc["chapters"].as_array().unwrap().len(), 3);
    let found = json(&ra(&library, &["--json", "books", "search", "Dover"]));
    assert_eq!(found["searched"], 1);
}

#[test]
fn the_text_of_a_book_cannot_drive_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let (library, tale, _) = marked_library(dir.path());
    prepare(
        &library,
        &tale,
        &[("Evil\u{9b}2J", "one.xhtml", &["words\u{1b}[2J here"])],
    );
    for args in [
        &["books", "toc", &tale][..],
        &["books", "read", &tale, "1"],
        &["books", "search", "words"],
    ] {
        let output = ra(&library, args);
        assert!(output.status.success(), "{}", stderr(&output));
        assert!(terminal_safe(&stdout(&output)), "{:?}", stdout(&output));
    }
}
