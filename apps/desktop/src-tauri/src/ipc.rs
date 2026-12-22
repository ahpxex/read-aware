//! The IPC contract: what each command accepts and answers, and the failure
//! codes the native side can send, generated from the commands themselves.
//!
//! Every command carries `#[crate::ipc::contract]` directly above its
//! `#[tauri::command]` (the attribute lives in `src-tauri/macros`), and the
//! invoke handler and the contract are built from the same list
//! (`ipc_commands!` in lib.rs), so a registered command without one does not
//! compile. The argument and result schemas are JSON Schema (2020-12) derived
//! with `schemars` from the Rust types themselves, honouring their serde
//! attributes: arguments as serde deserializes them, results as it serializes
//! them. The failure codes are read from the sources of this crate and the
//! store (see `ipc_error_codes.rs`).
//!
//! The contract is checked in as `ipc-contract.json` next to Cargo.toml. The
//! web tests' native shell (`apps/web/tests/helpers/native-shell.ts`) checks
//! every stand-in answer, failure and call the app makes against it. The test
//! below fails when the file is stale; regenerate it with
//!
//! ```sh
//! READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::
//! ```
pub(crate) use read_aware_desktop_macros::contract;

use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request};

/// The bytes of a command whose body is binary (`invoke(name, bytes, …)`).
///
/// The desktop delivers them as they are. Android cannot: its WebView never
/// shows a request's body to the app, so Tauri sends JSON there and the bytes
/// arrive as an array of numbers. Every command with a binary body reads it
/// here, so that none works on the desktop alone.
pub(crate) fn body_bytes(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(value) => {
            Vec::deserialize(value).map_err(|error| format!("unsupported JSON body: {error}"))
        }
    }
}

#[cfg(test)]
pub(crate) use builder::Contract;

#[cfg(test)]
mod builder {
    use schemars::generate::{SchemaGenerator, SchemaSettings};
    use schemars::JsonSchema;
    use serde_json::{json, Map, Value};
    use std::collections::BTreeMap;

    /// Where the definitions of argument types and of result types live in
    /// the contract file. The two differ for the same type (an `Option` field
    /// may be left out of an argument but is always present, as `null`, in a
    /// result), so each side keeps its own.
    const ARGUMENT_DEFINITIONS: &str = "/$defs/arguments";
    const RESULT_DEFINITIONS: &str = "/$defs/results";

    /// The contract as the commands describe themselves into it.
    pub(crate) struct Contract {
        arguments: SchemaGenerator,
        results: SchemaGenerator,
        commands: BTreeMap<&'static str, Value>,
    }

    impl Contract {
        pub(crate) fn new() -> Self {
            let settings = |path: &str| {
                SchemaSettings::draft2020_12().with(|settings| {
                    settings.definitions_path = path.to_owned().into();
                    settings.meta_schema = None;
                })
            };
            Self {
                arguments: settings(ARGUMENT_DEFINITIONS)
                    .for_deserialize()
                    .into_generator(),
                results: settings(RESULT_DEFINITIONS)
                    .for_serialize()
                    .into_generator(),
                commands: BTreeMap::new(),
            }
        }

        pub(crate) fn command(&mut self, name: &'static str) -> Command<'_> {
            Command {
                contract: self,
                name,
                arguments: Map::new(),
                required: Vec::new(),
                raw_body: false,
                channels: Map::new(),
                result: None,
                failure: None,
            }
        }

        /// The contract file's content: the failure codes, the commands, and
        /// the definitions their schemas refer to.
        pub(crate) fn into_json(mut self, error_codes: Vec<String>) -> Value {
            let mut arguments = Value::Object(self.arguments.take_definitions(true));
            let mut results = Value::Object(self.results.take_definitions(true));
            // Definitions are only ever used through a `$ref`, in place.
            close_definitions(&mut arguments);
            close_definitions(&mut results);
            json!({
                "$comment": "Generated from the desktop crate's Tauri commands by `READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::` (src/ipc.rs). Do not edit.",
                "errorCodes": error_codes,
                "commands": self.commands,
                "$defs": { "arguments": arguments, "results": results },
            })
        }
    }

    /// One command, as its `#[contract]` describes it.
    pub(crate) struct Command<'a> {
        contract: &'a mut Contract,
        name: &'static str,
        arguments: Map<String, Value>,
        required: Vec<String>,
        raw_body: bool,
        channels: Map<String, Value>,
        result: Option<Value>,
        failure: Option<&'static str>,
    }

    impl Command<'_> {
        /// An argument the webview passes under `key`.
        pub(crate) fn arg<T: ?Sized + JsonSchema>(&mut self, key: &str, required: bool) {
            let schema = self.contract.arguments.subschema_for::<T>().to_value();
            self.arguments.insert(key.to_owned(), schema);
            if required {
                self.required.push(key.to_owned());
            }
        }

        /// A `tauri::ipc::Channel` the webview passes under `key`: on the
        /// wire its id (`__CHANNEL__:<n>`), and the command streams
        /// `Message`s back through it.
        pub(crate) fn channel<Message: ?Sized + JsonSchema>(&mut self, key: &str) {
            self.arguments.insert(
                key.to_owned(),
                json!({ "type": "string", "pattern": "^__CHANNEL__:[0-9]+$" }),
            );
            self.required.push(key.to_owned());
            let message = self.contract.results.subschema_for::<Message>().to_value();
            self.channels.insert(key.to_owned(), message);
        }

        /// The command reads the call's raw body (`tauri::ipc::Request`):
        /// bytes, with what they are for in the request headers.
        pub(crate) fn raw_body(&mut self) {
            self.raw_body = true;
        }

        pub(crate) fn returns<T: ?Sized + JsonSchema>(&mut self) {
            self.result = Some(self.contract.results.subschema_for::<T>().to_value());
        }

        /// The command answers raw bytes (`tauri::ipc::Response`).
        pub(crate) fn returns_raw(&mut self) {
            self.result = Some(json!("bytes"));
        }

        /// It fails with a `CommandError`: `{ code, message }`.
        pub(crate) fn fails_with_code(&mut self) {
            self.failure = Some("coded");
        }

        /// It cannot fail (no `Result`).
        pub(crate) fn infallible(&mut self) {
            self.failure = Some("never");
        }

        pub(crate) fn finish(self) {
            let mut entry = Map::new();
            if self.raw_body {
                assert!(
                    self.arguments.is_empty(),
                    "{} reads a raw body and named arguments; the webview sends one or the other",
                    self.name
                );
                entry.insert("body".into(), json!("bytes"));
            } else {
                let mut arguments = json!({
                    "type": "object",
                    "properties": self.arguments,
                    "required": self.required,
                });
                close(&mut arguments, false);
                entry.insert("arguments".into(), arguments);
            }
            if !self.channels.is_empty() {
                let mut channels = Value::Object(self.channels);
                if let Value::Object(channels) = &mut channels {
                    for message in channels.values_mut() {
                        close(message, false);
                    }
                }
                entry.insert("channels".into(), channels);
            }
            let mut result = self.result.expect("the contract macro states every result");
            close(&mut result, false);
            if result == json!("bytes") {
                entry.insert("response".into(), result);
            } else {
                entry.insert("result".into(), result);
            }
            entry.insert(
                "failure".into(),
                json!(self
                    .failure
                    .expect("the contract macro states every failure")),
            );
            let previous = self
                .contract
                .commands
                .insert(self.name, Value::Object(entry));
            assert!(previous.is_none(), "{} is registered twice", self.name);
        }
    }

    const ANNOTATIONS: &[&str] = &[
        "title",
        "description",
        "default",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "$comment",
    ];
    /// Keywords whose subschemas apply to the same value as the schema holding
    /// them: what they evaluate counts as evaluated by that schema.
    const IN_PLACE: &[&str] = &["allOf", "anyOf", "oneOf", "if", "then", "else", "not"];
    /// Keywords whose subschemas apply to a member of the value.
    const MEMBER_MAPS: &[&str] = &["properties", "patternProperties", "$defs"];
    const MEMBER_SCHEMAS: &[&str] = &[
        "items",
        "prefixItems",
        "contains",
        "additionalProperties",
        "unevaluatedItems",
        "propertyNames",
    ];

    /// Serde writes only the fields a type has, and the contract holds the
    /// webview to the same: an object may carry no property its schema does
    /// not name. Added as `unevaluatedProperties: false` where a value is
    /// described as a whole, never inside an in-place subschema (a `oneOf`
    /// branch, a referenced definition): there the enclosing schema adds
    /// properties of its own (an enum's tag, a flattened struct's fields),
    /// and only the whole sees every property.
    fn close(schema: &mut Value, in_place: bool) {
        let Value::Object(object) = schema else {
            return;
        };
        // Annotations say nothing about the shape; doc comments and serde
        // defaults change without changing what crosses the bridge.
        for annotation in ANNOTATIONS {
            object.remove(*annotation);
        }
        for (keyword, value) in object.iter_mut() {
            let keyword = keyword.as_str();
            if IN_PLACE.contains(&keyword) {
                match value {
                    Value::Array(branches) => {
                        branches.iter_mut().for_each(|branch| close(branch, true))
                    }
                    branch => close(branch, true),
                }
            } else if MEMBER_MAPS.contains(&keyword) {
                if let Value::Object(members) = value {
                    members.values_mut().for_each(|member| close(member, false));
                }
            } else if MEMBER_SCHEMAS.contains(&keyword) {
                match value {
                    Value::Array(items) => items.iter_mut().for_each(|item| close(item, false)),
                    item => close(item, false),
                }
            }
        }
        let describes_members = ["properties", "$ref", "allOf", "anyOf", "oneOf"]
            .iter()
            .any(|keyword| object.contains_key(*keyword));
        let open = object.contains_key("additionalProperties")
            || object.contains_key("unevaluatedProperties");
        if !in_place && describes_members && !open {
            object.insert("unevaluatedProperties".into(), Value::Bool(false));
        }
    }

    fn close_definitions(definitions: &mut Value) {
        if let Value::Object(definitions) = definitions {
            definitions
                .values_mut()
                .for_each(|definition| close(definition, true));
        }
    }
}

#[cfg(test)]
#[path = "ipc_tests.rs"]
mod tests;
