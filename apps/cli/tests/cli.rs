//! End-to-end runs of the `ra` binary against a temporary library.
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

/// The rows of an existing library, for what no `ra` command writes.
fn edit(library: &Path, sql: &str) {
    rusqlite::Connection::open(library.join("read-aware.db"))
        .unwrap()
        .execute_batch(sql)
        .unwrap();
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
