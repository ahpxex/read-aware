//! `ra` ships inside the app, so its version is the app's (tauri.conf.json).
fn main() {
    const CONFIG: &str = "../desktop/src-tauri/tauri.conf.json";
    println!("cargo:rerun-if-changed={CONFIG}");
    println!("cargo:rerun-if-changed=build.rs");
    let config = std::fs::read_to_string(CONFIG)
        .unwrap_or_else(|error| panic!("reading {CONFIG} failed: {error}"));
    let config: serde_json::Value =
        serde_json::from_str(&config).unwrap_or_else(|error| panic!("{CONFIG}: {error}"));
    let version = config["version"].as_str().expect("the app's version");
    println!("cargo:rustc-env=READAWARE_VERSION={version}");
}
