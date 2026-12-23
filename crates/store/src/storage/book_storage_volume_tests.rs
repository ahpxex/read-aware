//! Moving books to another volume, which is what the chosen folder is for.
//! Within one volume a move is a hard link, so nothing here may run on the
//! volume the library is on: each system lends its tests another one.

use super::tests::{library, Library, A, B};
use super::*;

/// A folder on a volume other than the temporary directory's.
struct Volume {
    folder: PathBuf,
    /// macOS: a small ExFAT disk of the test's own, like a USB stick's, that
    /// can be filled up and pulled out.
    #[cfg(target_os = "macos")]
    disk: tempfile::TempDir,
    #[cfg(not(target_os = "macos"))]
    _folder: tempfile::TempDir,
}

#[cfg(target_os = "macos")]
impl Volume {
    fn with_megabytes(megabytes: u32) -> Self {
        let disk = tempfile::tempdir().unwrap();
        hdiutil(
            &["create", "-size", &format!("{megabytes}m")],
            &["-fs", "ExFAT", "-volname", "BOOKS", "-layout", "NONE"],
            &disk.path().join("disk.dmg"),
        );
        let volume = Self {
            folder: disk.path().join("mounted"),
            disk,
        };
        volume.plug_in(&volume.folder);
        volume
    }

    fn plug_in(&self, at: &Path) {
        fs::create_dir_all(at).unwrap();
        hdiutil(
            &["attach", "-nobrowse", "-mountpoint", at.to_str().unwrap()],
            &[],
            &self.disk.path().join("disk.dmg"),
        );
    }

    fn pull_out(&self) {
        hdiutil(&["detach", "-force"], &[], &self.folder);
    }
}

#[cfg(target_os = "macos")]
impl Drop for Volume {
    fn drop(&mut self) {
        for mounted in [self.folder.clone(), self.disk.path().join("elsewhere")] {
            let _ = std::process::Command::new("hdiutil")
                .args(["detach", "-force", "-quiet"])
                .arg(mounted)
                .output();
        }
    }
}

#[cfg(target_os = "macos")]
fn hdiutil(command: &[&str], options: &[&str], subject: &Path) {
    let output = std::process::Command::new("hdiutil")
        .args(command)
        .args(options)
        .arg(subject)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "hdiutil {command:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(not(target_os = "macos"))]
impl Volume {
    /// `None` on a machine with a single volume.
    fn another() -> Option<Self> {
        let temporary = std::env::temp_dir();
        let candidates: Vec<PathBuf> = if cfg!(windows) {
            ('C'..='Z')
                .map(|letter| PathBuf::from(format!("{letter}:\\")))
                .collect()
        } else {
            vec!["/dev/shm".into()]
        };
        candidates
            .into_iter()
            .filter(|root| root.is_dir() && !same_volume(root, &temporary))
            .find_map(|root| tempfile::tempdir_in(root).ok())
            .map(|folder| Self {
                folder: folder.path().to_owned(),
                _folder: folder,
            })
    }
}

fn volume() -> Option<Volume> {
    #[cfg(target_os = "macos")]
    let volume = Some(Volume::with_megabytes(12));
    #[cfg(not(target_os = "macos"))]
    let volume = Volume::another();
    // The runners of the `ci` workflow all have one: there, none is a mistake.
    assert!(
        volume.is_some() || std::env::var_os("CI").is_none(),
        "no second volume to move books to"
    );
    volume
}

fn choose(library: &mut Library, folder: &Path) -> Result<(), CommandError> {
    choose_book_folder(&mut library.conn, library.data.path(), folder)
}

/// More than one buffer of the copy, and not a whole number of them.
fn large_book() -> Vec<u8> {
    (0..3 * 1024 * 1024 + 17)
        .map(|at: u32| (at.wrapping_mul(2_654_435_761) >> 24) as u8)
        .collect()
}

fn files(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        // macOS keeps attributes ExFAT cannot hold in files of its own.
        .filter(|name| !name.starts_with("._") && name != MARKER_FILE)
        .collect();
    names.sort();
    names
}

#[test]
fn books_move_to_another_volume_and_back_whole() {
    let Some(volume) = volume() else { return };
    let mut library = library();
    let large = large_book();
    library.put(A, &large);
    library.put(B, b"small");
    // A file changed behind the library's back is still the reader's: it
    // moves as it is.
    fs::write(library.built_in(B), b"changed").unwrap();
    choose(&mut library, &volume.folder).unwrap();
    let folder = volume.folder.join(FOLDER_NAME);

    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    let mut heard = Vec::new();
    copy_book_file(library.data.path(), &book, |bytes| {
        heard.push(bytes);
        true
    })
    .unwrap();
    assert_eq!(heard.len(), 5, "a copy, not a second name for the file");
    assert_eq!(heard.last(), Some(&(large.len() as u64)));

    assert_eq!(library.move_all(), 2);
    library.sweep();
    assert_eq!(files(&folder).len(), 2);
    assert!(!library.built_in(A).exists() && !library.built_in(B).exists());
    assert_eq!(library.read(A).unwrap(), large);
    assert_eq!(library.read(B).unwrap(), b"changed");

    use_library_folder(&library.conn, library.data.path()).unwrap();
    assert_eq!(library.move_all(), 2);
    library.sweep();
    assert_eq!(library.read(A).unwrap(), large);
    assert_eq!(library.read(B).unwrap(), b"changed");
    assert!(library.built_in(A).exists());
    assert!(!folder.exists() || files(&folder).is_empty());
}

#[test]
fn a_copy_stopped_halfway_leaves_the_book_where_it_was() {
    let Some(volume) = volume() else { return };
    let mut library = library();
    let large = large_book();
    library.put(A, &large);
    choose(&mut library, &volume.folder).unwrap();
    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    assert!(matches!(
        copy_book_file(library.data.path(), &book, |bytes| bytes < 2 * 1024 * 1024),
        Err(MoveFailure::Stopped)
    ));
    assert!(files(&volume.folder.join(FOLDER_NAME)).is_empty());
    assert_eq!(library.read(A).unwrap(), large);
    assert_eq!(library.status().waiting_books, 1);
}

#[test]
fn a_file_is_put_in_place_from_another_volume() {
    let Some(volume) = volume() else { return };
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("from"), volume.folder.join("to"));
    fs::write(&from, large_book()).unwrap();
    relocate_file(&from, &to).unwrap();
    assert!(!from.exists());
    assert_eq!(fs::read(&to).unwrap(), large_book());
    assert_eq!(files(&volume.folder), ["to"]);

    // Where it cannot go, the source stays.
    fs::write(&from, b"again").unwrap();
    assert!(relocate_file(&from, &volume.folder.join("absent/to")).is_err());
    assert_eq!(fs::read(&from).unwrap(), b"again");
}

#[cfg(target_os = "macos")]
#[test]
fn a_volume_too_small_for_the_books_is_refused_and_left_as_it_was() {
    let volume = Volume::with_megabytes(2);
    let mut library = library();
    library.put(A, &large_book());
    let refused = choose(&mut library, &volume.folder).unwrap_err();
    assert_eq!(refused.code, CODE_BOOK_STORAGE_FULL);
    assert!(!volume.folder.join(FOLDER_NAME).exists());
    let status = library.status();
    assert_eq!((status.folder, status.waiting_books), (None, 0));
    assert_eq!(library.read(A).unwrap(), large_book());
}

#[cfg(target_os = "macos")]
#[test]
fn a_volume_that_fills_up_during_the_move_costs_no_book() {
    let volume = Volume::with_megabytes(12);
    let mut library = library();
    library.put(A, &large_book());
    choose(&mut library, &volume.folder).unwrap();
    let ballast = volume.folder.join("ballast");
    fs::write(&ballast, vec![1; 10 * 1024 * 1024]).unwrap();

    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    assert!(matches!(
        copy_book_file(library.data.path(), &book, |_| true),
        Err(MoveFailure::Target(error)) if error.code == CODE_BOOK_STORAGE_FULL
    ));
    assert!(files(&volume.folder.join(FOLDER_NAME)).is_empty());
    assert_eq!(library.read(A).unwrap(), large_book());

    // Room again: the move goes on from where it was.
    fs::remove_file(ballast).unwrap();
    assert_eq!(library.move_all(), 1);
    assert_eq!(library.read(A).unwrap(), large_book());
}

#[cfg(target_os = "macos")]
#[test]
fn a_volume_pulled_out_during_the_move_costs_no_book_and_is_known_again_elsewhere() {
    let volume = Volume::with_megabytes(12);
    let mut library = library();
    library.put(A, b"moved before");
    choose(&mut library, &volume.folder).unwrap();
    assert_eq!(library.move_all(), 1);
    library.sweep();
    library
        .conn
        .execute("UPDATE book_storage SET root_id = NULL", [])
        .unwrap();
    library.put(B, &large_book());
    choose(&mut library, &volume.folder).unwrap();

    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    let failed = copy_book_file(library.data.path(), &book, |bytes| {
        if bytes == 1024 * 1024 {
            volume.pull_out();
        }
        true
    });
    assert!(
        matches!(&failed, Err(MoveFailure::Target(error)) if error.code == CODE_BOOK_STORAGE_UNAVAILABLE),
        "{failed:?}"
    );
    assert_eq!(library.read(B).unwrap(), large_book());
    assert_eq!(
        library.read(A).unwrap_err().code,
        CODE_BOOK_STORAGE_UNAVAILABLE
    );

    let elsewhere = volume.disk.path().join("elsewhere");
    volume.plug_in(&elsewhere);
    choose(&mut library, &elsewhere).unwrap();
    assert_eq!(library.read(A).unwrap(), b"moved before");
    assert_eq!(library.move_all(), 1);
    assert_eq!(library.read(B).unwrap(), large_book());
}
