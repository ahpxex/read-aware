use super::*;
use crate::storage::{
    delete_blob_inner, get_blob_inner, init_db, put_blob_inner, wipe_all_data_inner, StoreLock,
    Wait,
};

pub(super) struct Library {
    pub(super) data: tempfile::TempDir,
    drive: tempfile::TempDir,
    pub(super) conn: Connection,
    _lock: StoreLock,
}

pub(super) fn library() -> Library {
    let data = tempfile::tempdir().unwrap();
    let lock = StoreLock::acquire(data.path(), Wait::Fail).unwrap();
    let conn = init_db(data.path(), &lock, Wait::Fail).unwrap();
    Library {
        data,
        drive: tempfile::tempdir().unwrap(),
        conn,
        _lock: lock,
    }
}

impl Library {
    pub(super) fn put(&self, key: &str, bytes: &[u8]) {
        put_blob_inner(&self.conn, self.data.path(), key, None, bytes).unwrap();
    }
    pub(super) fn read(&self, key: &str) -> Result<Vec<u8>, CommandError> {
        get_blob_inner(&self.conn, self.data.path(), key)
    }
    fn choose(&mut self) {
        choose_book_folder(&mut self.conn, self.data.path(), self.drive.path()).unwrap();
    }
    fn folder(&self) -> PathBuf {
        self.drive.path().join(FOLDER_NAME)
    }
    pub(super) fn built_in(&self, key: &str) -> PathBuf {
        self.data.path().join("blobs").join(blob_file_name(key))
    }
    fn chosen(&self, key: &str) -> PathBuf {
        self.folder().join(blob_file_name(key))
    }
    pub(super) fn move_all(&mut self) -> usize {
        let mut after = String::new();
        let mut moved = 0;
        while let Some(book) = next_book_move(&self.conn, &after).unwrap() {
            after = book.key.clone();
            copy_book_file(self.data.path(), &book, |_| true).unwrap();
            if commit_book_move(&mut self.conn, self.data.path(), &book, 0).unwrap() {
                moved += 1;
            }
        }
        moved
    }
    pub(super) fn sweep(&mut self) -> Option<i64> {
        sweep_leftovers(&mut self.conn, self.data.path(), true).unwrap()
    }
    pub(super) fn status(&self) -> BookStorageStatus {
        book_storage_status(&self.conn).unwrap()
    }
    fn leftovers(&self) -> i64 {
        self.conn
            .query_row("SELECT COUNT(*) FROM book_leftovers", [], |row| row.get(0))
            .unwrap()
    }
    /// The drive is unplugged: its folder is elsewhere until `plug_in`.
    fn unplug(&self) -> PathBuf {
        let away = self.drive.path().join("away");
        fs::rename(self.folder(), &away).unwrap();
        away
    }
    fn plug_in(&self, away: &Path) {
        fs::rename(away, self.folder()).unwrap();
    }
}

pub(super) const A: &str = "bookfile:a";
pub(super) const B: &str = "bookfile:b";

#[test]
fn new_books_go_to_the_chosen_folder_and_everything_else_stays() {
    let mut library = library();
    library.choose();
    library.put(A, b"book");
    library.put("cover:a", b"cover");

    assert_eq!(fs::read(library.chosen(A)).unwrap(), b"book");
    assert!(!library.built_in(A).exists());
    assert!(library.built_in("cover:a").exists());
    assert_eq!(library.read(A).unwrap(), b"book");
    let uri: String = library
        .conn
        .query_row(
            "SELECT storage_uri FROM blob_objects WHERE key = ?1",
            [A],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(uri, format!("blobs/{}", blob_file_name(A)));
    let status = library.status();
    assert_eq!(
        (status.books, status.waiting_books, status.reachable),
        (1, 0, true)
    );
}

#[test]
fn choosing_a_folder_moves_the_books_there_and_back() {
    let mut library = library();
    library.put(A, b"first");
    library.put(B, b"second");
    library.choose();
    let status = library.status();
    assert_eq!((status.waiting_books, status.waiting_bytes), (2, 11));
    // Readable throughout: before, between and after the moves.
    assert_eq!(library.read(A).unwrap(), b"first");

    assert_eq!(library.move_all(), 2);
    assert_eq!(library.read(A).unwrap(), b"first");
    assert!(
        library.built_in(A).exists(),
        "the original waits for the sweep"
    );
    assert_eq!(library.sweep(), None);
    assert!(!library.built_in(A).exists());
    assert_eq!(library.read(B).unwrap(), b"second");
    assert_eq!(library.status().waiting_books, 0);

    use_library_folder(&library.conn, library.data.path()).unwrap();
    assert_eq!(library.move_all(), 2);
    library.sweep();
    assert_eq!(library.read(A).unwrap(), b"first");
    assert!(!library.folder().exists(), "an unused folder is taken back");
    assert_eq!(library.status().folder, None);
}

#[test]
fn a_recent_moves_original_waits_out_its_grace() {
    let mut library = library();
    library.put(A, b"book");
    library.choose();
    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    copy_book_file(library.data.path(), &book, |_| true).unwrap();
    assert!(commit_book_move(
        &mut library.conn,
        library.data.path(),
        &book,
        LEFTOVER_GRACE_MS
    )
    .unwrap());
    let wait = sweep_leftovers(&mut library.conn, library.data.path(), false).unwrap();
    assert!(wait.is_some_and(|wait| wait > 0 && wait <= LEFTOVER_GRACE_MS));
    assert!(library.built_in(A).exists());
}

#[test]
fn an_unplugged_drive_is_an_error_not_a_missing_file() {
    let mut library = library();
    library.choose();
    library.put(A, b"book");
    let away = library.unplug();

    assert_eq!(
        library.read(A).unwrap_err().code,
        CODE_BOOK_STORAGE_UNAVAILABLE
    );
    assert_eq!(
        put_blob_inner(&library.conn, library.data.path(), B, None, b"new")
            .unwrap_err()
            .code,
        CODE_BOOK_STORAGE_UNAVAILABLE
    );
    // An empty mount point must not be filled either.
    fs::create_dir(library.folder()).unwrap();
    assert_eq!(
        put_blob_inner(&library.conn, library.data.path(), B, None, b"new")
            .unwrap_err()
            .code,
        CODE_BOOK_STORAGE_UNAVAILABLE
    );
    assert!(is_empty_folder(&library.folder()));
    let status = library.status();
    assert_eq!((status.reachable, status.unreachable_books), (false, 1));

    fs::remove_dir(library.folder()).unwrap();
    library.plug_in(&away);
    assert_eq!(library.read(A).unwrap(), b"book");
    // A file gone from a folder that is there is a missing file, as before.
    fs::remove_file(library.chosen(A)).unwrap();
    assert_eq!(library.read(A).unwrap(), b"");
}

#[test]
fn a_drive_that_returns_elsewhere_is_recognised() {
    let mut library = library();
    library.choose();
    library.put(A, b"book");
    let other = tempfile::tempdir().unwrap();
    fs::rename(library.folder(), other.path().join(FOLDER_NAME)).unwrap();
    assert!(library.read(A).is_err());

    choose_book_folder(&mut library.conn, library.data.path(), other.path()).unwrap();
    assert_eq!(library.read(A).unwrap(), b"book");
    assert_eq!(library.status().waiting_books, 0);
}

#[test]
fn a_folder_of_another_library_is_left_alone() {
    let mut mine = library();
    let mut theirs = library();
    choose_book_folder(&mut theirs.conn, theirs.data.path(), mine.drive.path()).unwrap();
    mine.choose();
    mine.put(A, b"mine");
    theirs.put(A, b"theirs");
    assert_eq!(mine.read(A).unwrap(), b"mine");
    assert_eq!(theirs.read(A).unwrap(), b"theirs");
    assert!(mine.drive.path().join(format!("{FOLDER_NAME} 2")).is_dir());
}

#[test]
fn the_data_folder_cannot_be_chosen() {
    let mut library = library();
    let inside = library.data.path().join("inside");
    fs::create_dir(&inside).unwrap();
    for folder in [library.data.path().to_owned(), inside] {
        assert_eq!(
            choose_book_folder(&mut library.conn, library.data.path(), &folder)
                .unwrap_err()
                .code,
            CODE_BOOK_STORAGE_INVALID
        );
    }
}

#[test]
fn a_book_deleted_or_replaced_while_it_is_copied_is_not_brought_back() {
    let mut library = library();
    library.put(A, b"book");
    library.put(B, b"old edition");
    library.choose();
    let a = next_book_move(&library.conn, "").unwrap().unwrap();
    copy_book_file(library.data.path(), &a, |_| true).unwrap();
    delete_blob_inner(&library.conn, library.data.path(), A).unwrap();
    assert!(!commit_book_move(&mut library.conn, library.data.path(), &a, 0).unwrap());
    assert!(!library.chosen(A).exists());
    assert!(!a.to.staged(library.data.path(), A).exists());

    let b = next_book_move(&library.conn, "").unwrap().unwrap();
    copy_book_file(library.data.path(), &b, |_| true).unwrap();
    library.put(B, b"new edition");
    assert!(!commit_book_move(&mut library.conn, library.data.path(), &b, 0).unwrap());
    assert_eq!(library.read(B).unwrap(), b"new edition");
    library.sweep();
    assert_eq!(library.read(B).unwrap(), b"new edition");
    assert!(!library.built_in(B).exists());
}

#[test]
fn a_move_cut_short_at_any_point_loses_nothing() {
    let mut library = library();
    library.put(A, b"book");
    library.choose();
    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    // Killed mid-copy: a torn staged file.
    fs::write(book.to.staged(library.data.path(), A), b"bo").unwrap();
    assert_eq!(library.read(A).unwrap(), b"book");
    // Killed after the rename, before the commit.
    fs::write(library.chosen(A), b"book").unwrap();
    assert_eq!(library.read(A).unwrap(), b"book");
    assert_eq!(library.move_all(), 1);
    assert_eq!(library.read(A).unwrap(), b"book");
    // Killed before the sweep: the next one finishes it.
    assert_eq!(library.leftovers(), 1);
    library.sweep();
    assert!(!library.built_in(A).exists());
    assert_eq!(library.leftovers(), 0);
    let names: Vec<_> = fs::read_dir(library.folder())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names.len(), 2, "the marker and the book: {names:?}");
}

#[test]
fn a_stopped_copy_leaves_nothing_behind() {
    let library = library();
    library.put(A, b"book");
    let other = tempfile::tempdir().unwrap();
    let from = blob_place(&library.conn, A).unwrap();
    // Built by hand: on one volume a move is a hard link and never stops.
    let source = from.file(library.data.path(), A);
    fs::remove_file(&source).unwrap();
    let root = BookRoot {
        id: "root".into(),
        path: other.path().to_owned(),
    };
    write_marker(&root).unwrap();
    let book = BookMove {
        key: A.into(),
        bytes: 4,
        sha256: None,
        from,
        to: BlobPlace::Folder(root),
    };
    assert!(matches!(
        copy_book_file(library.data.path(), &book, |_| true),
        Err(MoveFailure::Source(_))
    ));
    assert_eq!(fs::read_dir(other.path()).unwrap().count(), 1);
    fs::remove_file(other.path().join(MARKER_FILE)).unwrap();
    assert!(matches!(
        copy_book_file(library.data.path(), &book, |_| true),
        Err(MoveFailure::Target(error)) if error.code == CODE_BOOK_STORAGE_UNAVAILABLE
    ));
}

#[test]
fn deleting_a_book_on_an_absent_drive_empties_it_later() {
    let mut library = library();
    library.choose();
    library.put(A, b"book");
    library.put(B, b"kept");
    let away = library.unplug();
    delete_blob_inner(&library.conn, library.data.path(), A).unwrap();
    assert_eq!(library.sweep(), None, "nothing to do until it is back");
    library.plug_in(&away);
    library.sweep();
    assert!(!library.chosen(A).exists());
    assert_eq!(library.read(B).unwrap(), b"kept");
}

#[test]
fn a_held_library_neither_loses_nor_moves_a_file() {
    let mut library = library();
    library.put(A, b"moving");
    library.put(B, b"deleted");
    library.choose();
    let book = next_book_move(&library.conn, "").unwrap().unwrap();
    copy_book_file(library.data.path(), &book, |_| true).unwrap();
    let hold = hold_book_files(library.data.path());
    assert!(!commit_book_move(&mut library.conn, library.data.path(), &book, 0).unwrap());
    delete_blob_inner(&library.conn, library.data.path(), B).unwrap();
    assert!(library.sweep().is_some());
    assert!(library.built_in(B).exists());
    drop(hold);
    assert_eq!(library.sweep(), None);
    assert!(!library.built_in(B).exists());
    assert_eq!(library.move_all(), 1);
}

#[test]
fn giving_up_a_lost_drive_leaves_books_without_files() {
    let mut library = library();
    library.choose();
    library.put(A, b"lost");
    let away = library.unplug();
    use_library_folder(&library.conn, library.data.path()).unwrap();
    library.put(B, b"here");
    assert_eq!(library.move_all(), 0);
    assert_eq!(library.status().unreachable_books, 1);

    assert_eq!(give_up_unreachable(&mut library.conn).unwrap(), 1);
    assert_eq!(library.read(A).unwrap(), b"", "not on this device");
    assert_eq!(library.read(B).unwrap(), b"here");
    assert_eq!(library.status().unreachable_books, 0);
    assert!(away.join(blob_file_name(A)).exists());
}

#[test]
fn a_wipe_empties_the_chosen_folder_now_or_when_it_is_back() {
    let mut library = library();
    library.choose();
    library.put(A, b"book");
    fs::write(library.folder().join("mine.txt"), b"not ReadAware's").unwrap();
    let away = library.unplug();
    wipe_all_data_inner(&mut library.conn, library.data.path()).unwrap();
    assert_eq!(library.status().folder, None);
    assert_eq!(library.status().books, 0);
    library.plug_in(&away);
    library.sweep();
    assert!(!library.chosen(A).exists());
    assert!(library.folder().join("mine.txt").exists());
    assert!(!library.folder().join(MARKER_FILE).exists());
}

#[test]
fn placed_files_are_named_as_registered() {
    let mut library = library();
    library.put(A, b"built in");
    library.choose();
    library.put(B, b"chosen");
    let files = placed_files(&library.conn).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(
        files[&format!("blobs/{}", blob_file_name(B))],
        library.chosen(B)
    );
    library.unplug();
    assert_eq!(
        placed_files(&library.conn).unwrap_err().code,
        CODE_BOOK_STORAGE_UNAVAILABLE
    );
}

#[test]
fn relocating_across_drives_copies_and_removes() {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("from"), dir.path().join("to"));
    fs::write(&from, b"bytes").unwrap();
    relocate_file(&from, &to).unwrap();
    assert!(!from.exists());
    assert_eq!(fs::read(&to).unwrap(), b"bytes");
    assert!(relocate_file(&from, &dir.path().join("absent/to")).is_err());
}
