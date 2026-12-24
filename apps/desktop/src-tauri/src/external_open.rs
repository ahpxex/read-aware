//! "Open with ReadAware" requests arriving from the OS: file paths in the
//! launch argv (Windows/Linux file associations), the argv of a second-instance
//! launch relayed by the single-instance plugin, macOS Apple Events, the files
//! iOS copies into the app and the intents Android sends it (both, like the
//! Apple Events, `RunEvent::Opened`). Files park in a queue because the webview
//! may not be mounted yet when they arrive; the frontend drains the queue once
//! on boot and again on every `external-open-request` ping, so no ordering
//! between the two sides can drop a request.

use schemars::JsonSchema;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::CommandError;
use tauri::{AppHandle, Emitter, Manager};

/// Simple book suffixes registered with the OS. The file picker additionally
/// admits ZIP candidates; external opening only admits the `.fb2.zip` suffix.
pub(crate) const BOOK_EXTENSIONS: [&str; 23] = [
    "epub", "mobi", "prc", "azw3", "azw", "kf8", "fb2", "fbz", "cbz", "cbr", "cb7", "cbt", "txt",
    "html", "htm", "pdf", "text", "xhtml", "md", "markdown", "docx", "odt", "rtf",
];

#[derive(serde::Serialize, Debug, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenBatch {
    epoch: String,
    files: Vec<ExternalOpenFile>,
}

/// One document the OS handed over.
#[derive(serde::Serialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenFile {
    /// A file path, or on Android the `content://` URI of a document.
    path: String,
    /// What to call it when the path does not say: a `content://` URI names
    /// nothing, its provider does.
    name: Option<String>,
    /// Its size, when whoever handed it over knew.
    size: Option<u64>,
}

impl From<String> for ExternalOpenFile {
    fn from(path: String) -> Self {
        Self {
            path,
            name: None,
            size: None,
        }
    }
}

struct QueueState {
    enabled: Option<bool>,
    epoch: String,
    files: Vec<ExternalOpenFile>,
}

impl QueueState {
    fn publish(&mut self, enabled: bool) {
        if self.enabled != Some(enabled) {
            self.epoch = uuid::Uuid::new_v4().to_string();
            self.enabled = Some(enabled);
        }
        if !enabled {
            self.files.clear();
        }
    }
}

/// Policy publication and draining share a lock, including at cold start.
pub struct ExternalOpenQueue(Mutex<QueueState>);

impl ExternalOpenQueue {
    pub fn new(paths: Vec<String>) -> Self {
        Self(Mutex::new(QueueState {
            enabled: None,
            epoch: uuid::Uuid::new_v4().to_string(),
            files: paths.into_iter().map(ExternalOpenFile::from).collect(),
        }))
    }

    pub(crate) fn publish(&self, enabled: bool) -> Result<(), CommandError> {
        self.0.lock()?.publish(enabled);
        Ok(())
    }

    pub(crate) fn commit<T>(
        &self,
        enabled: bool,
        reset: bool,
        persist: impl FnOnce() -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        let mut state = self.0.lock()?;
        let result = persist()?;
        state.publish(enabled);
        if reset {
            state.files.clear();
            state.epoch = uuid::Uuid::new_v4().to_string();
        }
        Ok(result)
    }

    fn park(&self, files: Vec<ExternalOpenFile>) -> Result<bool, CommandError> {
        let mut state = self.0.lock()?;
        if files.is_empty() || state.enabled == Some(false) {
            return Ok(false);
        }
        state.files.extend(files);
        Ok(state.enabled == Some(true))
    }

    fn take(&self) -> Result<ExternalOpenBatch, CommandError> {
        let mut state = self.0.lock()?;
        if state.enabled.is_none() {
            return Err(CommandError::new(
                "settings/unavailable",
                "External file policy has not loaded",
            ));
        }
        Ok(ExternalOpenBatch {
            epoch: state.epoch.clone(),
            files: std::mem::take(&mut state.files),
        })
    }

    fn is_current(&self, epoch: &str) -> Result<bool, CommandError> {
        let state = self.0.lock()?;
        Ok(state.enabled == Some(true) && state.epoch == epoch)
    }

    /// Admission is the import's start boundary. Once accepted, staging may
    /// finish without holding this lock across file I/O or acquiring Db under it.
    pub(crate) fn admit(&self, epoch: &str) -> Result<(), CommandError> {
        if self.is_current(epoch)? {
            Ok(())
        } else {
            Err(CommandError::new(
                "ui/unavailable",
                "External file request was revoked before native import admission",
            ))
        }
    }
}

pub fn is_book_path(path: &Path) -> bool {
    if path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().ends_with(".fb2.zip"))
    {
        return true;
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            BOOK_EXTENSIONS
                .iter()
                .any(|known| known.eq_ignore_ascii_case(ext))
        })
}

/// The deep-link plugin also forwards file:// Apple Events. Only application
/// links may bypass the file-intake policy to bring the window forward.
pub fn is_app_link_scheme(scheme: &str) -> bool {
    matches!(scheme, "readaware" | "readaware-dev")
}

/// Book files among raw launch/relaunch args. Skips flags and anything that is
/// not an existing file; relative paths resolve against `cwd` (the SECOND
/// instance's working directory when relayed by single-instance, not ours).
/// Accepts `args_os`-shaped values: a non-Unicode name parks as a lossy path
/// (its import fails with an error) instead of panicking `env::args`' caller.
pub fn collect_book_paths<I, S>(args: I, cwd: Option<&Path>) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.into_iter()
        .filter_map(|arg| {
            let arg = arg.as_ref();
            if arg.is_empty() || arg.as_encoded_bytes().starts_with(b"-") {
                return None;
            }
            let raw = match arg.to_str() {
                Some(text)
                    if text
                        .get(..5)
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file:")) =>
                {
                    tauri::Url::parse(text).ok()?.to_file_path().ok()?
                }
                _ => PathBuf::from(arg),
            };
            let path = match (raw.is_absolute(), cwd) {
                (false, Some(cwd)) => cwd.join(raw),
                _ => raw,
            };
            (is_book_path(&path) && path.is_file()).then(|| path.to_string_lossy().into_owned())
        })
        .collect()
}

/// The documents of a `RunEvent::Opened`: macOS file associations, a file
/// opened in or shared to ReadAware on iOS, an open or share intent on Android
/// (cold and warm start alike). Links to the app itself arrive the same way and
/// belong to the deep-link plugin.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn park_opened(app: &AppHandle, urls: &[tauri::Url]) {
    let files = urls
        .iter()
        .filter_map(|url| url.to_file_path().ok())
        .filter(|path| is_book_path(path));
    #[cfg(target_os = "ios")]
    let files = files.map(|path| ios_inbox::take_over(app, path));
    park(
        app,
        files
            .map(|path| ExternalOpenFile::from(path.to_string_lossy().into_owned()))
            .collect(),
    );
}

/// Android names a document by its provider's URI, so what it is called and how
/// big it is are asked for here, off the event loop: a provider answers in its
/// own time. The intent filters already said it is a book; one whose provider
/// does not name it is judged by its content, like any import.
#[cfg(target_os = "android")]
pub fn park_opened(app: &AppHandle, urls: &[tauri::Url]) {
    let documents: Vec<String> = urls
        .iter()
        .filter(|url| matches!(url.scheme(), "content" | "file"))
        .map(ToString::to_string)
        .collect();
    if documents.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let files = documents.into_iter().map(describe_document).collect();
        park(&app, files);
    });
}

#[cfg(target_os = "android")]
fn describe_document(uri: String) -> ExternalOpenFile {
    let described = crate::android_jni::with_activity(|env, activity| {
        let argument = jni::objects::JObject::from(env.new_string(&uri).ok()?);
        let line = env
            .call_method(
                activity,
                "describeDocument",
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[jni::objects::JValue::Object(&argument)],
            )
            .and_then(|value| value.l())
            .and_then(|text| Ok(String::from(env.get_string(&text.into())?)));
        line.map_err(|error| {
            let failure = crate::android_jni::take_failure(env, error);
            log::warn!("Describing an opened document failed: {failure}");
        })
        .ok()
    });
    match described {
        Some(line) => parse_described(uri, &line),
        None => ExternalOpenFile::from(uri),
    }
}

/// `MainActivity.describePick`'s line, "<uri>\t<name>\t<size>": an empty name
/// and a negative size are what the provider would not say.
#[cfg(any(target_os = "android", test))]
fn parse_described(uri: String, line: &str) -> ExternalOpenFile {
    let mut fields = line.split('\t').skip(1);
    ExternalOpenFile {
        path: uri,
        name: fields
            .next()
            .filter(|name| !name.is_empty())
            .map(str::to_owned),
        size: fields.next().and_then(|size| size.parse().ok()),
    }
}

/// iOS copies a document opened from or shared by another app into an inbox of
/// the app's container, which is the app's to empty: `tmp/<bundle id>-Inbox`
/// from the share sheet, `Documents/Inbox` from "Open in". Each copy moves to a cache directory on arrival, and
/// that directory is emptied at every launch, before anything can arrive: a
/// book is in the library by then, or its import failed and was reported.
#[cfg(any(target_os = "ios", test))]
pub mod ios_inbox {
    use std::path::{Path, PathBuf};

    #[cfg(target_os = "ios")]
    const DIR: &str = "opened-books";

    #[cfg(target_os = "ios")]
    pub fn empty(app: &tauri::AppHandle) {
        match crate::native_path::private_cache_dir(app, DIR) {
            Ok(dir) => empty_dir(&dir),
            Err(error) => log::warn!("Emptying the opened books' cache failed: {error}"),
        }
    }

    #[cfg(target_os = "ios")]
    pub fn take_over(app: &tauri::AppHandle, path: PathBuf) -> PathBuf {
        match crate::native_path::private_cache_dir(app, DIR) {
            Ok(dir) => move_out(&path, &dir),
            Err(error) => {
                log::warn!("Locating the opened books' cache failed: {error}");
                path
            }
        }
    }

    pub(super) fn empty_dir(dir: &Path) {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => log::warn!("Emptying the opened books' cache failed: {error}"),
        }
    }

    fn is_inbox(dir: &Path) -> bool {
        let in_tmp = dir
            .parent()
            .is_some_and(|container| container.ends_with("tmp"));
        let name = dir.file_name().and_then(std::ffi::OsStr::to_str);
        dir.ends_with("Documents/Inbox")
            || (in_tmp && name.is_some_and(|name| name.ends_with("-Inbox")))
    }

    /// Where the file is from now on; where it was, if it is not a copy in the
    /// app's inbox or would not move.
    pub(super) fn move_out(path: &Path, dir: &Path) -> PathBuf {
        let in_inbox = path.parent().is_some_and(is_inbox);
        let Some(name) = path.file_name().filter(|_| in_inbox) else {
            return path.to_path_buf();
        };
        // A directory of its own keeps its name, which the book is called by.
        let target = dir.join(uuid::Uuid::new_v4().to_string());
        let moved = std::fs::create_dir_all(&target)
            .and_then(|()| std::fs::rename(path, target.join(name)));
        match moved {
            Ok(()) => target.join(name),
            Err(error) => {
                log::warn!("Moving an opened book out of the inbox failed: {error}");
                path.to_path_buf()
            }
        }
    }
}

/// `park` for launch arguments, which are always file paths.
#[cfg(desktop)]
pub fn park_paths(app: &AppHandle, paths: Vec<String>) {
    park(app, paths.into_iter().map(ExternalOpenFile::from).collect());
}

/// Park files for the webview and ping it. Also surfaces the main window —
/// every caller is a "user just asked the OS to open a book" moment. (A phone
/// brings the app forward itself; its WebviewWindow has no show/set_focus.)
fn park(app: &AppHandle, files: Vec<ExternalOpenFile>) {
    let queue = app.state::<ExternalOpenQueue>();
    match queue.park(files) {
        Ok(true) => {}
        Ok(false) => return,
        Err(error) => {
            log::error!("Accepting external files failed: {error}");
            return;
        }
    }
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    // A not-yet-mounted frontend misses this and drains on boot instead.
    let _ = app.emit("external-open-request", ());
}

/// Drain the parked queue. The frontend owns dedupe/import from here.
#[crate::ipc::contract]
#[tauri::command]
pub fn external_open_take(
    state: tauri::State<'_, ExternalOpenQueue>,
) -> Result<ExternalOpenBatch, CommandError> {
    state.take()
}

#[crate::ipc::contract]
#[tauri::command]
pub fn external_open_is_current(
    state: tauri::State<'_, ExternalOpenQueue>,
    epoch: String,
) -> Result<bool, CommandError> {
    state.is_current(&epoch)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> ExternalOpenFile {
        ExternalOpenFile::from(path.to_string())
    }

    #[test]
    fn desktop_url_field_codes_deliver_decoded_local_file_paths() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("100% new book.epub");
        std::fs::write(&book, b"test").unwrap();
        let uri = tauri::Url::from_file_path(&book).unwrap();
        assert_eq!(
            collect_book_paths(
                [
                    uri.as_str(),
                    "https://example.com/book.epub",
                    "file:////missing.epub"
                ],
                None
            ),
            vec![book.to_string_lossy().to_string()]
        );
    }

    #[test]
    fn native_import_admission_rejects_revoked_batches_even_after_reopening() {
        let queue = ExternalOpenQueue::new(vec!["cold.epub".into()]);
        queue.publish(true).unwrap();
        let batch = queue.take().unwrap();
        queue.admit(&batch.epoch).unwrap();
        queue.commit(false, false, || Ok(())).unwrap();
        assert_eq!(
            queue.admit(&batch.epoch).unwrap_err().code,
            "ui/unavailable"
        );
        queue.commit(true, false, || Ok(())).unwrap();
        assert!(queue.admit(&batch.epoch).is_err());
        queue.admit(&queue.take().unwrap().epoch).unwrap();
    }

    #[test]
    fn an_android_document_carries_what_its_provider_says_of_it() {
        let uri = "content://provider/document/31";
        let described = |line: &str| parse_described(uri.into(), line);
        assert_eq!(
            described(&format!("{uri}\tWalden.epub\t2048")),
            ExternalOpenFile {
                path: uri.into(),
                name: Some("Walden.epub".into()),
                size: Some(2048),
            }
        );
        assert_eq!(
            described(&format!("{uri}\t\t-1")),
            ExternalOpenFile::from(uri.to_string())
        );
    }

    #[test]
    fn a_book_copied_into_the_ios_inbox_moves_out_and_is_gone_after_the_next_launch() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("cache");
        for inbox in ["Documents/Inbox", "tmp/com.readaware.app-Inbox"] {
            let inbox = root.path().join(inbox);
            std::fs::create_dir_all(&inbox).unwrap();
            let copied = inbox.join("Walden.epub");
            std::fs::write(&copied, b"book").unwrap();

            let moved = ios_inbox::move_out(&copied, &cache);
            assert!(!copied.exists());
            assert_eq!(moved.file_name().unwrap(), "Walden.epub");
            assert_eq!(std::fs::read(&moved).unwrap(), b"book");
        }
        // A file that is not a copy of the app's own stays where it is.
        let elsewhere = root.path().join("Emma.epub");
        std::fs::write(&elsewhere, b"book").unwrap();
        assert_eq!(ios_inbox::move_out(&elsewhere, &cache), elsewhere);
        assert!(elsewhere.exists());

        ios_inbox::empty_dir(&cache);
        assert!(!cache.exists());
        ios_inbox::empty_dir(&cache);
    }

    #[test]
    fn file_urls_cannot_use_the_auth_link_focus_path() {
        assert!(is_app_link_scheme("readaware"));
        assert!(is_app_link_scheme("readaware-dev"));
        assert!(!is_app_link_scheme("file"));
        assert!(!is_app_link_scheme("https"));
    }

    /// The book types the OS may hand ReadAware are declared once, in
    /// tauri.conf.json's `bundle.fileAssociations`; Tauri regenerates the
    /// macOS plist and the Android manifest from it, iOS has a list of its own
    /// (Info.ios.plist), and the committed mobile projects must match. They drifted twice: TXT was
    /// missing from every mobile surface (62da7081), and the Markdown, Word
    /// and ODT content types vanished from iOS on each regeneration because
    /// only the committed plist carried them (9b8e56a1).
    fn bundle_associations() -> Vec<tauri::utils::config::FileAssociation> {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        serde_json::from_value(config["bundle"]["fileAssociations"].clone()).unwrap()
    }

    fn association_mime(association: &tauri::utils::config::FileAssociation) -> &str {
        association
            .mime_type
            .as_deref()
            .unwrap_or_else(|| panic!("{:?} declares no MIME type", association.name))
    }

    fn association_extensions(association: &tauri::utils::config::FileAssociation) -> Vec<String> {
        association.ext.iter().map(ToString::to_string).collect()
    }

    fn generated_project_file(path: &str) -> String {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(path)).unwrap()
    }

    #[test]
    fn bundle_associations_cover_every_supported_external_book_extension() {
        let mut extensions: Vec<String> = bundle_associations()
            .iter()
            .flat_map(association_extensions)
            .collect();
        extensions.sort();
        let mut accepted = BOOK_EXTENSIONS.to_vec();
        accepted.sort();
        assert_eq!(extensions, accepted);
    }

    /// Android's open-with and share targets: one intent filter per
    /// association, between Tauri's generated markers, with its MIME type and
    /// a path pattern for each extension.
    #[test]
    fn android_intent_filters_match_the_bundle_associations() {
        let manifest = generated_project_file("gen/android/app/src/main/AndroidManifest.xml");
        let marker = "<!-- tauri-file-associations. AUTO-GENERATED. DO NOT REMOVE. -->";
        let block = manifest
            .split(marker)
            .nth(1)
            .expect("the manifest lacks the generated file-association block");
        let attribute = |filter: &str, name: &str| -> Vec<String> {
            let key = format!("android:{name}=\"");
            filter
                .match_indices(&key)
                .map(|(at, _)| {
                    let rest = &filter[at + key.len()..];
                    rest[..rest.find('"').unwrap()].to_string()
                })
                .collect()
        };
        let filters: Vec<(String, Vec<String>)> = block
            .split("<intent-filter>")
            .skip(1)
            .map(|filter| {
                let filter = &filter[..filter.find("</intent-filter>").unwrap()];
                let actions = attribute(filter, "name");
                for action in ["VIEW", "SEND", "SEND_MULTIPLE"] {
                    let action = format!("android.intent.action.{action}");
                    assert!(actions.contains(&action), "a filter lacks {action}");
                }
                let mime = attribute(filter, "mimeType");
                assert_eq!(mime.len(), 1, "a filter must name one MIME type");
                let extensions = attribute(filter, "pathPattern")
                    .iter()
                    .map(|pattern| pattern.strip_prefix(".*\\\\.").unwrap().to_string())
                    .collect();
                (mime[0].clone(), extensions)
            })
            .collect();
        let expected: Vec<(String, Vec<String>)> = bundle_associations()
            .iter()
            .map(|association| {
                (
                    association_mime(association).to_string(),
                    association_extensions(association),
                )
            })
            .collect();
        assert_eq!(filters, expected);
    }

    /// The Android book picker (Storage Access Framework) greys out every
    /// type missing from its MIME allowlist: "Android can't import TXT" was
    /// this list.
    #[test]
    fn android_book_picker_offers_every_associated_type() {
        let activity = generated_project_file(
            "gen/android/app/src/main/java/com/readaware/app/MainActivity.kt",
        );
        let start = activity
            .find("fun startBookPick(")
            .expect("MainActivity lacks startBookPick");
        let picker = &activity[start..];
        let picker = &picker[..picker
            .find("startActivityForResult(intent, BOOK_PICK_REQUEST)")
            .unwrap()];
        let list = &picker[picker.find("Intent.EXTRA_MIME_TYPES").unwrap()..];
        let list = &list[list.find("arrayOf(").unwrap()..];
        let list = &list[..list.find(')').unwrap()];
        let offered: Vec<&str> = list.split('"').skip(1).step_by(2).collect();
        let associations = bundle_associations();
        let associated = associations.iter().map(association_mime);
        for mime in associated.chain(ANDROID_TYPES) {
            assert!(
                offered.contains(&mime),
                "the Android book picker greys out {mime}: {offered:?}"
            );
        }
    }

    /// The types Android's media store gives files of the book formats (read on
    /// an Android 16 emulator), where they differ from the associations' own.
    const ANDROID_TYPES: [&str; 5] = [
        "application/octet-stream",
        "application/x-cbz",
        "application/x-cbr",
        "application/xhtml+xml",
        "text/rtf",
    ];

    /// A file manager offers only the apps that name a file's type.
    #[test]
    fn android_opens_books_by_the_types_the_system_gives_them() {
        let manifest = generated_project_file("gen/android/app/src/main/AndroidManifest.xml");
        let marker = "<!-- tauri-file-associations. AUTO-GENERATED. DO NOT REMOVE. -->";
        // Outside the block Tauri writes, which it moves to the end.
        let own: String = manifest.split(marker).step_by(2).collect();
        for mime in ANDROID_TYPES {
            assert!(
                own.contains(&format!("<data android:mimeType=\"{mime}\" />")),
                "no intent filter takes {mime}"
            );
        }
    }

    /// iOS goes by content types alone, so its document types are written out
    /// in Info.ios.plist. They must stand for every associated extension, by a
    /// type the system knows or one declared there, and the committed project
    /// must carry them, or the next `tauri ios dev` rewrites it.
    #[test]
    fn ios_document_types_cover_the_bundle_associations() {
        let read = |path: &str| {
            plist::Value::from_file(Path::new(env!("CARGO_MANIFEST_DIR")).join(path))
                .unwrap()
                .into_dictionary()
                .unwrap()
        };
        let strings = |value: Option<&plist::Value>| -> Vec<String> {
            let values = value.and_then(plist::Value::as_array);
            let values = values.into_iter().flatten();
            values
                .map(|value| value.as_string().unwrap().to_string())
                .collect()
        };
        let source = read("Info.ios.plist");
        let committed = read("gen/apple/read-aware-desktop_iOS/Info.plist");
        for key in ["CFBundleDocumentTypes", "UTImportedTypeDeclarations"] {
            assert_eq!(committed.get(key), source.get(key), "{key}");
        }

        // The types iOS declares itself, by the extensions it gives them.
        let mut known: Vec<(String, String)> = [
            ("epub", "org.idpf.epub-container"),
            ("pdf", "com.adobe.pdf"),
            ("txt", "public.plain-text"),
            ("text", "public.plain-text"),
            ("html", "public.html"),
            ("htm", "public.html"),
            ("xhtml", "public.xhtml"),
            ("md", "net.daringfireball.markdown"),
            ("docx", "org.openxmlformats.wordprocessingml.document"),
            ("odt", "org.oasis-open.opendocument.text"),
            ("rtf", "public.rtf"),
        ]
        .map(|(extension, id)| (extension.to_string(), id.to_string()))
        .to_vec();
        for declared in source["UTImportedTypeDeclarations"].as_array().unwrap() {
            let declared = declared.as_dictionary().unwrap();
            let id = declared["UTTypeIdentifier"].as_string().unwrap();
            let tags = declared["UTTypeTagSpecification"].as_dictionary().unwrap();
            // A document type also takes what conforms to its types.
            for name in
                std::iter::once(id.to_string()).chain(strings(declared.get("UTTypeConformsTo")))
            {
                for extension in strings(tags.get("public.filename-extension")) {
                    known.push((extension, name.clone()));
                }
            }
        }
        let opened: Vec<String> = source["CFBundleDocumentTypes"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|entry| strings(entry.as_dictionary().unwrap().get("LSItemContentTypes")))
            .collect();
        for extension in bundle_associations()
            .iter()
            .flat_map(association_extensions)
        {
            assert!(
                known
                    .iter()
                    .any(|(known, id)| *known == extension && opened.contains(id)),
                "iOS does not offer ReadAware for .{extension}"
            );
        }
    }

    #[test]
    fn cold_and_warm_requests_wait_for_policy_and_disabled_files_never_replay() {
        let queue = ExternalOpenQueue::new(vec!["cold.epub".into()]);
        assert_eq!(queue.take().unwrap_err().code, "settings/unavailable");
        assert!(!queue.park(vec![file("before-ready.epub")]).unwrap());
        queue.publish(false).unwrap();
        assert!(queue.take().unwrap().files.is_empty());
        assert!(!queue.park(vec![file("disabled.epub")]).unwrap());
        queue.publish(true).unwrap();
        assert!(queue.take().unwrap().files.is_empty());
        assert!(queue.park(vec![file("new.epub")]).unwrap());
        assert_eq!(queue.take().unwrap().files, [file("new.epub")]);
    }

    #[test]
    fn successful_disable_revokes_drained_batches_even_after_reenable() {
        let queue = ExternalOpenQueue::new(vec!["first.epub".into()]);
        queue.publish(true).unwrap();
        let batch = queue.take().unwrap();
        assert!(queue.is_current(&batch.epoch).unwrap());
        queue.park(vec![file("parked.epub")]).unwrap();
        queue.commit(false, false, || Ok(())).unwrap();
        queue.commit(true, false, || Ok(())).unwrap();
        assert!(!queue.is_current(&batch.epoch).unwrap());
        assert!(queue.take().unwrap().files.is_empty());
        queue.park(vec![file("new.epub")]).unwrap();
        let next = queue.take().unwrap();
        assert!(queue.is_current(&next.epoch).unwrap());
    }

    #[test]
    fn failed_sqlite_commit_preserves_policy_epoch_and_parked_files() {
        let queue = ExternalOpenQueue::new(vec![]);
        queue.publish(true).unwrap();
        let epoch = queue.take().unwrap().epoch;
        queue.park(vec![file("kept.epub")]).unwrap();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_kv (value TEXT); CREATE TRIGGER reject BEFORE INSERT ON app_kv BEGIN SELECT RAISE(ABORT, 'injected'); END;").unwrap();
        let result = queue.commit(false, false, || {
            conn.execute("INSERT INTO app_kv VALUES ('disabled')", [])?;
            Ok(())
        });
        assert_eq!(result.unwrap_err().code, "db/error");
        assert!(queue.is_current(&epoch).unwrap());
        assert_eq!(queue.take().unwrap().files, [file("kept.epub")]);
    }

    #[test]
    fn unchanged_general_preferences_do_not_revoke_active_batches() {
        let queue = ExternalOpenQueue::new(vec![]);
        queue.publish(true).unwrap();
        let epoch = queue.take().unwrap().epoch;
        queue.commit(true, false, || Ok(())).unwrap();
        assert!(queue.is_current(&epoch).unwrap());
    }

    #[test]
    fn deleting_preferences_or_wiping_data_invalidates_even_enabled_batches() {
        let queue = ExternalOpenQueue::new(vec![]);
        queue.publish(true).unwrap();
        let epoch = queue.take().unwrap().epoch;
        queue.park(vec![file("before-reset.epub")]).unwrap();
        queue.commit(true, true, || Ok(())).unwrap();
        assert!(!queue.is_current(&epoch).unwrap());
        assert!(queue.take().unwrap().files.is_empty());
    }

    #[test]
    fn collect_filters_flags_and_non_books() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("story.EPUB");
        std::fs::write(&book, b"x").unwrap();
        let other = dir.path().join("budget.xlsx");
        std::fs::write(&other, b"x").unwrap();

        let collected = collect_book_paths(
            [
                "--flag",
                book.to_str().unwrap(),
                other.to_str().unwrap(),
                "missing.epub",
            ],
            None,
        );
        assert_eq!(collected, vec![book.to_string_lossy().into_owned()]);
    }

    #[cfg(unix)]
    #[test]
    fn collect_skips_a_non_unicode_argv_without_panicking() {
        use std::os::unix::ffi::OsStringExt;
        let weird = std::ffi::OsString::from_vec(b"lost \xff book.epub".to_vec());
        // The path does not exist, so it filters out like any other — the
        // point is that iterating an OsStr arg never unwraps into a panic.
        assert!(collect_book_paths([weird], None).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn collect_skips_a_non_unicode_argv_without_panicking() {
        use std::os::windows::ffi::OsStringExt;
        let weird = std::ffi::OsString::from_wide(&[0xD800, 0x002E, 0x0065]);
        assert!(collect_book_paths([weird], None).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn collect_parks_non_unicode_names_as_lossy_paths_instead_of_panicking() {
        use std::os::unix::ffi::OsStringExt;
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join(std::ffi::OsString::from_vec(
            b"lost \xff book.epub".to_vec(),
        ));
        std::fs::write(&book, b"x").unwrap();

        let collected = collect_book_paths([book.clone().into_os_string()], None);
        assert_eq!(collected, vec![book.to_string_lossy().into_owned()]);
    }

    #[test]
    fn collect_resolves_relative_against_cwd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("book.pdf"), b"x").unwrap();

        let collected = collect_book_paths(["book.pdf"], Some(dir.path()));
        assert_eq!(
            collected,
            vec![dir.path().join("book.pdf").to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn collect_accepts_compound_fictionbook_suffix_without_claiming_other_zips() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["Book.FB2.ZIP", "ordinary.zip", "Book.fb2.zip.bak"] {
            std::fs::write(dir.path().join(name), b"fixture").unwrap();
        }
        let collected = collect_book_paths(
            ["Book.FB2.ZIP", "ordinary.zip", "Book.fb2.zip.bak"],
            Some(dir.path()),
        );
        assert_eq!(
            collected,
            vec![dir
                .path()
                .join("Book.FB2.ZIP")
                .to_string_lossy()
                .into_owned()]
        );
        assert!(!is_book_path(Path::new("directory.fb2.zip/ordinary.zip")));
    }
}
