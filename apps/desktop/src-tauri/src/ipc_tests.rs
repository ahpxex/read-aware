use super::Contract;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

fn contract_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("ipc-contract.json")
}

fn generated() -> Value {
    let mut contract = Contract::new();
    for describe in crate::ipc_contract_commands() {
        describe(&mut contract);
    }
    contract.into_json(crate::ipc_error_codes::native_error_codes())
}

/// The checked-in contract is what the commands say today. Regenerate it with
/// `READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::`
/// after changing a command's signature, a type it takes or answers, or a
/// failure code; the web tests check their native stand-ins against it.
#[test]
fn the_checked_in_contract_is_current() {
    let text = serde_json::to_string_pretty(&generated()).unwrap() + "\n";
    let path = contract_path();
    if std::env::var_os("READAWARE_WRITE_IPC_CONTRACT").is_some() {
        fs::write(&path, &text).unwrap();
        return;
    }
    // A checkout may have turned the line endings into CRLF.
    let current = fs::read_to_string(&path)
        .unwrap_or_default()
        .replace("\r\n", "\n");
    assert!(
        current == text,
        "{} is stale. Regenerate it with \
         `READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::` \
         and run the web tests against it (`cd apps/web && bun test`).",
        path.display()
    );
}

/// Every command in the contract is one the invoke handler serves: a command
/// is registered once, and its arguments are an object of named keys or a raw
/// body.
#[test]
fn every_registered_command_is_described_once() {
    let contract = generated();
    let commands = contract["commands"].as_object().unwrap();
    assert_eq!(commands.len(), crate::ipc_contract_commands().len());
    for (name, command) in commands {
        assert!(
            command.get("arguments").is_some() != command.get("body").is_some(),
            "{name} needs arguments or a body"
        );
        assert!(
            command.get("result").is_some() != command.get("response").is_some(),
            "{name} needs a result or a response"
        );
    }
}
