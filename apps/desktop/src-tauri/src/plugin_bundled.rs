//! Runtime authority for bundled program locations, shared with full backup.
use crate::error::CommandError;
use include_dir::{include_dir, Dir, File};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::Manager;

// ─── Built-in plugins ────────────────────────────────────────────────────────
//
// Embedded at compile time and extracted to `<app_data>/bundled-plugins/`
// whenever the embedded set changes. The stamp is a fingerprint of the set's
// contents, not the app version: a same-version dev build or a release re-cut
// on the same tag carries different plugins under an unchanged version, and a
// version stamp kept the old set on disk. They used to ship as `bundle.resources`, which only
// exists as a readable directory on DESKTOP — Android's `resource_dir()` is
// the literal URI `asset://localhost/` (APK assets are not a filesystem), so
// resource-based built-ins simply vanished there. Embedding gives every
// platform the same real-filesystem root, which `plugins_list` and the
// `raplugin://` protocol already know how to serve.
//
// Adding a first-party plugin means one static + one table row here (this
// replaced the tauri.conf resources list).

static BUNDLED_DICTIONARY: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/dictionary/dist");
static BUNDLED_EDITORIAL_THEMES: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/editorial-themes/dist");
static BUNDLED_RSS_READER: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/rss-reader/dist");
static BUNDLED_SENTENCE_READER: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/sentence-reader/dist");
static BUNDLED_TTS: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/tts/dist");
static BUNDLED_IMAGE_BACKGROUND: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/image-background/dist");
static BUNDLED_OPEN_LIBRARY: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/open-library/dist");
static BUNDLED_CALIBRE_IMPORT: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/calibre-import/dist");
static BUNDLED_REMINDERS: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/reminders/dist");
static BUNDLED_FOLDER_NOTES: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/folder-notes/dist");
static BUNDLED_READING_GOALS: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/reading-goals/dist");
static BUNDLED_READING_TIME: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/reading-time/dist");
static BUNDLED_SHELF_GROUPS: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/shelf-groups/dist");
static BUNDLED_QUESTION_SETS: Dir =
    include_dir!("$CARGO_MANIFEST_DIR/../../../plugins/question-sets/dist");

static BUNDLED: &[(&str, &Dir)] = &[
    ("dictionary", &BUNDLED_DICTIONARY),
    ("editorial-themes", &BUNDLED_EDITORIAL_THEMES),
    ("rss-reader", &BUNDLED_RSS_READER),
    ("sentence-reader", &BUNDLED_SENTENCE_READER),
    ("tts", &BUNDLED_TTS),
    ("image-background", &BUNDLED_IMAGE_BACKGROUND),
    ("open-library", &BUNDLED_OPEN_LIBRARY),
    ("calibre-import", &BUNDLED_CALIBRE_IMPORT),
    ("reminders", &BUNDLED_REMINDERS),
    ("folder-notes", &BUNDLED_FOLDER_NOTES),
    ("reading-goals", &BUNDLED_READING_GOALS),
    ("reading-time", &BUNDLED_READING_TIME),
    ("shelf-groups", &BUNDLED_SHELF_GROUPS),
    ("question-sets", &BUNDLED_QUESTION_SETS),
];

/// Where the built-in set lives at runtime.
#[derive(Debug, Clone)]
pub(super) enum BundledRoot {
    /// `<dir>/<id>/…` — extracted from the embedded set.
    Extracted(PathBuf),
    /// Dev checkout: `<plugins>/<id>/dist/…`, served live so a rebuilt
    /// plugin is picked up on the next request without restarting the app.
    /// Only a development build serving its frontend (Tauri's `dev`) reads
    /// the checkout. The e2e build and the test runtime plugin authors run are
    /// debug builds with an embedded frontend, and like a release they ship
    /// exactly the embedded set, even on the machine that built them.
    #[cfg(all(debug_assertions, dev))]
    RepoDist(PathBuf),
}

impl BundledRoot {
    /// The directory holding one bundled plugin's files.
    pub(super) fn plugin_dir(&self, id: &str) -> PathBuf {
        match self {
            BundledRoot::Extracted(dir) => dir.join(id),
            #[cfg(all(debug_assertions, dev))]
            BundledRoot::RepoDist(plugins) => plugins.join(id).join("dist"),
        }
    }

    /// Bundled plugin ids present at this root.
    pub(super) fn ids(&self) -> Vec<String> {
        let base = match self {
            BundledRoot::Extracted(dir) => dir.clone(),
            #[cfg(all(debug_assertions, dev))]
            BundledRoot::RepoDist(plugins) => plugins.clone(),
        };
        let Ok(read) = fs::read_dir(&base) else {
            return Vec::new();
        };
        read.filter_map(|entry| {
            let entry = entry.ok()?;
            let id = entry.file_name().to_string_lossy().to_string();
            self.plugin_dir(&id)
                .join("manifest.json")
                .is_file()
                .then_some(id)
        })
        .collect()
    }
}

/// Holds the fingerprint of the set extracted beside it.
const STAMP: &str = ".fingerprint";

/// Extract the embedded set when it differs from the one on disk, and return
/// its root.
fn extract_bundled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let base = app.path().app_data_dir().ok()?.join("bundled-plugins");
    match sync_bundled(&base, BUNDLED, &fingerprint(BUNDLED)) {
        Ok(true) => log::info!("[plugins] extracted the bundled plugins"),
        Ok(false) => {}
        Err(error) => {
            log::error!("[plugins] extracting bundled plugins failed: {error}");
            return None;
        }
    }
    Some(base)
}

/// SHA-256 over every plugin id, file path and file body in `set`, each
/// length-prefixed so that no two different sets produce the same stream.
fn fingerprint(set: &[(&str, &Dir)]) -> String {
    fn frame(hash: &mut Sha256, bytes: &[u8]) {
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }
    let mut hash = Sha256::new();
    for (id, dir) in set {
        frame(&mut hash, id.as_bytes());
        let mut files = Vec::new();
        collect_files(dir, &mut files);
        files.sort_by(|a, b| a.path().cmp(b.path()));
        hash.update((files.len() as u64).to_le_bytes());
        for file in files {
            frame(&mut hash, file.path().to_string_lossy().as_bytes());
            frame(&mut hash, file.contents());
        }
    }
    format!("{:x}", hash.finalize())
}

fn collect_files<'a>(dir: &'a Dir<'a>, files: &mut Vec<&'a File<'a>>) {
    files.extend(dir.files());
    for sub in dir.dirs() {
        collect_files(sub, files);
    }
}

/// Make `base` hold exactly `set`. Returns whether it was rewritten. An
/// unchanged set is left alone; otherwise the old tree goes first, so a plugin
/// dropped from the build disappears too. The stamp is written last: an
/// interrupted extraction has none and is redone on the next launch.
fn sync_bundled(base: &Path, set: &[(&str, &Dir)], fingerprint: &str) -> std::io::Result<bool> {
    let stamp = base.join(STAMP);
    if fs::read_to_string(&stamp).ok().as_deref() == Some(fingerprint) {
        return Ok(false);
    }
    match fs::remove_dir_all(base) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    for (id, dir) in set {
        extract_tree(dir, &base.join(id))?;
    }
    fs::write(&stamp, fingerprint)?;
    Ok(true)
}

/// Write an embedded tree to disk. `File::path()` is relative to the
/// include_dir! root at every depth, so one target base serves all levels.
fn extract_tree(dir: &Dir, target: &Path) -> std::io::Result<()> {
    for file in dir.files() {
        let dest = target.join(file.path());
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(dest, file.contents())?;
    }
    for sub in dir.dirs() {
        extract_tree(sub, target)?;
    }
    Ok(())
}

/// Resolved once per process — the embedded set cannot change mid-run.
pub(super) fn bundled_root<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<&'static BundledRoot> {
    static ROOT: OnceLock<Option<BundledRoot>> = OnceLock::new();
    ROOT.get_or_init(|| {
        #[cfg(all(debug_assertions, dev))]
        {
            let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../plugins");
            if repo.is_dir() {
                return Some(BundledRoot::RepoDist(repo));
            }
        }
        extract_bundled(app).map(BundledRoot::Extracted)
    })
    .as_ref()
}

/// Native-only location authority. Not deserializable from a backup or IPC.
/// Keep the layout, not a frozen file list: revalidation must see new/deleted
/// dev dist trees as well as modifications inside existing programs.
#[derive(Debug, Clone)]
pub(crate) struct BundledPrograms {
    root: BundledRoot,
    require_shipped: bool,
}
fn incomplete(message: &str) -> CommandError {
    CommandError::new("backup/incomplete", message)
}
pub(crate) fn backup_programs<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<BundledPrograms, CommandError> {
    let root =
        bundled_root(app).ok_or_else(|| incomplete("runtime bundled programs are unavailable"))?;
    Ok(BundledPrograms {
        root: root.clone(),
        require_shipped: true,
    })
}
impl BundledPrograms {
    pub(crate) fn plugin_dir(&self, id: &str) -> Result<PathBuf, CommandError> {
        if !super::valid_plugin_id(id) {
            return Err(incomplete("invalid bundled program identity"));
        }
        let path = self.root.plugin_dir(id);
        // The per-ID directory and its dist child must not redirect the native
        // runtime location via a link; platform ancestors remain OS-owned.
        let base = match &self.root {
            BundledRoot::Extracted(root) => root,
            #[cfg(all(debug_assertions, dev))]
            BundledRoot::RepoDist(root) => root,
        };
        let owner = base.join(id);
        for directory in [base, &owner, &path] {
            if !fs::symlink_metadata(directory)?.file_type().is_dir() {
                return Err(incomplete("bundled program directory is not owned"));
            }
        }
        Ok(path)
    }
    pub(crate) fn ids(
        &self,
        mut check: impl FnMut() -> Result<(), CommandError>,
    ) -> Result<Vec<String>, CommandError> {
        check()?;
        let base = match &self.root {
            BundledRoot::Extracted(root) => root,
            #[cfg(all(debug_assertions, dev))]
            BundledRoot::RepoDist(root) => root,
        };
        match fs::symlink_metadata(base) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && !self.require_shipped => {
                return Ok(vec![])
            }
            Err(error) => return Err(error.into()),
            Ok(meta) if !meta.file_type().is_dir() => {
                return Err(incomplete("bundled program root is not owned"))
            }
            Ok(_) => {}
        }
        let mut ids = Vec::new();
        for (index, entry) in fs::read_dir(base)?.enumerate() {
            check()?;
            if index >= 100000 {
                return Err(incomplete("too many bundled directory entries"));
            }
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| incomplete("non-UTF8 bundled directory"))?;
            if name.starts_with('.') {
                continue;
            }
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                return Err(incomplete("bundled source contains a directory link"));
            }
            if !kind.is_dir() {
                continue;
            }
            if !super::valid_plugin_id(&name) {
                return Err(incomplete("invalid bundled program directory"));
            }
            #[cfg(all(debug_assertions, dev))]
            if matches!(self.root, BundledRoot::RepoDist(_))
                && !entry.path().join("dist").try_exists()?
            {
                continue;
            }
            let directory = self.plugin_dir(&name)?;
            if !fs::symlink_metadata(directory.join("manifest.json"))?
                .file_type()
                .is_file()
            {
                return Err(incomplete("bundled program manifest is not a regular file"));
            }
            if ids.len() >= 10000 {
                return Err(incomplete("too many bundled programs"));
            }
            ids.push(name);
        }
        ids.sort();
        if self.require_shipped
            && BUNDLED
                .iter()
                .any(|(id, _)| !ids.iter().any(|found| found == id))
        {
            return Err(incomplete("a shipped runtime plugin is missing"));
        }
        Ok(ids)
    }
    #[cfg(test)]
    pub(crate) fn fixture(data_dir: &Path) -> Self {
        Self {
            root: BundledRoot::Extracted(data_dir.join("bundled-plugins")),
            require_shipped: false,
        }
    }
    #[cfg(all(test, debug_assertions))]
    pub(crate) fn repo_fixture(root: &Path) -> Self {
        Self {
            root: BundledRoot::RepoDist(root.to_owned()),
            require_shipped: false,
        }
    }
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    #[test]
    fn backup_runtime_programs_share_runtime_layout_and_require_shipped_members() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("extra/dist")).unwrap();
        fs::write(root.path().join("extra/dist/manifest.json"), "{}").unwrap();
        fs::create_dir_all(root.path().join("not-built-yet")).unwrap();
        let source = BundledPrograms::repo_fixture(root.path());
        assert_eq!(source.ids(|| Ok(())).unwrap(), source.root.ids());
        assert_eq!(
            source.plugin_dir("extra").unwrap(),
            source.root.plugin_dir("extra")
        );
        let strict = BundledPrograms {
            root: source.root.clone(),
            require_shipped: true,
        };
        assert_eq!(strict.ids(|| Ok(())).unwrap_err().code, "backup/incomplete");
        // The runtime's extracted layout is also used without a repo/dist suffix.
        let extracted = tempfile::tempdir().unwrap();
        fs::create_dir_all(extracted.path().join("bundled-plugins/extra")).unwrap();
        fs::write(
            extracted.path().join("bundled-plugins/extra/manifest.json"),
            "{}",
        )
        .unwrap();
        let source = BundledPrograms::fixture(extracted.path());
        assert_eq!(source.ids(|| Ok(())).unwrap(), source.root.ids());
        assert_eq!(
            source.plugin_dir("extra").unwrap(),
            source.root.plugin_dir("extra")
        );
    }
}

#[cfg(test)]
mod extraction_tests {
    use super::*;
    use include_dir::DirEntry;

    static OLD_A: Dir = Dir::new(
        "",
        &[
            DirEntry::File(File::new("manifest.json", b"{\"version\":\"1\"}")),
            DirEntry::Dir(Dir::new(
                "assets",
                &[DirEntry::File(File::new("assets/main.js", b"old"))],
            )),
        ],
    );
    static NEW_A: Dir = Dir::new(
        "",
        &[
            DirEntry::File(File::new("manifest.json", b"{\"version\":\"1\"}")),
            DirEntry::Dir(Dir::new(
                "assets",
                &[DirEntry::File(File::new("assets/main.js", b"new"))],
            )),
        ],
    );
    static B: Dir = Dir::new("", &[DirEntry::File(File::new("manifest.json", b"{}"))]);
    static EMPTY: Dir = Dir::new("", &[]);
    static SPLIT_LEFT: Dir = Dir::new("", &[DirEntry::File(File::new("ab", b"c"))]);
    static SPLIT_RIGHT: Dir = Dir::new("", &[DirEntry::File(File::new("a", b"bc"))]);

    #[test]
    fn fingerprint_follows_contents_not_names_alone() {
        let old: &[(&str, &Dir)] = &[("a", &OLD_A), ("b", &B)];
        assert_eq!(fingerprint(old), fingerprint(old));
        // Same ids and paths, one file's bytes changed (a same-version rebuild).
        assert_ne!(fingerprint(old), fingerprint(&[("a", &NEW_A), ("b", &B)]));
        // A plugin added or dropped.
        assert_ne!(fingerprint(old), fingerprint(&[("a", &OLD_A)]));
        // Framing: moving bytes across a path/body or id/contents boundary differs.
        assert_ne!(
            fingerprint(&[("x", &SPLIT_LEFT)]),
            fingerprint(&[("x", &SPLIT_RIGHT)])
        );
        assert_ne!(
            fingerprint(&[("ab", &EMPTY)]),
            fingerprint(&[("a", &EMPTY), ("b", &EMPTY)])
        );
    }

    #[test]
    fn extraction_rewrites_only_a_changed_set_and_drops_removed_plugins() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().join("bundled-plugins");
        let old: &[(&str, &Dir)] = &[("a", &OLD_A), ("b", &B)];

        // First launch: nothing on disk.
        assert!(sync_bundled(&base, old, &fingerprint(old)).unwrap());
        assert_eq!(fs::read(base.join("a/assets/main.js")).unwrap(), b"old");
        assert!(base.join("b/manifest.json").is_file());
        assert_eq!(
            fs::read_to_string(base.join(STAMP)).unwrap(),
            fingerprint(old)
        );

        // Same set: left alone (a marker written on disk survives).
        fs::write(base.join("a/marker"), "kept").unwrap();
        assert!(!sync_bundled(&base, old, &fingerprint(old)).unwrap());
        assert!(base.join("a/marker").is_file());

        // A rebuilt set under the same app version: new bytes, `b` dropped.
        let new: &[(&str, &Dir)] = &[("a", &NEW_A)];
        assert!(sync_bundled(&base, new, &fingerprint(new)).unwrap());
        assert_eq!(fs::read(base.join("a/assets/main.js")).unwrap(), b"new");
        assert!(!base.join("a/marker").exists());
        assert!(!base.join("b").exists());
        let runtime = BundledRoot::Extracted(base.clone());
        assert_eq!(runtime.ids(), vec!["a".to_string()]);

        // An interrupted extraction (no stamp) is redone, and an old
        // version-string stamp is not mistaken for a fingerprint.
        fs::remove_file(base.join(STAMP)).unwrap();
        fs::write(base.join(".version"), "0.6.12").unwrap();
        fs::write(base.join("a/assets/main.js"), "partial").unwrap();
        assert!(sync_bundled(&base, new, &fingerprint(new)).unwrap());
        assert_eq!(fs::read(base.join("a/assets/main.js")).unwrap(), b"new");
        assert!(!base.join(".version").exists());
    }

    #[test]
    fn the_shipped_set_has_a_stable_fingerprint() {
        assert_eq!(fingerprint(BUNDLED), fingerprint(BUNDLED));
        assert_eq!(fingerprint(BUNDLED).len(), 64);
    }
}
