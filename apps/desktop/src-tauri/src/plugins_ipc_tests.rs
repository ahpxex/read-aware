//! Installing, updating and removing a plugin through the commands, and what
//! `raplugin://` serves of it.
use super::*;
use crate::test_shell::{archive, file_count, Shell};
use serde_json::{json, Value};

fn manifest(id: &str, version: &str) -> String {
    json!({ "id": id, "name": "Test", "version": version }).to_string()
}

/// A plugin folder of the user's, with what a working copy also holds.
fn folder(shell: &Shell, id: &str, version: &str) -> PathBuf {
    let name = format!("{id}-{version}");
    for (path, text) in [
        ("manifest.json", manifest(id, version)),
        ("main.js", format!("// {version}")),
        ("assets/icon.svg", "<svg/>".to_owned()),
        (".git/config", "private".to_owned()),
        (".DS_Store", "private".to_owned()),
    ] {
        shell.user_file(&format!("{name}/{path}"), text.as_bytes());
    }
    shell.user_dir().join(name)
}

fn stage_folder(shell: &Shell, id: &str, version: &str) -> String {
    let staged = shell
        .call(
            "plugins_stage_dir",
            json!({ "srcDir": folder(shell, id, version) }),
        )
        .unwrap();
    assert_eq!(staged["id"], id);
    staged["token"].as_str().unwrap().to_owned()
}

fn begin(shell: &Shell, id: &str, token: &str) -> String {
    let update = uuid::Uuid::new_v4().to_string();
    shell
        .call(
            "plugins_update_begin",
            json!({ "pluginId": id, "candidateToken": token, "updateId": update }),
        )
        .unwrap();
    update
}

/// Accept and close an update, as the host does once the plugin runs.
fn accept(shell: &Shell, update: &str) {
    let plugins = plugins_dir(shell.app()).unwrap();
    shell.db(|conn| {
        crate::storage::accept_plugin_update(conn, update, Default::default(), None, &[]).unwrap();
        crate::plugin_updates::finish_at(conn, &plugins, update).unwrap();
    });
}

fn install(shell: &Shell, id: &str, version: &str) {
    let token = stage_folder(shell, id, version);
    let update = begin(shell, id, &token);
    let installed = shell
        .call(
            "plugins_commit_candidate",
            json!({ "token": token, "updateId": update }),
        )
        .unwrap();
    assert_eq!(installed["id"], id);
    accept(shell, &update);
    shell
        .call("plugins_discard_candidate", json!({ "token": token }))
        .unwrap();
}

fn listed(shell: &Shell, id: &str) -> Option<Value> {
    let entries = shell.call("plugins_list", json!({})).unwrap();
    let found = entries.as_array().unwrap().iter().find(|e| e["id"] == id);
    found.cloned()
}

fn installed_version(shell: &Shell, id: &str) -> Option<String> {
    let entry = listed(shell, id)?;
    let manifest: Value = serde_json::from_str(entry["manifest"].as_str().unwrap()).unwrap();
    Some(manifest["version"].as_str().unwrap().to_owned())
}

/// Status, type and bytes of `raplugin://localhost/<path>`.
fn asset(shell: &Shell, path: &str) -> (u16, String, Vec<u8>) {
    let request = tauri::http::Request::builder()
        .uri(format!("raplugin://localhost/{path}"))
        .body(Vec::new())
        .unwrap();
    let response = serve_plugin_asset(shell.app(), request);
    assert_eq!(response.headers()["access-control-allow-origin"], "*");
    let mime = response
        .headers()
        .get("content-type")
        .map_or(String::new(), |mime| mime.to_str().unwrap().to_owned());
    (response.status().as_u16(), mime, response.into_body())
}

#[test]
fn a_plugin_drawing_and_all_a_frame_could_show_come_with_the_policy() {
    let shell = Shell::new();
    let token = stage_folder(&shell, "pages", "1.0.0");
    let staged = candidates_dir(&plugins_dir(shell.app()).unwrap()).join(&token);
    std::fs::create_dir(staged.join("pages")).unwrap();
    std::fs::write(staged.join("pages/map.html"), "<p>Map</p>").unwrap();
    std::fs::write(staged.join("pages/map.svg"), "<svg/>").unwrap();
    std::fs::write(staged.join("pages/map.xhtml"), "<html/>").unwrap();
    let policy = |path: &str| {
        let request = tauri::http::Request::builder()
            .uri(format!("raplugin://localhost/{path}"))
            .body(Vec::new())
            .unwrap();
        let response = serve_plugin_asset(shell.app(), request);
        assert_eq!(response.status(), 200, "{path}");
        let header = |name: &str| response.headers()[name].to_str().unwrap().to_owned();
        assert_eq!(header("x-content-type-options"), "nosniff", "{path}");
        header("content-security-policy")
    };
    let page = format!("__candidate/{token}/pages/map.html");
    assert_eq!(asset(&shell, &page).1, "text/html; charset=utf-8");
    for file in [
        "pages/map.html",
        "pages/map.svg",
        "pages/map.xhtml",
        "main.js",
    ] {
        let policy = policy(&format!("__candidate/{token}/{file}"));
        assert!(policy.starts_with("sandbox allow-scripts;"), "{file}");
    }
    assert!(policy("__readaware/drawing.js").starts_with("sandbox allow-scripts;"));
    // Covers only on a page, and only of a plugin that reads the library.
    let shows_covers = |file: &str| {
        policy(&format!("__candidate/{token}/{file}")).contains("rablob://localhost/cover/")
    };
    assert!(!shows_covers("pages/map.html"));
    let manifest = staged.join("manifest.json");
    let mut asked: Value = serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    asked["permissions"] = json!(["ui:drawings", "library:read"]);
    std::fs::write(&manifest, asked.to_string()).unwrap();
    assert!(shows_covers("pages/map.html"));
    assert!(!shows_covers("pages/map.svg"));
    assert!(!shows_covers("main.js"));
    // What the reader gave it counts, from the next page on.
    let give = |grant: Value| {
        let value = json!({ "pages": grant }).to_string();
        let entries = vec![(BOOK_ACCESS_KEY.to_owned(), Some(value))];
        shell
            .db(|conn| read_aware_store::storage::set_kv_batch_inner(conn, entries))
            .unwrap();
    };
    let pictures = || policy(&page);
    give(json!({ "mode": "current" }));
    assert!(!pictures().contains("/cover/"));
    give(json!({ "mode": "book", "bookId": "b1" }));
    assert!(pictures().contains("rablob://localhost/cover/b1 "));
    assert!(!pictures().contains("/cover/ "));
    give(json!({ "mode": "all" }));
    assert!(shows_covers("pages/map.html"));
    assert_eq!(asset(&shell, "__readaware/main.js").0, 404);
}

fn candidates(shell: &Shell) -> usize {
    file_count(&candidates_dir(&plugins_dir(shell.app()).unwrap()))
}

#[test]
fn a_plugin_is_staged_installed_updated_rolled_back_and_removed() {
    let shell = Shell::new();
    let token = stage_folder(&shell, "proof", "1.0.0");
    // Staged, it runs only under its token and is not installed.
    assert_eq!(listed(&shell, "proof"), None);
    assert_eq!(asset(&shell, "proof/main.js").0, 404);
    assert_eq!(
        asset(&shell, &format!("__candidate/{token}/main.js")),
        (200, "text/javascript".into(), b"// 1.0.0".to_vec())
    );
    // What a working copy hides stays in the working copy.
    let staged = candidates_dir(&plugins_dir(shell.app()).unwrap()).join(&token);
    assert_eq!(file_count(&staged), 3);

    // It installs only under the update prepared for exactly this candidate.
    let commit = |token: &str, update: &str| {
        shell
            .call(
                "plugins_commit_candidate",
                json!({ "token": token, "updateId": update }),
            )
            .map_err(|failure| failure.code)
    };
    assert_eq!(
        commit(&token, &uuid::Uuid::new_v4().to_string()).unwrap_err(),
        "plugin/candidate-stale"
    );
    let update = begin(&shell, "proof", &token);
    let other = stage_folder(&shell, "proof", "1.5.0");
    assert_eq!(
        commit(&other, &update).unwrap_err(),
        "plugin/candidate-stale"
    );
    assert_eq!(listed(&shell, "proof"), None);
    commit(&token, &update).unwrap();
    assert_eq!(installed_version(&shell, "proof").unwrap(), "1.0.0");
    assert_eq!(listed(&shell, "proof").unwrap()["builtin"], false);

    // Until the update is accepted its files are what recovery works from.
    assert_eq!(
        shell.refused("plugins_uninstall", json!({ "id": "proof" })),
        "plugin/recovery-required"
    );
    accept(&shell, &update);
    for token in [&token, &other] {
        shell
            .call("plugins_discard_candidate", json!({ "token": token }))
            .unwrap();
        assert_eq!(
            shell.refused("plugins_discard_candidate", json!({ "token": token })),
            "plugin/candidate-stale"
        );
    }

    let rollback = || shell.call("plugins_rollback", json!({ "id": "proof" }));
    assert_eq!(
        rollback().unwrap_err().code,
        "plugin/no-previous-version",
        "a first install replaced nothing"
    );
    install(&shell, "proof", "2.0.0");
    assert_eq!(installed_version(&shell, "proof").unwrap(), "2.0.0");
    rollback().unwrap();
    assert_eq!(installed_version(&shell, "proof").unwrap(), "1.0.0");

    install(&shell, "proof", "3.0.0");
    stage_folder(&shell, "proof", "4.0.0");
    let kept = stage_folder(&shell, "other", "1.0.0");
    shell
        .call("plugins_uninstall", json!({ "id": "proof" }))
        .unwrap();
    assert_eq!(listed(&shell, "proof"), None);
    assert_eq!(asset(&shell, "proof/main.js").0, 404);
    assert_eq!(rollback().unwrap_err().code, "plugin/no-previous-version");
    assert_eq!(candidates(&shell), 1, "only the other plugin's");
    assert_eq!(asset(&shell, &format!("__candidate/{kept}/main.js")).0, 200);
}

#[test]
fn an_update_undone_brings_back_the_version_it_replaced() {
    let shell = Shell::new();
    install(&shell, "proof", "1.0.0");
    let token = stage_folder(&shell, "proof", "2.0.0");
    let update = begin(&shell, "proof", &token);
    shell
        .call(
            "plugins_commit_candidate",
            json!({ "token": token, "updateId": update }),
        )
        .unwrap();
    assert_eq!(installed_version(&shell, "proof").unwrap(), "2.0.0");
    shell
        .call("plugins_update_rollback", json!({ "updateId": update }))
        .unwrap();
    assert_eq!(installed_version(&shell, "proof").unwrap(), "1.0.0");
    assert_eq!(
        shell.refused("plugins_update_rollback", json!({ "updateId": update })),
        "plugin/recovery-required"
    );
    // The candidate it belonged to no longer installs.
    assert_eq!(
        shell.refused(
            "plugins_commit_candidate",
            json!({ "token": token, "updateId": update })
        ),
        "plugin/candidate-stale"
    );
}

#[test]
fn a_plugin_whose_files_are_gone_is_listed_for_the_data_it_left() {
    let shell = Shell::new();
    install(&shell, "proof", "1.0.0");
    shell.db(|conn| {
        for id in ["a-gone", "proof"] {
            conn.execute(
                "INSERT INTO plugin_documents (plugin_id, collection, id, json, updated_at)
                 VALUES (?1, 'items', 'one', '{}', 'now')",
                [id],
            )
            .unwrap();
        }
    });
    let entries = shell.call("plugins_list", json!({})).unwrap();
    let ids: Vec<&str> = entries
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["id"].as_str().unwrap())
        .collect();
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(ids, sorted, "one list by id, whatever became of the files");
    assert_eq!(
        listed(&shell, "a-gone"),
        Some(json!({ "id": "a-gone", "filesRemoved": true }))
    );
    assert_eq!(installed_version(&shell, "proof").unwrap(), "1.0.0");
}

#[test]
fn an_uninstall_names_one_installed_plugin_and_nothing_else() {
    let shell = Shell::new();
    let outside = shell.data_dir().join("kept.txt");
    fs::write(&outside, "kept").unwrap();
    install(&shell, "proof", "1.0.0");
    let absolute = shell.user_dir().display().to_string();
    for id in [
        "",
        ".",
        "..",
        "../",
        "proof/..",
        ".rollback",
        "Proof",
        &absolute,
    ] {
        for command in ["plugins_uninstall", "plugins_rollback"] {
            assert_eq!(
                shell.refused(command, json!({ "id": id })),
                "plugin/invalid-argument",
                "{command} {id:?}"
            );
        }
    }
    let builtin = listed(&shell, "dictionary").unwrap();
    assert_eq!(builtin["builtin"], true);
    assert_eq!(
        shell.refused("plugins_uninstall", json!({ "id": "dictionary" })),
        "plugin/built-in"
    );
    assert!(listed(&shell, "dictionary").is_some());
    assert_eq!(fs::read(&outside).unwrap(), b"kept");
    assert_eq!(installed_version(&shell, "proof").unwrap(), "1.0.0");
    for token in ["", "..", "../proof", "not-a-token"] {
        assert_eq!(
            shell.refused("plugins_discard_candidate", json!({ "token": token })),
            "plugin/candidate-stale"
        );
    }
}

#[test]
fn a_marketplace_payload_is_written_only_when_every_file_is_plain() {
    let shell = Shell::new();
    let stage = |id: &str, files: Value| {
        shell
            .call("plugins_stage_files", json!({ "id": id, "files": files }))
            .map_err(|failure| failure.code)
    };
    let described = |id: &str| json!({ "path": "manifest.json", "content": manifest(id, "1") });
    let staged = stage(
        "proof",
        json!([
            described("proof"),
            { "path": "dist/main.js", "content": "run()" },
            { "path": "dist/pixel.png", "content": "iVBORw0=", "encoding": "base64" },
        ]),
    )
    .unwrap();
    let token = staged["token"].as_str().unwrap();
    assert_eq!(
        asset(&shell, &format!("__candidate/{token}/dist/pixel.png")),
        (200, "image/png".into(), b"\x89PNG\r".to_vec())
    );
    assert_eq!(
        asset(&shell, &format!("__candidate/{token}/dist/main.js")).2,
        b"run()"
    );

    for (id, files, code) in [
        ("proof", json!([]), "plugin/invalid-package"),
        (
            "proof",
            json!([described("other")]),
            "plugin/invalid-package",
        ),
        (
            "Not An Id",
            json!([described("proof")]),
            "plugin/invalid-argument",
        ),
        ("jumper", json!([described("jumper")]), "plugin/built-in"),
        (
            "proof",
            json!([{ "path": "manifest.json", "content": "not json" }]),
            "plugin/invalid-package",
        ),
        (
            "proof",
            json!([described("proof"), { "path": "../escaped.js", "content": "" }]),
            "plugin/invalid-package",
        ),
        (
            "proof",
            json!([described("proof"), { "path": "a.png", "content": "?", "encoding": "base64" }]),
            "plugin/invalid-package",
        ),
    ] {
        assert_eq!(stage(id, files.clone()).unwrap_err(), code, "{files}");
    }
    // A refused payload leaves nothing behind.
    assert_eq!(candidates(&shell), 1);
    assert!(!shell.data_dir().join("plugins/escaped.js").exists());
}

#[test]
fn an_archive_installs_its_plain_files_from_the_root_or_one_folder() {
    let shell = Shell::new();
    let stage = |name: &str, bytes: &[u8]| {
        let path = shell.user_file(name, bytes);
        shell
            .call("plugins_stage_zip", json!({ "zipPath": path }))
            .map_err(|failure| failure.code)
    };
    let described = manifest("proof", "1.0.0");
    let described = described.as_bytes();
    for prefix in ["", "proof-main/"] {
        let named = |name: &str| format!("{prefix}{name}");
        let names = [
            "manifest.json",
            "main.js",
            "assets/icon.svg",
            // None of these is a file of the plugin.
            ".env",
            "assets/.hidden/secret",
            "__MACOSX/main.js",
            "../../escaped.js",
            "C:drive.js",
            "assets/main.js:stream",
        ]
        .map(named);
        let mut entries: Vec<(&str, &[u8])> =
            names.iter().map(|n| (n.as_str(), &b"x"[..])).collect();
        entries[0].1 = described;
        entries.push(("README.md", b"beside the folder"));
        let staged = stage("plugin.zip", &archive(&entries)).unwrap();
        let root = candidates_dir(&plugins_dir(shell.app()).unwrap())
            .join(staged["token"].as_str().unwrap());
        let mut files: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        files.sort();
        let expected: &[&str] = if prefix.is_empty() {
            &["README.md", "assets", "main.js", "manifest.json"]
        } else {
            &["assets", "main.js", "manifest.json"]
        };
        assert_eq!(files, expected);
        assert_eq!(file_count(&root.join("assets")), 1);
        assert_eq!(fs::read(root.join("manifest.json")).unwrap(), described);
    }
    assert!(!shell.data_dir().join("escaped.js").exists());
    assert!(!shell.data_dir().join("plugins/escaped.js").exists());
    let staged = candidates(&shell);

    let refused = |name: &str, bytes: &[u8]| stage(name, bytes).unwrap_err();
    assert_eq!(refused("text.zip", b"not a zip"), "plugin/invalid-package");
    for entries in [
        &[("main.js", &b"x"[..])][..],
        // Deeper than one folder is not where a plugin is looked for.
        &[("a/b/manifest.json", described)],
        &[
            ("a/manifest.json", described),
            ("b/manifest.json", described),
        ],
        &[("manifest.json", b"\xff\xfe")],
        &[("manifest.json", br#"{"name":"no id"}"#)],
        &[("manifest.json", br#"{"id":"../up"}"#)],
    ] {
        assert_eq!(
            refused("plugin.zip", &archive(entries)),
            "plugin/invalid-package"
        );
    }
    assert_eq!(
        refused(
            "plugin.zip",
            &archive(&[("manifest.json", manifest("jumper", "1").as_bytes())])
        ),
        "plugin/built-in"
    );
    // Damaged past its directory: found only once extraction reaches it.
    let mut damaged = archive(&[("manifest.json", described), ("main.js", &[7; 4096])]);
    let at = damaged.windows(7).position(|w| w == b"main.js").unwrap() + 7;
    damaged[at..at + 8].fill(0xff);
    assert_eq!(refused("plugin.zip", &damaged), "plugin/invalid-package");
    assert_eq!(
        candidates(&shell),
        staged,
        "a refused archive stages nothing"
    );
    assert_eq!(
        shell.refused(
            "plugins_stage_dir",
            json!({ "srcDir": shell.user_dir().join("plugin.zip") })
        ),
        "plugin/invalid-package"
    );
    assert_eq!(
        shell.refused("plugins_stage_dir", json!({ "srcDir": shell.user_dir() })),
        "plugin/invalid-package"
    );
}
