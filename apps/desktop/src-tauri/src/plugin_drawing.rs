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
const COVERS: [&str; 2] = [
    "rablob://localhost/cover/",
    "http://rablob.localhost/cover/",
];

/// The covers a page may show: those of the books its plugin may read.
#[derive(Debug, PartialEq, Eq)]
pub enum Covers {
    None,
    All,
    Of(String),
}

impl Covers {
    /// What the reader gave a plugin that reads the library (`plugin-book-access.ts`
    /// writes the map): no entry is a plugin from before there was a choice, with
    /// all books. The book that is open changes under a page while its policy does
    /// not, so a plugin given that one shows none; nor does one whose entry cannot
    /// be read.
    pub fn granted(grants: Option<&str>, plugin: &str) -> Self {
        let Some(grants) = grants else {
            return Self::All;
        };
        let Ok(serde_json::Value::Object(grants)) = serde_json::from_str(grants) else {
            return Self::None;
        };
        let Some(grant) = grants.get(plugin) else {
            return Self::All;
        };
        match (grant["mode"].as_str(), grant["bookId"].as_str()) {
            (Some("all"), _) => Self::All,
            (Some("book"), Some(book)) => Self::Of(book.to_owned()),
            _ => Self::None,
        }
    }
}

/// The policy a file of a package comes with.
pub fn content_security_policy(covers: &Covers) -> String {
    let sources = match covers {
        Covers::None => return CONTENT_SECURITY_POLICY.to_owned(),
        Covers::All => COVERS.join(" "),
        // A path without a slash at its end admits exactly itself.
        Covers::Of(book) if is_plain(book) => {
            COVERS.map(|source| format!("{source}{book}")).join(" ")
        }
        Covers::Of(_) => return CONTENT_SECURITY_POLICY.to_owned(),
    };
    CONTENT_SECURITY_POLICY.replace("img-src ", &format!("img-src {sources} "))
}

/// An id that stands in a policy as it is, and can add no source or directive to it.
fn is_plain(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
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
        let pictures = |policy: &str| {
            policy
                .split(';')
                .find(|part| part.trim().starts_with("img-src"))
                .unwrap()
                .to_owned()
        };
        assert_eq!(
            content_security_policy(&Covers::None),
            CONTENT_SECURITY_POLICY
        );
        let all = content_security_policy(&Covers::All);
        // Two more sources for pictures, and not a word else.
        assert_eq!(
            all.replace(&format!("{} ", COVERS.join(" ")), ""),
            CONTENT_SECURITY_POLICY
        );
        assert!(COVERS.iter().all(|source| pictures(&all).contains(source)));
        // A path that ends in a slash admits what is under it alone, not a book's text or fonts.
        assert!(COVERS.iter().all(|source| source.ends_with("/cover/")));
        // One book's is that address and no other.
        let one = content_security_policy(&Covers::Of("book-1".into()));
        assert!(pictures(&one).contains("rablob://localhost/cover/book-1 "));
        assert!(!pictures(&one).contains("/cover/ "));
        // What is no id says nothing in a policy.
        for odd in ["", "a b", "a;script-src *", "../font", "a/"] {
            assert_eq!(
                content_security_policy(&Covers::Of(odd.into())),
                CONTENT_SECURITY_POLICY
            );
        }
    }

    #[test]
    fn a_plugin_shows_the_covers_of_the_books_it_was_given() {
        let grants = r#"{"all":{"mode":"all"},"one":{"mode":"book","bookId":"b1"},
            "current":{"mode":"current"},"odd":{"mode":"every"},"lost":{"mode":"book"},"word":"all"}"#;
        let granted = |plugin| Covers::granted(Some(grants), plugin);
        assert_eq!(granted("all"), Covers::All);
        assert_eq!(granted("one"), Covers::Of("b1".into()));
        for none in ["current", "odd", "lost", "word"] {
            assert_eq!(granted(none), Covers::None, "{none}");
        }
        // From before there was a choice.
        assert_eq!(granted("older"), Covers::All);
        assert_eq!(Covers::granted(None, "older"), Covers::All);
        assert_eq!(Covers::granted(Some("{"), "all"), Covers::None);
        assert_eq!(Covers::granted(Some("[]"), "all"), Covers::None);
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
