use std::path::Path;

fn main() {
    // app_environment.rs reads this at compile time; a change must rebuild.
    println!("cargo:rerun-if-env-changed=READAWARE_ACCEPTANCE_IDENTITY");
    require_embedded_directories();
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        embed_windows_manifest();
        let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
        let attributes = tauri_build::Attributes::new().windows_attributes(windows);
        if let Err(error) = tauri_build::try_build(attributes) {
            println!("{error:#}");
            std::process::exit(1);
        }
    } else {
        tauri_build::build()
    }
}

/// Link the application manifest into every Windows binary, the library's
/// unit tests included. Tauri 2.7's build script gives it to the app alone,
/// and a test binary that reaches Tauri's menus or dialogs does not start
/// without Common Controls 6 (STATUS_ENTRYPOINT_NOT_FOUND). It is Tauri's own
/// default manifest, passed to the linker as Tauri does for its own tests;
/// tauri-build 2.8 links it into all targets itself, and this goes then.
fn embed_windows_manifest() {
    const MANIFEST: &str = "windows/app.manifest";
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(MANIFEST);
    println!("cargo:rerun-if-changed={MANIFEST}");
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", path.display());
    // Nothing beyond that file: the linker would add a UAC section of its own.
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
}

/// The built-in plugins are embedded from `plugins/<id>/dist` by the
/// `include_dir!` lines of `src/plugin_bundled.rs`. Those directories are
/// build output and not in git, so a fresh checkout has none until the
/// plugins are built; `tauri dev` and `tauri build` do it first. Say so here,
/// where the fix can be named, instead of leaving it to the embedding
/// macro's "not a directory". The paths are read from those lines
/// themselves, so there is no second list to keep in step.
fn require_embedded_directories() {
    const SOURCE: &str = "src/plugin_bundled.rs";
    const EMBEDDED: &str = "\"$CARGO_MANIFEST_DIR/";
    let crate_root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let source = std::fs::read_to_string(crate_root.join(SOURCE))
        .unwrap_or_else(|error| panic!("reading {SOURCE} failed: {error}"));
    let missing: Vec<&str> = source
        .split(EMBEDDED)
        .skip(1)
        .filter_map(|rest| rest.split('"').next())
        .filter(|relative| !crate_root.join(relative).is_dir())
        .map(|relative| relative.trim_start_matches("../"))
        .collect();
    if !missing.is_empty() {
        panic!(
            "embedded plugin output is missing: {}. It is build output, not in git. \
             Run `bun run --filter @read-aware/desktop prepare:plugins` from the repository root.",
            missing.join(", ")
        );
    }
}
