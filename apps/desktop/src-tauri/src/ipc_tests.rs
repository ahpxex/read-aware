use super::Contract;
use quote::ToTokens;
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

/// What a command variant shows the webview: its argument keys and types (the
/// handles Tauri injects are not arguments) and its return type.
fn wire_signature(function: &syn::ItemFn) -> String {
    const INJECTED: [&str; 5] = ["AppHandle", "State", "Window", "WebviewWindow", "Webview"];
    let mut parts = Vec::new();
    for input in &function.sig.inputs {
        let syn::FnArg::Typed(input) = input else {
            continue;
        };
        let syn::Type::Path(path) = &*input.ty else {
            parts.push(input.ty.to_token_stream().to_string());
            continue;
        };
        let last = path.path.segments.last().unwrap().ident.to_string();
        if INJECTED.contains(&last.as_str()) {
            continue;
        }
        let name = input.pat.to_token_stream().to_string();
        parts.push(format!(
            "{}: {}",
            name.trim_start_matches('_'),
            input.ty.to_token_stream()
        ));
    }
    format!(
        "({}) {}",
        parts.join(", "),
        function.sig.output.to_token_stream()
    )
}

/// A command compiled differently per platform (`#[cfg(target_os = …)]`
/// variants) is still one command to the webview, and the contract is
/// generated on whichever platform runs the tests: every variant takes the
/// same arguments and answers the same type, failures included, so the
/// contract is the same everywhere. iOS and Android variants are only
/// compiled in CI, never tested, so this reads the sources rather than
/// relying on each platform's own run.
#[test]
fn every_platform_variant_of_a_command_has_one_signature() {
    use std::collections::BTreeMap;
    let mut files = Vec::new();
    crate::ipc_error_codes::sources(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut variants: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    struct Commands<'a> {
        file: String,
        variants: &'a mut BTreeMap<String, Vec<(String, String)>>,
    }
    impl<'ast> syn::visit::Visit<'ast> for Commands<'_> {
        fn visit_item_fn(&mut self, function: &'ast syn::ItemFn) {
            let is_command = function.attrs.iter().any(|attr| {
                let path = attr.path();
                path.segments.len() == 2
                    && path.segments[0].ident == "tauri"
                    && path.segments[1].ident == "command"
            });
            if is_command {
                self.variants
                    .entry(function.sig.ident.to_string())
                    .or_default()
                    .push((self.file.clone(), wire_signature(function)));
            }
            syn::visit::visit_item_fn(self, function);
        }
    }
    for path in files {
        let text = fs::read_to_string(&path).unwrap();
        let file = syn::parse_file(&text).unwrap();
        syn::visit::Visit::visit_file(
            &mut Commands {
                file: path.file_name().unwrap().to_string_lossy().into_owned(),
                variants: &mut variants,
            },
            &file,
        );
    }
    let mut differing = Vec::new();
    for (name, found) in &variants {
        if found.iter().any(|(_, signature)| *signature != found[0].1) {
            let lines: Vec<String> = found
                .iter()
                .map(|(file, signature)| format!("    {file}: {signature}"))
                .collect();
            differing.push(format!("{name}:\n{}", lines.join("\n")));
        }
    }
    assert!(
        variants.len() >= crate::ipc_contract_commands().len(),
        "the scan found {} commands, fewer than the {} registered",
        variants.len(),
        crate::ipc_contract_commands().len()
    );
    assert!(
        differing.is_empty(),
        "these commands' platform variants differ; give every variant the \
         same arguments and return type (a stub returns Ok of the empty answer):\n{}",
        differing.join("\n")
    );
}
