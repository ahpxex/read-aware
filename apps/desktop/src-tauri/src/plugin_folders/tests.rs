//! A plugin's folders as the host uses them: the choice through the function
//! behind the dialog, everything else through the commands.
use super::*;
use crate::test_shell::Shell;
use serde_json::{json, Value};

const PLUGIN: &str = "notes";

struct Folder {
    shell: Shell,
    id: String,
}

impl Folder {
    /// A folder `vault` of the reader's, handed to the plugin.
    fn new() -> Self {
        let shell = Shell::new();
        let path = shell.user_dir().join("vault");
        std::fs::create_dir(&path).unwrap();
        let id = hand_over(&shell, &path, None).unwrap().id;
        Self { shell, id }
    }
    fn path(&self) -> std::path::PathBuf {
        self.shell.user_dir().join("vault")
    }
    fn args(&self, more: Value) -> Value {
        let mut args = json!({ "pluginId": PLUGIN, "id": self.id });
        for (key, value) in more.as_object().unwrap() {
            args[key] = value.clone();
        }
        args
    }
    fn call(&self, command: &str, more: Value) -> Result<Value, String> {
        self.shell
            .call(command, self.args(more))
            .map_err(|failure| failure.code)
    }
    fn write(&self, path: &str, text: &str, expected: Option<&str>) -> Result<String, String> {
        self.call(
            "plugin_folder_write_text",
            json!({ "relativePath": path, "text": text, "expected": expected }),
        )
        .map(|written| {
            assert_eq!(written["size"], text.len());
            written["revision"].as_str().unwrap().to_owned()
        })
    }
    fn read(&self, path: &str) -> Result<Value, String> {
        self.call("plugin_folder_read_text", json!({ "relativePath": path }))
    }
    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(self.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
    fn files(&self) -> Box<dyn FolderFiles> {
        open_location(self.path().to_str().unwrap(), &self.shell.cache_dir()).unwrap()
    }
    fn state(&self) -> Value {
        let folders = self
            .shell
            .call("plugin_folders_list", json!({ "pluginId": PLUGIN }))
            .unwrap();
        folders[0]["state"].clone()
    }
}

fn hand_over(
    shell: &Shell,
    path: &Path,
    replaces: Option<&str>,
) -> Result<storage::PluginFolder, CommandError> {
    let chosen = choose_path(path, &shell.data_dir())?;
    shell.db(|conn| remember(conn, PLUGIN, chosen, replaces))
}

#[test]
fn a_plugin_writes_reads_and_removes_files_in_its_folder() {
    let folder = Folder::new();
    assert_eq!(folder.read("a/Book.md").unwrap(), Value::Null);
    let first = folder.write("a/Book.md", "one", None).unwrap();
    let on_disk = folder.path().join("a/Book.md");
    assert_eq!(std::fs::read_to_string(&on_disk).unwrap(), "one");
    assert_eq!(
        folder.read("a/Book.md").unwrap(),
        json!({ "text": "one", "revision": first, "size": 3 })
    );
    let second = folder.write("a/Book.md", "two", Some(&first)).unwrap();
    assert_ne!(first, second);
    // The same words are the same file, whoever wrote them.
    std::fs::write(&on_disk, "one").unwrap();
    let third = folder.write("a/Book.md", "three", Some(&first)).unwrap();

    folder
        .call(
            "plugin_folder_move_file",
            json!({ "from": "a/Book.md", "to": "b/c/Moved.md", "expected": third }),
        )
        .unwrap();
    assert!(!on_disk.exists());
    let moved = folder.path().join("b/c/Moved.md");
    assert_eq!(std::fs::read_to_string(&moved).unwrap(), "three");
    folder
        .call(
            "plugin_folder_remove_file",
            json!({ "relativePath": "b/c/Moved.md", "expected": third }),
        )
        .unwrap();
    assert!(!moved.exists());
    // Nothing of the way there is left behind.
    assert_eq!(folder.names(), ["a", "b"]);
}

#[test]
fn a_file_changed_elsewhere_is_never_written_over() {
    const CHANGED: &str = "plugin/folder-file-changed";
    let folder = Folder::new();
    let seen = folder.write("Book.md", "ours", None).unwrap();
    std::fs::write(folder.path().join("Book.md"), "theirs").unwrap();
    std::fs::write(folder.path().join("Other.md"), "also theirs").unwrap();

    assert_eq!(
        folder.write("Book.md", "new", Some(&seen)).unwrap_err(),
        CHANGED
    );
    assert_eq!(folder.write("Book.md", "new", None).unwrap_err(), CHANGED);
    // Gone is a change as well: the plugin has to learn that it was deleted.
    assert_eq!(
        folder.write("Gone.md", "new", Some(&seen)).unwrap_err(),
        CHANGED
    );
    for (command, args) in [
        (
            "plugin_folder_remove_file",
            json!({ "relativePath": "Book.md", "expected": seen }),
        ),
        (
            "plugin_folder_move_file",
            json!({ "from": "Book.md", "to": "New.md", "expected": seen }),
        ),
    ] {
        assert_eq!(folder.call(command, args).unwrap_err(), CHANGED);
    }
    let theirs = folder.read("Book.md").unwrap()["revision"].clone();
    assert_eq!(
        folder
            .call(
                "plugin_folder_move_file",
                json!({ "from": "Book.md", "to": "Other.md", "expected": theirs }),
            )
            .unwrap_err(),
        CHANGED
    );
    let text = |name: &str| std::fs::read_to_string(folder.path().join(name)).unwrap();
    assert_eq!(text("Book.md"), "theirs");
    assert_eq!(text("Other.md"), "also theirs");
    assert_eq!(folder.names(), ["Book.md", "Other.md"]);
}

#[test]
fn a_file_that_appears_while_writing_stays() {
    let folder = Folder::new();
    let path = folder.path().join("Book.md");
    // Another program saves the file between the look and the write.
    struct Meanwhile<'a>(&'a Path, &'a [u8]);
    impl Read for Meanwhile<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            std::fs::write(self.0, "theirs")?;
            self.1.read(buffer)
        }
    }
    let files = folder.files();
    let error = write_file(&*files, "Book.md", &mut Meanwhile(&path, b"ours"), None).unwrap_err();
    assert_eq!(error.code, CODE_PLUGIN_FOLDER_FILE_CHANGED);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "theirs");
    assert_eq!(folder.names(), ["Book.md"]);
}

#[test]
fn a_write_that_fails_leaves_the_file_as_it_was() {
    let folder = Folder::new();
    let seen = folder.write("Book.md", "whole", None).unwrap();
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::StorageFull.into())
        }
    }
    let files = folder.files();
    let error = write_file(&*files, "Book.md", &mut Broken, Some(&seen)).unwrap_err();
    assert_eq!(error.code, "fs/no-space");
    assert_eq!(folder.read("Book.md").unwrap()["text"], "whole");
    assert_eq!(folder.names(), ["Book.md"]);
}

#[test]
fn nothing_outside_the_folder_or_hidden_in_it_can_be_reached() {
    let folder = Folder::new();
    folder.shell.user_file("private.md", b"private");
    folder.shell.user_file("vault/.obsidian/app.json", b"{}");
    folder.shell.user_file("vault/Seen.md", b"seen");
    #[cfg(unix)]
    {
        let user = folder.shell.user_dir();
        std::os::unix::fs::symlink(user.join("private.md"), folder.path().join("Link.md")).unwrap();
        std::os::unix::fs::symlink(&user, folder.path().join("up")).unwrap();
        assert!(folder.read("Link.md").is_err());
        assert!(folder.read("up/private.md").is_err());
        assert!(folder.write("Link.md", "x", None).is_err());
        assert!(folder.write("up/new.md", "x", None).is_err());
    }
    for path in [
        "",
        "../private.md",
        "/etc/hosts",
        "a/../../private.md",
        "a\\b.md",
        "C:x.md",
        ".obsidian/app.json",
        ".obsidian/plugins/x/main.js",
        "a/.git/hooks/pre-commit",
        ".hidden.md",
    ] {
        assert_eq!(
            folder.read(path).unwrap_err(),
            "ui/invalid-target",
            "{path}"
        );
        assert_eq!(
            folder.write(path, "x", None).unwrap_err(),
            "ui/invalid-target",
            "{path}"
        );
    }
    let page = folder
        .call("plugin_folder_entries", json!({ "query": {} }))
        .unwrap();
    let names: Vec<_> = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Seen.md"]);
    assert!(page["entries"][0]["modifiedAt"].as_i64().unwrap() > 0);
    assert_eq!(page["omittedCount"], if cfg!(unix) { 3 } else { 1 });
    assert!(!folder.shell.user_dir().join("new.md").exists());
}

#[test]
fn a_folder_that_is_away_says_so_and_is_not_made_again() {
    const AWAY: &str = "plugin/folder-unavailable";
    let folder = Folder::new();
    let seen = folder.write("Book.md", "ours", None).unwrap();
    assert_eq!(folder.state(), "available");
    let moved = folder.shell.user_dir().join("moved");
    std::fs::rename(folder.path(), &moved).unwrap();

    assert_eq!(folder.state(), "missing");
    assert_eq!(folder.read("Book.md").unwrap_err(), AWAY);
    assert_eq!(folder.write("New.md", "x", None).unwrap_err(), AWAY);
    assert!(!folder.path().exists());

    // Shown where it is now, it goes on as the folder it was.
    let again = hand_over(&folder.shell, &moved, Some(&folder.id)).unwrap();
    assert_eq!(
        (again.id.as_str(), again.name.as_str()),
        (&*folder.id, "moved")
    );
    assert_eq!(folder.state(), "available");
    folder.write("Book.md", "on", Some(&seen)).unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn a_file_still_in_icloud_is_not_taken_for_absent() {
    let folder = Folder::new();
    folder
        .shell
        .user_file("vault/a/.Book.md.icloud", b"placeholder");
    const AWAY: &str = "plugin/folder-unavailable";
    assert_eq!(folder.read("a/Book.md").unwrap_err(), AWAY);
    assert_eq!(folder.write("a/Book.md", "x", None).unwrap_err(), AWAY);
    folder.write("a/Other.md", "x", None).unwrap();
}

#[test]
fn a_folder_taken_back_is_closed_to_the_plugin_and_keeps_its_files() {
    let folder = Folder::new();
    folder.write("Book.md", "ours", None).unwrap();
    // Another plugin has no use for its id.
    let stranger = json!({ "pluginId": "other", "id": folder.id, "relativePath": "Book.md" });
    assert_eq!(
        folder.shell.refused("plugin_folder_read_text", stranger),
        "plugin/folder-taken-back"
    );
    folder
        .shell
        .call(
            "plugin_folder_take_back",
            json!({ "pluginId": "other", "id": folder.id }),
        )
        .unwrap();
    folder.read("Book.md").unwrap();

    folder.call("plugin_folder_take_back", json!({})).unwrap();
    assert_eq!(
        folder.read("Book.md").unwrap_err(),
        "plugin/folder-taken-back"
    );
    assert_eq!(
        folder.write("Book.md", "x", None).unwrap_err(),
        "plugin/folder-taken-back"
    );
    assert_eq!(folder.names(), ["Book.md"]);
    // Twice is the same as once.
    folder.call("plugin_folder_take_back", json!({})).unwrap();
}

#[test]
fn the_folder_with_the_apps_own_data_is_refused() {
    let shell = Shell::new();
    let data = shell.data_dir();
    for path in [
        data.clone(),
        data.join("blobs"),
        data.parent().unwrap().into(),
    ] {
        std::fs::create_dir_all(&path).unwrap();
        let refused = hand_over(&shell, &path, None).unwrap_err();
        assert_eq!(refused.code, "plugin/folder-not-allowed", "{path:?}");
    }
    let chosen = shell.user_dir().join("mine");
    std::fs::create_dir(&chosen).unwrap();
    let folder = hand_over(&shell, &chosen, None).unwrap();
    // The same folder chosen again is the folder the plugin has.
    assert_eq!(hand_over(&shell, &chosen, None).unwrap().id, folder.id);
    assert_eq!(
        hand_over(&shell, &chosen, Some("unknown"))
            .unwrap_err()
            .code,
        "plugin/folder-taken-back"
    );
    for index in 1..MAX_FOLDERS {
        let next = shell.user_dir().join(index.to_string());
        std::fs::create_dir(&next).unwrap();
        hand_over(&shell, &next, None).unwrap();
    }
    let over = shell.user_dir().join("over");
    std::fs::create_dir(&over).unwrap();
    assert_eq!(
        hand_over(&shell, &over, None).unwrap_err().code,
        "plugin/quota-exceeded"
    );
}

#[test]
fn bytes_go_in_and_out_as_resources() {
    let folder = Folder::new();
    let source = folder.shell.user_file("Book.epub", &[0, 159, 146, 150]);
    let resource = folder
        .shell
        .call("resource_open_file", json!({ "path": source }))
        .unwrap()["id"]
        .clone();
    let written = folder
        .call(
            "plugin_folder_write_resource",
            json!({ "relativePath": "Book.epub", "resourceId": resource, "expected": null }),
        )
        .unwrap();
    assert_eq!(written["size"], 4);
    assert_eq!(
        std::fs::read(folder.path().join("Book.epub")).unwrap(),
        [0, 159, 146, 150]
    );
    // Not text, so only a resource holds it.
    assert_eq!(folder.read("Book.epub").unwrap_err(), "ui/invalid-target");
    let opened = folder
        .call(
            "plugin_folder_open_file",
            json!({ "relativePath": "Book.epub" }),
        )
        .unwrap();
    assert_eq!(opened["revision"], written["revision"]);
    assert_eq!(opened["size"], 4);
    let absent = json!({ "relativePath": "None.epub" });
    assert_eq!(
        folder.call("plugin_folder_open_file", absent).unwrap(),
        Value::Null
    );
}

#[test]
fn a_windows_path_is_shown_as_the_reader_writes_it() {
    assert_eq!(plain_path(r"\\?\C:\Users\me\Vault"), r"C:\Users\me\Vault");
    assert_eq!(plain_path(r"\\?\UNC\nas\share"), r"\\nas\share");
    assert_eq!(plain_path("/home/me/Vault"), "/home/me/Vault");
}
