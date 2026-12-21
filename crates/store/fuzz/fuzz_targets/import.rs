//! `import`: the import pipeline on raw bytes under a fuzzed file name —
//! the format decision (name, MIME type, then the leading bytes), the
//! file-name title guess, the native extractor the format selects, the cover
//! normalization and the descriptive fields — and, for some inputs, the whole
//! `import_book` into a real library: a file the shelf can hold always
//! imports, whatever its insides, never failing the commit.
#![no_main]

use std::cell::RefCell;
use std::io::Cursor;
use std::path::PathBuf;

use arbitrary::Unstructured;
use libfuzzer_sys::fuzz_target;
use read_aware_store::book_format::{detect_format, format_from_name, sniff_format};
use read_aware_store::covers::normalize_cover;
use read_aware_store::file_name::parse_file_name;
use read_aware_store::import::{
    extractor_for, import_book, Extractor, ImportBookOutcome, ImportBookRequest, ImportIntent,
    StageFrom,
};
use read_aware_store::storage::{init_db, Db, StoreLock, Wait};
use read_aware_store_fuzz::{check_metadata, scratch_dir, scratch_file, timed};

const EXTENSIONS: &[&str] = &[
    "", ".epub", ".pdf", ".mobi", ".prc", ".azw3", ".azw", ".kf8", ".fb2", ".fb2.zip", ".fbz",
    ".cbz", ".cbr", ".cb7", ".cbt", ".md", ".docx", ".odt", ".rtf", ".txt", ".html", ".bin",
];
const MIME_TYPES: &[&str] = &[
    "",
    "application/epub+zip",
    "application/pdf",
    "application/x-fictionbook+xml",
    "application/octet-stream",
    "text/plain",
];

/// The input's head: fixed-size fields read from the front, so a seed is a
/// short header in front of a real file.
struct Header {
    stem: String,
    extension: u8,
    mime: u8,
    /// Run the whole import into a library.
    library: bool,
}

impl Header {
    fn read(input: &mut Unstructured<'_>) -> arbitrary::Result<Self> {
        let extension = input.arbitrary::<u8>()?;
        let mime = input.arbitrary::<u8>()?;
        let library = input.arbitrary::<u8>()? & 1 == 1;
        let stem_length = input.arbitrary::<u8>()?;
        let stem = String::from_utf8_lossy(input.bytes(usize::from(stem_length))?).into_owned();
        Ok(Self {
            stem,
            extension,
            mime,
            library,
        })
    }
}

/// A library of this process's own, replaced every few hundred imports so
/// its blob store does not grow with the fuzzing run.
struct Library {
    dir: PathBuf,
    db: Db,
    _lock: StoreLock,
    imports: usize,
}

thread_local! {
    static LIBRARY: RefCell<Option<Library>> = const { RefCell::new(None) };
}

fn with_library(run: impl FnOnce(&Library)) {
    LIBRARY.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.as_ref().is_some_and(|library| library.imports >= 256) {
            let old = slot.take().unwrap();
            let dir = old.dir.clone();
            drop(old);
            std::fs::remove_dir_all(&dir).expect("remove the fuzz library");
        }
        let library = slot.get_or_insert_with(|| {
            let dir = scratch_dir().join(format!("library-{}", uuid()));
            std::fs::create_dir_all(&dir).unwrap();
            let lock = StoreLock::acquire(&dir, Wait::Fail).unwrap();
            let db = Db::new(init_db(&dir, &lock, Wait::Fail).unwrap());
            Library {
                dir,
                db,
                _lock: lock,
                imports: 0,
            }
        });
        library.imports += 1;
        run(library);
    });
}

fn uuid() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // A UUID's shape: the process, then a counter.
    let count = NEXT.fetch_add(1, Ordering::Relaxed);
    format!(
        "{:08x}-0000-4000-8000-{:012x}",
        std::process::id(),
        count & 0xffff_ffff_ffff
    )
}

fuzz_target!(|data: &[u8]| {
    let mut input = Unstructured::new(data);
    let Ok(header) = Header::read(&mut input) else {
        return;
    };
    let bytes = input.take_rest();
    let extension = EXTENSIONS[usize::from(header.extension) % EXTENSIONS.len()];
    let stem: String = header
        .stem
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0'))
        .take(200)
        .collect();
    let file_name = format!("{stem}{extension}");
    let mime = MIME_TYPES[usize::from(header.mime) % MIME_TYPES.len()];

    timed("file name", || parse_file_name(&file_name));
    let sniffed = timed("sniff", || sniff_format(&mut Cursor::new(bytes))).unwrap();
    let path = scratch_file("import.bin", bytes);
    let format = match timed("format", || detect_format(&file_name, mime, &path)) {
        Ok(format) => format,
        Err(error) => {
            assert_eq!(error.code, "book/unsupported-format");
            assert!(format_from_name(&file_name, mime).is_none() && sniffed.is_none());
            return;
        }
    };
    if format_from_name(&file_name, mime).is_none() {
        assert_eq!(Some(format), sniffed);
    }
    if let Extractor::Native(extract) = extractor_for(format) {
        if let Ok(metadata) = timed("extract", || extract(&path)) {
            check_metadata(&metadata);
            if let Some(cover) = &metadata.cover {
                timed("cover", || normalize_cover(cover));
            }
        }
    }

    if header.library {
        with_library(|library| {
            let request = ImportBookRequest {
                book_id: uuid(),
                file_name: file_name.clone(),
                mime_type: Some(mime.to_owned()),
                source_path: None,
                origin: None,
                dedupe_by_name: false,
            };
            let outcome = timed("import", || {
                import_book(
                    &library.db,
                    &library.dir,
                    "fuzz",
                    &request,
                    StageFrom::File(&path),
                    ImportIntent::Record,
                )
            });
            match outcome {
                Ok(ImportBookOutcome::Imported { book, .. }) => {
                    assert_eq!(book.format, format);
                }
                Ok(ImportBookOutcome::Duplicate { .. }) => {}
                Err(error) => panic!("a {format} file failed to import: {error}"),
            }
        });
    }
});
