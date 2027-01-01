//! The production CSP and the native HTTP scope only apply to packaged
//! builds: `tauri dev` and the desktop e2e suites run under `devCsp`, and the
//! fake model the agent e2e talks to sits on loopback, which every scope
//! admitted. Four fixes broke nothing in development and everything in a
//! shipped build (books would not open, reader styling vanished, AI providers
//! were blocked). These tests pin what each fix needed, on every host.

use std::collections::BTreeMap;
use std::path::PathBuf;

fn config_file(name: &str) -> serde_json::Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(name);
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()
}

/// `directive -> sources` for a CSP string.
fn directives(csp: &str) -> BTreeMap<String, Vec<String>> {
    csp.split(';')
        .map(str::split_whitespace)
        .filter_map(|mut tokens| {
            let name = tokens.next()?.to_ascii_lowercase();
            Some((name, tokens.map(str::to_string).collect()))
        })
        .collect()
}

fn production_csp() -> BTreeMap<String, Vec<String>> {
    let config = config_file("tauri.conf.json");
    directives(config["app"]["security"]["csp"].as_str().unwrap())
}

fn assert_allows(csp: &BTreeMap<String, Vec<String>>, directive: &str, sources: &[&str]) {
    let listed = csp
        .get(directive)
        .unwrap_or_else(|| panic!("the production CSP has no {directive}"));
    for source in sources {
        assert!(
            listed.iter().any(|listed| listed == source),
            "{directive} lacks {source}: {listed:?}"
        );
    }
}

/// 19f4ed04: the strict CSP, never tried in a packaged build, blocked the
/// raw-IPC channel (every book failed to open), foliate's blob: chapter
/// frames, EPUB stylesheets rewritten to blob: links and every LLM provider.
#[test]
fn production_csp_admits_ipc_book_frames_and_providers() {
    let csp = production_csp();
    // Raw IPC: without it invoke falls back to postMessage and binary
    // responses arrive as JSON arrays.
    assert_allows(&csp, "connect-src", &["ipc:", "http://ipc.localhost"]);
    // Remote and BYOK providers, local model servers, FB2 cover fetches.
    assert_allows(
        &csp,
        "connect-src",
        &[
            "https:",
            "http://localhost:*",
            "http://127.0.0.1:*",
            "blob:",
        ],
    );
    assert_allows(&csp, "frame-src", &["blob:"]);
    // And no website: a plugin's page could otherwise leave for one and take along what it knows.
    assert_eq!(
        csp["frame-src"],
        ["'self'", "blob:", "raplugin:", "http://raplugin.localhost"]
    );
    assert_allows(&csp, "style-src", &["'unsafe-inline'", "blob:"]);
}

/// The same fix kept scripts locked down: book content and remote pages must
/// never run script in the app's origin.
#[test]
fn production_csp_keeps_scripts_to_the_app_itself() {
    let csp = production_csp();
    assert_eq!(csp["default-src"], ["'self'"]);
    let scripts = &csp["script-src"];
    assert!(scripts.iter().any(|source| source == "'self'"));
    for loose in [
        "'unsafe-inline'",
        "'unsafe-eval'",
        "blob:",
        "data:",
        "https:",
        "http:",
        "*",
    ] {
        assert!(
            !scripts.iter().any(|source| source == loose),
            "script-src admits {loose}: {scripts:?}"
        );
    }
}

/// 99f4bdca: the Android emulator reaches the host's loopback (a dev relay)
/// through 10.0.2.2, the counterpart of the localhost entries.
#[test]
fn production_csp_lets_the_android_emulator_reach_the_host() {
    assert_allows(&production_csp(), "connect-src", &["http://10.0.2.2:*"]);
}

/// 4def65e6: bundled builds rewrite the CSP and add a nonce to style-src,
/// which makes browsers ignore 'unsafe-inline' — every <style> foliate
/// injects was dropped and paginated books went blank. Only style-src may
/// opt out; script-src keeps Tauri's nonce.
#[test]
fn bundled_assets_do_not_nonce_styles() {
    let config = config_file("tauri.conf.json");
    let opted_out = config["app"]["security"]["dangerousDisableAssetCspModification"]
        .as_array()
        .expect("dangerousDisableAssetCspModification must list directives, not disable all");
    let opted_out: Vec<&str> = opted_out.iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(opted_out, ["style-src"]);
}

/// The pinned CSP is what every packaged build ships: no platform config
/// replaces the security block.
#[test]
fn platform_configs_do_not_override_the_security_block() {
    for name in ["tauri.linux.conf.json", "tauri.windows.conf.json"] {
        let config = config_file(name);
        assert!(
            config["app"]["security"].is_null(),
            "{name} overrides app.security"
        );
    }
}

/// How tauri-plugin-http 2.8 (`scope::parse_url_pattern`) reads a scope
/// entry: an empty search, hash or path becomes a wildcard. The plugin keeps
/// its `Scope` type private, so the test applies the same rule with the same
/// URL Pattern implementation.
fn http_scope_pattern(entry: &str) -> urlpattern::UrlPattern {
    let mut init =
        urlpattern::UrlPatternInit::parse_constructor_string::<regex::Regex>(entry, None).unwrap();
    if init.search.as_ref().is_none_or(|search| search.is_empty()) {
        init.search = Some("*".into());
    }
    if init.hash.as_ref().is_none_or(|hash| hash.is_empty()) {
        init.hash = Some("*".into());
    }
    if init
        .pathname
        .as_ref()
        .is_none_or(|path| path.is_empty() || path == "/")
    {
        init.pathname = Some("*".into());
    }
    urlpattern::UrlPattern::parse(init, Default::default()).unwrap()
}

fn native_http_scope() -> Vec<urlpattern::UrlPattern> {
    let capability = config_file("capabilities/default.json");
    let http = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|permission| permission["identifier"] == "http:default")
        .expect("the default capability grants http:default");
    http["allow"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| http_scope_pattern(entry["url"].as_str().unwrap()))
        .collect()
}

fn scope_allows(scope: &[urlpattern::UrlPattern], url: &str) -> bool {
    let url = url::Url::parse(url).unwrap();
    scope.iter().any(|pattern| {
        pattern
            .test(urlpattern::UrlPatternMatchInput::Url(url.clone()))
            .unwrap_or_default()
    })
}

/// 7f3e85fd: the native HTTP scope matched hosts only on default ports, so a
/// custom provider at `https://host:8443/v1` was refused (#31).
#[test]
fn native_http_scope_admits_custom_provider_ports() {
    let scope = native_http_scope();
    for allowed in [
        "https://api.openai.com/v1/chat/completions",
        "https://llm.example.com:8443/v1",
        "http://llm.example.com:8080/v1/models",
        "http://192.168.1.20:8000/v1",
        "http://localhost:11434/api/chat",
        "http://127.0.0.1:1234/v1",
        "http://[::1]:18631/v1",
    ] {
        assert!(scope_allows(&scope, allowed), "{allowed} is refused");
    }
    for refused in ["ftp://files.example.com/book.epub", "file:///etc/passwd"] {
        assert!(!scope_allows(&scope, refused), "{refused} is admitted");
    }
}
