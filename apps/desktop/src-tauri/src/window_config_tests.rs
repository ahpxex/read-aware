//! The main window hands drag and drop to the page. With Tauri's own file-drop
//! handling on (its default), the native view claims every drag, so an HTML5
//! drag inside the page never starts: rearranging the menus in Customize did
//! nothing at all (a98c9604). The window is built from this config in
//! `lib.rs`, so the setting has to stay in it, on every platform's config.

use std::path::PathBuf;

fn config_file(path: &PathBuf) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn config_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn main_window_leaves_drag_and_drop_to_the_page() {
    let config = config_file(&config_dir().join("tauri.conf.json"));
    let windows = config["app"]["windows"].as_array().unwrap();
    let main = windows
        .iter()
        .find(|window| window["label"] == "main")
        .expect("tauri.conf.json declares the main window");
    assert_eq!(
        main["dragDropEnabled"],
        serde_json::Value::Bool(false),
        "the main window must not intercept drags: {main}"
    );
}

/// A platform or build config that lists windows replaces the whole list
/// when Tauri merges it, so each of its windows must keep the setting too.
#[test]
fn no_merged_config_brings_native_drop_handling_back() {
    let mut checked = 0;
    for entry in std::fs::read_dir(config_dir()).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if !(name.starts_with("tauri.") && name.ends_with(".conf.json"))
            || name == "tauri.conf.json"
        {
            continue;
        }
        checked += 1;
        let config = config_file(&path);
        let Some(windows) = config["app"]["windows"].as_array() else {
            continue;
        };
        for window in windows {
            assert_eq!(
                window["dragDropEnabled"],
                serde_json::Value::Bool(false),
                "{name} replaces the window list without keeping dragDropEnabled: false"
            );
        }
    }
    assert!(
        checked > 0,
        "no platform configs were found next to tauri.conf.json"
    );
}
