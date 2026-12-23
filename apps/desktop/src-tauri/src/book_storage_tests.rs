//! The mover at work under the running app's commands.
use super::*;
use crate::test_shell::{epub, Shell};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn read(shell: &Shell) -> Value {
    shell.call("book_storage_read", json!({})).unwrap()
}

fn choose(shell: &Shell, folder: &Path) {
    let data_dir = shell.data_dir();
    shell.db(|conn| storage::choose_book_folder(conn, &data_dir, folder).unwrap());
    shell.app().state::<BookMover>().poke();
}

/// Wait until the state the settings page reads satisfies `done`.
fn until(shell: &Shell, done: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let state = read(shell);
        if done(&state) {
            return state;
        }
        assert!(Instant::now() < deadline, "still {state}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn settled(state: &Value) -> bool {
    state["location"]["waitingBooks"] == 0 && state["moving"] == false
}

fn file(folder: &Path, book: &str) -> PathBuf {
    folder
        .join("ReadAware Books")
        .join(storage::blob_file_name(&format!("bookfile:{book}")))
}

fn bytes(shell: &Shell, book: &str) -> Vec<u8> {
    shell
        .bytes("get_blob", json!({ "key": format!("bookfile:{book}") }))
        .unwrap()
}

#[test]
fn books_follow_to_the_chosen_folder_and_new_ones_go_there() {
    let shell = Shell::new();
    start(shell.app().clone());
    let one = shell.import("one.epub", &epub("One"));
    let original = bytes(&shell, &one);
    let drive = shell.user_dir().join("drive");
    std::fs::create_dir_all(&drive).unwrap();

    choose(&shell, &drive);
    let state = until(&shell, settled);
    assert_eq!(
        state["location"]["folder"],
        json!(drive.join("ReadAware Books"))
    );
    assert!(file(&drive, &one).exists());
    assert_eq!(bytes(&shell, &one), original);
    let two = shell.import("two.epub", &epub("Two"));
    assert!(file(&drive, &two).exists());

    shell.call("book_storage_use_library", json!({})).unwrap();
    let state = until(&shell, settled);
    assert_eq!(state["location"]["folder"], Value::Null);
    assert_eq!(bytes(&shell, &one), original);
}

#[test]
fn a_paused_move_waits_and_a_lost_folder_can_be_given_up() {
    let shell = Shell::new();
    let one = shell.import("one.epub", &epub("One"));
    let drive = shell.user_dir().join("drive");
    std::fs::create_dir_all(&drive).unwrap();
    choose(&shell, &drive);
    let paused = shell
        .call("book_storage_pause", json!({ "paused": true }))
        .unwrap();
    assert_eq!(paused["location"]["paused"], true);
    // Started paused: the first pass must leave the book alone.
    start(shell.app().clone());
    std::thread::sleep(Duration::from_millis(300));
    shell.app().state::<BookMover>().poke();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(read(&shell)["location"]["waitingBooks"], 1);
    shell
        .call("book_storage_pause", json!({ "paused": false }))
        .unwrap();
    until(&shell, settled);

    std::fs::rename(drive.join("ReadAware Books"), drive.join("away")).unwrap();
    let state = read(&shell);
    assert_eq!(state["location"]["reachable"], false);
    assert_eq!(state["location"]["unreachableBooks"], 1);
    let key = json!({ "key": format!("bookfile:{one}") });
    assert_eq!(
        shell.refused("get_blob", key.clone()),
        storage::CODE_BOOK_STORAGE_UNAVAILABLE
    );
    shell.call("book_storage_use_library", json!({})).unwrap();
    let state = shell.call("book_storage_give_up", json!({})).unwrap();
    assert_eq!(state["location"]["unreachableBooks"], 0);
    assert_eq!(shell.bytes("get_blob", key).unwrap(), b"");
}
