//! Handing selected book text to the operating system (issue #55).
//!
//! The reader draws its own selection menu, so the system text menu never
//! appears over a book. These commands give that menu the system's text
//! services instead:
//!
//! - **macOS**: Look Up, the Dictionary popover (`showDefinitionForAttributedString:atPoint:`
//!   on the webview), which also lists the dictionaries installed into Dictionary.app.
//! - **iOS / iPadOS**: Look Up, the system dictionary (`UIReferenceLibraryViewController`,
//!   presented by `TextServicesBridge.m`).
//! - **Android**: the installed apps that accept `ACTION_PROCESS_TEXT` (offline
//!   dictionaries, translators), each its own menu item, and Share
//!   (`ACTION_SEND`) for apps that only receive shared text. `MainActivity`
//!   queries and launches them; the manifest's `<queries>` entry makes them
//!   visible under Android 11+ package visibility.
//!
//! Windows and Linux have no system dictionary to hand text to; every command
//! there reports nothing available, and the web layer offers no item.

use crate::error::CommandError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What this platform can do with selected text. The web layer offers exactly
/// these, so the menu never shows an item the host cannot perform.
#[derive(Debug, Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TextServices {
    /// The system dictionary (macOS, iOS).
    look_up: bool,
    /// The system share sheet with the text (Android).
    share: bool,
    /// Installed apps that process selected text (Android), sorted by label.
    apps: Vec<TextApp>,
}

/// An installed app that accepts `ACTION_PROCESS_TEXT`.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TextApp {
    package: String,
    activity: String,
    label: String,
    /// The launcher icon as a `data:image/png;base64,` URL, when it renders.
    icon: Option<String>,
}

/// The app to launch: `package` and `activity` from `TextApp`. Off Android the
/// command stub still deserializes it, so the fields go unread there.
#[derive(Debug, Deserialize, JsonSchema)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[serde(rename_all = "camelCase")]
pub struct TextAppTarget {
    package: String,
    activity: String,
}

/// A rectangle in CSS pixels from the webview's top-left corner.
#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
pub struct ViewportRect {
    left: f64,
    top: f64,
    /// iPad's popover points at the whole rect; macOS needs only the line's
    /// origin and height.
    #[cfg_attr(not(target_os = "ios"), allow(dead_code))]
    width: f64,
    height: f64,
}

/// The typography of the text being looked up where the reader shows it.
/// Only macOS redraws the term, so only macOS reads it.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct LookUpFont {
    /// The computed `font-family` list in order, unquoted; generic families
    /// (`serif`, `ui-monospace`) included, since a book's own fonts are web
    /// fonts AppKit cannot load and the generic is what the page falls back to.
    #[serde(default)]
    families: Vec<String>,
    /// The computed font size in CSS pixels.
    size: f64,
}

/// Look up `text` in the system dictionary. `anchor` is the text's first line
/// box; macOS redraws the term there (in `font`) under its popover, and iPad
/// points its popover at it. Where there is no system dictionary the command
/// stub still deserializes it, so its fields go unread there.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
pub struct LookUpRequest {
    text: String,
    anchor: ViewportRect,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    font: Option<LookUpFont>,
}

/// Longest text handed to the system. A dictionary or translator needs a word
/// or passage, and an Android intent extra travels through a Binder
/// transaction capped at 1 MB for the whole transaction. Windows and Linux hand
/// no text to the system, so only the tests read it there.
#[cfg_attr(
    not(any(target_os = "macos", target_os = "ios", target_os = "android")),
    allow(dead_code)
)]
const MAX_TEXT_CHARS: usize = 20_000;

#[cfg_attr(
    not(any(target_os = "macos", target_os = "ios", target_os = "android")),
    allow(dead_code)
)]
fn bounded_text(text: &str) -> Result<String, CommandError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(CommandError::internal("no text to hand to the system"));
    }
    Ok(trimmed.chars().take(MAX_TEXT_CHARS).collect())
}

// ── Capabilities ────────────────────────────────────────────────────────────

#[cfg(target_os = "macos")]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_services_list() -> Result<TextServices, CommandError> {
    Ok(TextServices {
        look_up: true,
        ..TextServices::default()
    })
}

#[cfg(target_os = "ios")]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_services_list() -> Result<TextServices, CommandError> {
    Ok(TextServices {
        look_up: LOOK_UP_BRIDGE.get().is_some(),
        ..TextServices::default()
    })
}

/// Queried on the UI thread each time: the user installs and removes apps
/// while ReadAware runs, and the web layer refreshes on resume.
#[cfg(target_os = "android")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn text_services_list(app: tauri::AppHandle) -> Result<TextServices, CommandError> {
    let json = crate::storage::on_main_thread(&app, || {
        crate::android_jni::with_activity(|env, activity| {
            let value = env
                .call_method(activity, "textProcessors", "()Ljava/lang/String;", &[])
                .map_err(|err| {
                    let failure = crate::android_jni::take_failure(env, err);
                    log::error!("textProcessors JNI call failed: {failure}");
                })
                .ok()?;
            let object = value.l().ok()?;
            if object.is_null() {
                return None;
            }
            let json = jni::objects::JString::from(object);
            let text = String::from(env.get_string(&json).ok()?);
            Some(text)
        })
    })
    .await?
    .ok_or_else(|| CommandError::internal("text processors could not be queried"))?;
    let apps: Vec<TextApp> = serde_json::from_str(&json).map_err(|err| {
        CommandError::internal(format!("text processor list is malformed: {err}"))
    })?;
    Ok(TextServices {
        look_up: false,
        share: true,
        apps,
    })
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_services_list() -> Result<TextServices, CommandError> {
    Ok(TextServices::default())
}

// ── Look Up (macOS, iOS) ────────────────────────────────────────────────────

/// Show the Dictionary popover for `text` over the webview, the way Look Up
/// appears in other Mac apps. AppKit redraws the term at the given baseline
/// origin and anchors the popover there, so the request carries the text's
/// line box and font; the baseline is placed where that font's ascent and
/// descent sit centred in the line box, as the browser lays out an inline box.
#[cfg(target_os = "macos")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn text_service_look_up(
    window: tauri::WebviewWindow,
    request: LookUpRequest,
) -> Result<(), CommandError> {
    let text = bounded_text(&request.text)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: `inner()` is the live WKWebView, and `with_webview`
            // runs this on the main thread AppKit requires.
            let shown = unsafe { mac::show_definition(webview.inner().cast(), &text, &request) };
            let _ = sender.send(shown);
        })
        .map_err(crate::tauri_error::tauri_error)?;
    receiver
        .await
        .map_err(|_| CommandError::internal("look-up task was dropped before it ran"))?
}

#[cfg(target_os = "macos")]
mod mac {
    use super::LookUpRequest;
    use crate::error::CommandError;
    use cocoa::base::{id, nil, BOOL, NO};
    use cocoa::foundation::{NSAutoreleasePool, NSPoint, NSRect, NSString};
    use objc::runtime::{Class, Sel};
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::CStr;

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSFontAttributeName: id;
    }

    // The Intel build runs on macOS releases older than some of the AppKit API
    // used here, so anything newer than the launch floor is looked up at run
    // time: a hard-linked constant missing from AppKit would stop the app from
    // launching, and an unknown selector raises. The system designs and the
    // monospaced system font arrived in 10.15, WKWebView's pageZoom in 11.

    unsafe fn responds(receiver: id, selector: Sel) -> bool {
        let responds: BOOL = msg_send![receiver, respondsToSelector: selector];
        responds != NO
    }

    fn font_class() -> id {
        class!(NSFont) as *const Class as id
    }

    /// An AppKit `NSString` constant by symbol name, when this macOS has it.
    unsafe fn appkit_constant(name: &CStr) -> Option<id> {
        let symbol = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
        if symbol.is_null() {
            return None;
        }
        let value = *symbol.cast::<id>();
        (value != nil).then_some(value)
    }

    /// A system font for a CSS generic family, at `size` points.
    unsafe fn generic_font(family: &str, size: f64) -> Option<id> {
        let design = match family.to_ascii_lowercase().as_str() {
            "sans-serif" | "system-ui" | "ui-sans-serif" | "-apple-system" => {
                return Some(msg_send![font_class(), systemFontOfSize: size]);
            }
            "monospace" | "ui-monospace" => {
                if responds(font_class(), sel!(monospacedSystemFontOfSize:weight:)) {
                    // NSFontWeightRegular is 0.0.
                    return Some(
                        msg_send![font_class(), monospacedSystemFontOfSize: size weight: 0.0f64],
                    );
                }
                let font: id = msg_send![font_class(), userFixedPitchFontOfSize: size];
                return (font != nil).then_some(font);
            }
            "serif" | "ui-serif" => appkit_constant(c"NSFontDescriptorSystemDesignSerif")?,
            "ui-rounded" => appkit_constant(c"NSFontDescriptorSystemDesignRounded")?,
            _ => return None,
        };
        let system: id = msg_send![font_class(), systemFontOfSize: size];
        let descriptor: id = msg_send![system, fontDescriptor];
        if !responds(descriptor, sel!(fontDescriptorWithDesign:)) {
            return None;
        }
        let designed: id = msg_send![descriptor, fontDescriptorWithDesign: design];
        if designed == nil {
            return None;
        }
        let font: id = msg_send![font_class(), fontWithDescriptor: designed size: size];
        (font != nil).then_some(font)
    }

    /// An installed font family (or a font's own name), at `size` points.
    unsafe fn named_font(family: &str, size: f64) -> Option<id> {
        let name = NSString::alloc(nil).init_str(family).autorelease();
        let manager: id = msg_send![class!(NSFontManager), sharedFontManager];
        let font: id = msg_send![
            manager,
            fontWithFamily: name
            traits: 0usize
            weight: 5isize
            size: size
        ];
        if font != nil {
            return Some(font);
        }
        let font: id = msg_send![font_class(), fontWithName: name size: size];
        (font != nil).then_some(font)
    }

    /// The font the page draws the text in, resolved the way the browser
    /// walks `font-family`: the first family AppKit has wins. A book's own
    /// fonts are web fonts unknown to AppKit, so the walk usually lands on an
    /// installed family or the generic the page itself falls back to; the
    /// system font only when nothing in the list resolves. Sizes are view
    /// points (`scale` maps CSS pixels to them).
    unsafe fn font_for(request: &LookUpRequest, scale: f64) -> id {
        let size = request
            .font
            .as_ref()
            .map(|font| font.size)
            .filter(|size| size.is_finite() && *size > 0.0)
            .unwrap_or_else(|| (request.anchor.height * 0.8).max(10.0))
            * scale;
        let families = request
            .font
            .as_ref()
            .map(|font| font.families.as_slice())
            .unwrap_or_default();
        for family in families {
            let family = family.trim();
            if family.is_empty() {
                continue;
            }
            if let Some(font) = generic_font(family, size).or_else(|| named_font(family, size)) {
                return font;
            }
        }
        msg_send![font_class(), systemFontOfSize: size]
    }

    pub(super) unsafe fn show_definition(
        view: id,
        text: &str,
        request: &LookUpRequest,
    ) -> Result<(), CommandError> {
        if view == nil {
            return Err(CommandError::internal("the webview is not available"));
        }
        // CSS pixels → view points: page zoom and magnification both scale.
        let page_zoom: f64 = if responds(view, sel!(pageZoom)) {
            msg_send![view, pageZoom]
        } else {
            1.0
        };
        let magnification: f64 = msg_send![view, magnification];
        let scale = page_zoom * magnification;
        let font = font_for(request, scale);
        let string = NSString::alloc(nil).init_str(text).autorelease();
        let attributes: id = msg_send![
            class!(NSDictionary),
            dictionaryWithObject: font
            forKey: NSFontAttributeName
        ];
        let attributed: id = msg_send![class!(NSAttributedString), alloc];
        let attributed: id = msg_send![attributed, initWithString: string attributes: attributes];
        let attributed: id = msg_send![attributed, autorelease];

        let anchor = request.anchor;
        let ascender: f64 = msg_send![font, ascender];
        let descender: f64 = msg_send![font, descender];
        let content_height = ascender - descender;
        let line_top = anchor.top * scale;
        let line_height = anchor.height * scale;
        let baseline_from_top = line_top + (line_height - content_height) / 2.0 + ascender;

        let flipped: BOOL = msg_send![view, isFlipped];
        let bounds: NSRect = msg_send![view, bounds];
        let y = if flipped == NO {
            bounds.size.height - baseline_from_top
        } else {
            baseline_from_top
        };
        let origin = NSPoint::new(anchor.left * scale, y);
        let () = msg_send![view, showDefinitionForAttributedString: attributed atPoint: origin];
        Ok(())
    }
}

/// `TextServicesBridge.m` registers the presenter at load time — release
/// builds strip the export table a runtime symbol lookup would need, as with
/// the other bridges. Arguments: UTF-8 text, then the anchor rect in points.
#[cfg(target_os = "ios")]
type LookUpBridge = extern "C" fn(*const std::os::raw::c_char, f64, f64, f64, f64) -> bool;

#[cfg(target_os = "ios")]
static LOOK_UP_BRIDGE: std::sync::OnceLock<LookUpBridge> = std::sync::OnceLock::new();

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn ra_register_text_look_up_bridge(bridge: LookUpBridge) {
    let _ = LOOK_UP_BRIDGE.set(bridge);
}

/// Present the system dictionary for `text`: a sheet on iPhone, a popover at
/// the text on iPad. The bridge hops to the main thread itself and returns
/// whether a window was there to present from.
#[cfg(target_os = "ios")]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_service_look_up(request: LookUpRequest) -> Result<(), CommandError> {
    let bridge = LOOK_UP_BRIDGE
        .get()
        .ok_or_else(|| CommandError::internal("the look-up bridge is not linked"))?;
    let text = bounded_text(&request.text)?;
    let text = std::ffi::CString::new(text.replace('\0', ""))
        .map_err(|err| CommandError::internal(err.to_string()))?;
    let anchor = request.anchor;
    if bridge(
        text.as_ptr(),
        anchor.left,
        anchor.top,
        anchor.width,
        anchor.height,
    ) {
        Ok(())
    } else {
        Err(CommandError::internal(
            "no window to present the dictionary from",
        ))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_service_look_up(request: LookUpRequest) -> Result<(), CommandError> {
    let _ = request;
    Err(CommandError::internal(
        "this platform has no system dictionary",
    ))
}

// ── Text processors and Share (Android) ─────────────────────────────────────

/// Launch `app` with `text` as read-only `ACTION_PROCESS_TEXT` input. The
/// activity reports `"missing"` when the app is gone (uninstalled since the
/// list was read), which the web layer answers by refreshing the list.
#[cfg(target_os = "android")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn text_service_open(
    app: tauri::AppHandle,
    target: TextAppTarget,
    text: String,
) -> Result<(), CommandError> {
    let text = bounded_text(&text)?;
    let outcome = crate::storage::on_main_thread(&app, move || {
        call_activity(
            "processText",
            &[
                target.package.as_str(),
                target.activity.as_str(),
                text.as_str(),
            ],
        )
    })
    .await?;
    activity_outcome("processText", outcome)
}

/// Offer `text` to the system share sheet (`ACTION_SEND`, text/plain), for
/// dictionaries that only receive shared text.
#[cfg(target_os = "android")]
#[crate::ipc::contract]
#[tauri::command]
pub async fn text_service_share(app: tauri::AppHandle, text: String) -> Result<(), CommandError> {
    let text = bounded_text(&text)?;
    let outcome =
        crate::storage::on_main_thread(&app, move || call_activity("shareText", &[text.as_str()]))
            .await?;
    activity_outcome("shareText", outcome)
}

/// Call a `MainActivity` method taking string arguments and returning a
/// nullable status string: `None` = done, `Some("missing")` = no such app,
/// anything else = the failure's description.
#[cfg(target_os = "android")]
fn call_activity(method: &'static str, args: &[&str]) -> Result<Option<String>, String> {
    crate::android_jni::with_activity(|env, activity| {
        let result = (|| {
            let mut strings = Vec::with_capacity(args.len());
            for arg in args {
                strings.push(env.new_string(arg).map_err(|err| err.to_string())?);
            }
            let values: Vec<jni::objects::JValue> = strings
                .iter()
                .map(|string| jni::objects::JValue::Object(&**string))
                .collect();
            let signature = format!(
                "({})Ljava/lang/String;",
                "Ljava/lang/String;".repeat(args.len())
            );
            let value = env
                .call_method(activity, method, signature, &values)
                .map_err(|err| crate::android_jni::take_failure(env, err))?;
            let object = value.l().map_err(|err| err.to_string())?;
            if object.is_null() {
                return Ok(None);
            }
            let status = jni::objects::JString::from(object);
            let status = String::from(env.get_string(&status).map_err(|err| err.to_string())?);
            Ok(Some(status))
        })();
        Some(result)
    })
    .unwrap_or_else(|| Err("the Android activity is not reachable".to_string()))
}

#[cfg(target_os = "android")]
fn activity_outcome(
    method: &str,
    outcome: Result<Option<String>, String>,
) -> Result<(), CommandError> {
    match outcome {
        Ok(None) => Ok(()),
        Ok(Some(status)) if status == "missing" => Err(CommandError::new(
            crate::error::CODE_TEXT_SERVICE_UNAVAILABLE,
            format!("{method}: the app is no longer available"),
        )),
        Ok(Some(failure)) | Err(failure) => Err(CommandError::internal(format!(
            "{method} failed: {failure}"
        ))),
    }
}

#[cfg(not(target_os = "android"))]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_service_open(target: TextAppTarget, text: String) -> Result<(), CommandError> {
    let _ = (target, text);
    Err(CommandError::new(
        crate::error::CODE_TEXT_SERVICE_UNAVAILABLE,
        "text processor apps exist only on Android",
    ))
}

#[cfg(not(target_os = "android"))]
#[crate::ipc::contract]
#[tauri::command]
pub fn text_service_share(text: String) -> Result<(), CommandError> {
    let _ = text;
    Err(CommandError::internal(
        "text sharing is offered only on Android",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_text_trims_and_caps() {
        assert_eq!(bounded_text("  word \n").unwrap(), "word");
        assert!(bounded_text(" \n\t").is_err());
        let long = "字".repeat(MAX_TEXT_CHARS + 10);
        assert_eq!(bounded_text(&long).unwrap().chars().count(), MAX_TEXT_CHARS);
    }

    #[test]
    fn look_up_request_reads_the_web_shape() {
        let request: LookUpRequest = serde_json::from_str(
            r#"{"text":"word","anchor":{"left":1,"top":2,"width":3,"height":4},"font":{"families":["Literata","Georgia","serif"],"size":18}}"#,
        )
        .unwrap();
        assert_eq!(request.text, "word");
        assert_eq!(request.anchor.height, 4.0);
        assert_eq!(
            request.font.unwrap().families,
            ["Literata", "Georgia", "serif"]
        );
        let bare: LookUpRequest = serde_json::from_str(
            r#"{"text":"word","anchor":{"left":0,"top":0,"width":0,"height":0}}"#,
        )
        .unwrap();
        assert!(bare.font.is_none());
    }

    #[test]
    fn text_apps_read_the_activity_json() {
        let apps: Vec<TextApp> = serde_json::from_str(
            r#"[{"package":"com.example.dict","activity":"com.example.dict.Lookup","label":"Dict","icon":null}]"#,
        )
        .unwrap();
        assert_eq!(apps[0].label, "Dict");
        assert!(apps[0].icon.is_none());
    }
}
