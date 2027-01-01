//! What a plugin draws itself: a page of its package, shown in a frame of the app.
//!
//! The policy travels with the page's response, below anything the page can
//! say: its own opaque origin (`sandbox`, with no `allow-same-origin`), the
//! files of plugin packages, and no network of any kind. Where the frame may
//! go next is the app's own `frame-src`, which admits no website either. What
//! the page knows it can therefore tell only its plugin, whose own access the
//! reader agreed to.

/// Files the app itself gives every drawing, under a name no plugin id can have.
const HOST_PREFIX: &str = "__readaware/";

const CONTENT_SECURITY_POLICY: &str = "sandbox allow-scripts; default-src 'none'; \
script-src raplugin: http://raplugin.localhost 'wasm-unsafe-eval'; \
style-src raplugin: http://raplugin.localhost 'unsafe-inline'; \
img-src raplugin: http://raplugin.localhost data: blob:; \
font-src raplugin: http://raplugin.localhost data:; \
media-src raplugin: http://raplugin.localhost data: blob:; \
connect-src raplugin: http://raplugin.localhost; \
worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/// Where covers come from (`covers::serve_blob`), and nothing else of a book.
const COVERS: &str = "rablob://localhost/cover/ http://rablob.localhost/cover/";

/// The policy a file of a package comes with. Covers are of the library, so
/// only the pages of a plugin that may read it can show them.
pub fn content_security_policy(shows_covers: bool) -> String {
    if shows_covers {
        CONTENT_SECURITY_POLICY.replace("img-src ", &format!("img-src {COVERS} "))
    } else {
        CONTENT_SECURITY_POLICY.to_owned()
    }
}

/// Runs in every frame before its own scripts. A peer connection reaches other
/// machines past any content policy, and nothing in the app makes one.
///
/// WebView2 runs the scripts meant for the app's page in the frames below it
/// too, so there a frame is born with Tauri's command interface and the key
/// that goes with it. Neither can be taken away again, as they are defined for
/// good, but what they speak through can: requests to the command protocol are
/// refused by the policy above, and messages go by `chrome.webview`, which no
/// frame keeps.
pub const SEAL_SCRIPT: &str =
    "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) \
{ try { delete globalThis[name]; } catch {} } \
if (globalThis !== globalThis.top && globalThis.chrome?.webview) { \
try { delete globalThis.chrome.webview; } catch {} \
try { Object.defineProperty(globalThis, 'chrome', { value: undefined }); } catch {} }";

/// The file at `__readaware/<name>`: its type and text.
pub fn host_file(rel: &str) -> Option<(&'static str, &'static str)> {
    match rel.strip_prefix(HOST_PREFIX)? {
        "drawing.js" => Some(("text/javascript", include_str!("plugin_drawing/drawing.js"))),
        "drawing.css" => Some(("text/css", include_str!("plugin_drawing/drawing.css"))),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources(directive: &str) -> Vec<&'static str> {
        CONTENT_SECURITY_POLICY
            .split(';')
            .map(str::trim)
            .find_map(|part| part.strip_prefix(directive)?.strip_prefix(' '))
            .unwrap_or_else(|| panic!("no {directive}"))
            .split_whitespace()
            .collect()
    }

    #[test]
    fn a_page_keeps_to_itself_and_reaches_no_network() {
        // Scripts only, in an origin of its own: no same-origin, popups, forms or top navigation.
        assert_eq!(sources("sandbox"), ["allow-scripts"]);
        assert_eq!(sources("default-src"), ["'none'"]);
        for directive in [
            "worker-src",
            "frame-src",
            "object-src",
            "base-uri",
            "form-action",
        ] {
            assert_eq!(sources(directive), ["'none'"], "{directive}");
        }
        let packages = ["raplugin:", "http://raplugin.localhost"];
        assert_eq!(sources("connect-src"), packages);
        for directive in [
            "script-src",
            "style-src",
            "img-src",
            "font-src",
            "media-src",
        ] {
            for source in sources(directive) {
                assert!(
                    packages.contains(&source)
                        || ["data:", "blob:", "'unsafe-inline'", "'wasm-unsafe-eval'"]
                            .contains(&source),
                    "{directive} admits {source}"
                );
            }
        }
        // Text put into the page as HTML brings no script along.
        assert!(!sources("script-src").iter().any(|source| [
            "'unsafe-inline'",
            "'unsafe-eval'",
            "data:",
            "blob:"
        ]
        .contains(source)));
    }

    #[test]
    fn covers_are_shown_only_where_the_library_may_be_read() {
        assert_eq!(content_security_policy(false), CONTENT_SECURITY_POLICY);
        let policy = content_security_policy(true);
        // One more source for pictures, and not a word else.
        assert_eq!(
            policy.replace(&format!("{COVERS} "), ""),
            CONTENT_SECURITY_POLICY
        );
        let pictures = policy
            .split(';')
            .find(|part| part.trim().starts_with("img-src"))
            .unwrap();
        assert!(pictures.contains(COVERS));
        // A path that ends in a slash admits what is under it alone, not a book's text or fonts.
        assert!(COVERS.split(' ').all(|source| source.ends_with("/cover/")));
    }

    #[test]
    fn only_the_host_files_are_named_by_the_host() {
        assert_eq!(
            host_file("__readaware/drawing.js").unwrap().0,
            "text/javascript"
        );
        assert_eq!(host_file("__readaware/drawing.css").unwrap().0, "text/css");
        assert!(host_file("__readaware/other.js").is_none());
        assert!(host_file("dictionary/drawing.js").is_none());
    }
}
