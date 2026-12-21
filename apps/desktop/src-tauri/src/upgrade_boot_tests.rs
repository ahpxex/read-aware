//! The desktop shell's own boot passes over libraries released builds wrote.
//!
//! `crates/store/tests/upgrade_fixtures.rs` upgrades every release's library
//! (`crates/store/tests/upgrade/fixtures/<tag>/`) through `init_db` and runs
//! the store's boot passes; the shell additionally recovers interrupted plugin
//! updates and user-font removals before the webview loads (`lib.rs` setup).
//! On a library a release left behind, they recover nothing and keep every
//! user font, readable from its own file.
use crate::storage::{init_db, Db, StoreLock, Wait};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../crates/store/tests/upgrade/fixtures")
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).unwrap();
        }
    }
}

#[test]
fn the_shell_boots_every_released_library_and_keeps_its_fonts() {
    let mut booted = 0;
    for entry in std::fs::read_dir(fixtures_root()).unwrap() {
        boot_release_library(&entry.unwrap().path());
        booted += 1;
    }
    assert!(booted > 0, "no upgrade fixtures");
}

fn boot_release_library(fixture: &Path) {
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(fixture.join("manifest.json")).unwrap()).unwrap();
    let tag = manifest["tag"].as_str().unwrap().to_owned();
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("library");
    copy_dir(&fixture.join("library"), &dir);

    let lock = StoreLock::acquire(&dir, Wait::Fail).unwrap();
    let mut conn =
        init_db(&dir, &lock, Wait::Fail).unwrap_or_else(|e| panic!("{tag}: init_db: {e:?}"));
    let failed = crate::plugin_updates::recover_at(&mut conn, &dir.join("plugins"))
        .unwrap_or_else(|e| panic!("{tag}: plugin update recovery: {e:?}"));
    assert!(
        failed.is_empty(),
        "{tag}: plugin updates failed to recover: {failed:?}"
    );
    let db = Db::new(conn);
    crate::fonts::recover_user_font_removal_cleanup(&db, &dir)
        .unwrap_or_else(|e| panic!("{tag}: user font cleanup recovery: {e:?}"));

    let conn = db.0.lock().unwrap();
    let fonts = crate::fonts::list_user_fonts_inner(&conn).unwrap();
    let expected = manifest
        .get("userFonts")
        .and_then(serde_json::Value::as_object)
        .cloned()
        .unwrap_or_default();
    assert_eq!(
        fonts
            .iter()
            .map(|font| font.id.as_str())
            .collect::<BTreeSet<_>>(),
        expected.keys().map(String::as_str).collect::<BTreeSet<_>>(),
        "{tag}: user fonts"
    );
    for font in &fonts {
        let want = &expected[&font.id];
        assert_eq!(
            font.name,
            want["name"].as_str().unwrap(),
            "{tag}: font name"
        );
        assert_eq!(
            font.weight,
            want["weight"].as_i64().unwrap(),
            "{tag}: font weight"
        );
        assert!(font.bytes_local, "{tag}: font {} lost its bytes", font.id);
        let (path, _) = crate::storage::get_blob_record_inner(&conn, &dir, &font.blob_key)
            .unwrap()
            .unwrap_or_else(|| panic!("{tag}: font blob {} is gone", font.blob_key));
        let sha: String = Sha256::digest(std::fs::read(path).unwrap())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(sha, font.sha256, "{tag}: font {} bytes", font.id);
    }
    assert!(
        crate::fonts::user_font_backlog_inner(&conn)
            .unwrap()
            .is_empty(),
        "{tag}: fonts waiting for bytes"
    );
}
