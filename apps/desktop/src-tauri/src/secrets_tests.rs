use super::KV_PREFIX;
use crate::test_shell::Shell;
use serde_json::{json, Value};

fn set(shell: &Shell, key: &str, value: &str) {
    shell
        .call(
            "secret_set",
            json!({ "key": key, "value": value, "roam": false }),
        )
        .unwrap();
}

fn get(shell: &Shell, key: &str) -> Value {
    shell.call("secret_get", json!({ "key": key })).unwrap()
}

fn keys(shell: &Shell, prefix: &str) -> Value {
    shell
        .call("secret_keys", json!({ "prefix": prefix }))
        .unwrap()
}

#[test]
fn a_secret_is_read_back_and_never_stored_as_it_was_typed() {
    let shell = Shell::new();
    assert_eq!(get(&shell, "ai:one"), Value::Null);
    set(&shell, "ai:one", "sk-very-secret");
    assert_eq!(get(&shell, "ai:one"), "sk-very-secret");
    set(&shell, "ai:one", "sk-replaced");
    assert_eq!(get(&shell, "ai:one"), "sk-replaced");
    let stored: Vec<(String, String)> = shell.db(|conn| {
        conn.prepare("SELECT key, value_json FROM app_kv")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    });
    let (_, sealed) = stored
        .iter()
        .find(|(key, _)| key == &format!("{KV_PREFIX}ai:one"))
        .unwrap();
    assert!(!sealed.contains("sk-"), "{sealed}");
    shell
        .call("secret_delete", json!({ "key": "ai:one", "roam": false }))
        .unwrap();
    assert_eq!(get(&shell, "ai:one"), Value::Null);
}

#[test]
fn a_listing_names_exactly_the_slots_of_its_family() {
    let shell = Shell::new();
    for key in ["ai_key:b", "ai_key:a", "ai-key:c", "AI_KEY:d", "other"] {
        set(&shell, key, "value");
    }
    shell
        .db(|conn| {
            conn.execute(
                "INSERT INTO app_kv (key, value_json, updated_at) VALUES ('ai_key:plain', '1', '')",
                [],
            )
        })
        .unwrap();
    assert_eq!(keys(&shell, "ai_key:"), json!(["ai_key:a", "ai_key:b"]));
    assert_eq!(keys(&shell, "%"), json!([]));
    assert_eq!(keys(&shell, "none"), json!([]));
    assert_eq!(keys(&shell, "").as_array().unwrap().len(), 5);
}

/// An unreadable credential is a failure the app can retry, never an absent
/// one it would ask the user to type again.
#[test]
fn an_unreadable_secret_is_an_error_not_an_empty_slot() {
    let shell = Shell::new();
    set(&shell, "ai:one", "sk-very-secret");
    shell
        .db(|conn| {
            conn.execute(
                "UPDATE app_kv SET value_json = 'damaged' WHERE key = ?1",
                [format!("{KV_PREFIX}ai:one")],
            )
        })
        .unwrap();
    assert!(shell
        .call("secret_get", json!({ "key": "ai:one" }))
        .is_err());
}
