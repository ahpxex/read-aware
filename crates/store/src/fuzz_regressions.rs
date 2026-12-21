//! What fuzzing the readers of untrusted book files found, kept as tests
//! that run on stable with the rest of the suite (`crates/store/fuzz`,
//! docs/development/testing.md).
//!
//! Every file under `src/fuzz_cases/<reader>/` is a minimized input that
//! once crashed, hung or over-allocated a reader: the concrete file (a fuzz
//! target that builds its input writes it out with `READ_AWARE_FUZZ_DUMP`).
//! Each is replayed through the reader its directory names, which must
//! answer — a result or an error — and do so in bounded time. A fix's own
//! assertions (the error it now returns, what it still reads) sit in the
//! fixed module's tests; inputs too large to keep (a document nested a
//! hundred thousand deep) are generated there.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

/// Run `work` on its own thread and fail if it has not finished within
/// `limit`: a reader that loops or goes quadratic on a hostile input fails
/// the test rather than hanging the suite.
pub(crate) fn finishes_within<T: Send + 'static>(
    limit: Duration,
    work: impl FnOnce() -> T + Send + 'static,
) -> T {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        // The receiver is gone only when the test already failed.
        let _ = sender.send(work());
    });
    match receiver.recv_timeout(limit) {
        Ok(value) => value,
        Err(mpsc::RecvTimeoutError::Timeout) => panic!("did not finish within {limit:?}"),
        Err(mpsc::RecvTimeoutError::Disconnected) => panic!("the work panicked"),
    }
}

/// Unoptimized test builds read slower than the shipped app; a fixed input
/// finishes in well under a second either way, an unfixed one in minutes.
pub(crate) const REPLAY_LIMIT: Duration = Duration::from_secs(30);

/// Write a ZIP whose entries are deflated honestly but declare `declared`
/// uncompressed bytes each, in both the local and the central header: the
/// archive a hostile book is, where a few kilobytes inflate to megabytes.
pub(crate) fn lying_zip(path: &Path, entries: &[(&str, &[u8])], declared: u32) {
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    let mut zip = writer.finish().unwrap().into_inner();
    let declared = declared.to_le_bytes();
    let mut at = 0;
    while at + 46 <= zip.len() {
        match &zip[at..at + 4] {
            // Local header: uncompressed size at 22.
            b"PK\x03\x04" => zip[at + 22..at + 26].copy_from_slice(&declared),
            // Central directory header: uncompressed size at 24.
            b"PK\x01\x02" => zip[at + 24..at + 28].copy_from_slice(&declared),
            _ => {}
        }
        at += 1;
    }
    std::fs::write(path, zip).unwrap();
}

fn cases(reader: &str) -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/fuzz_cases")
        .join(reader);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_file())
        .collect();
    files.sort();
    files
}

/// Replay every case of `reader` through `read`, each in bounded time.
fn replay(reader: &str, read: fn(&Path)) {
    for case in cases(reader) {
        let path = case.clone();
        finishes_within(REPLAY_LIMIT, move || read(&path));
        eprintln!("replayed {}", case.display());
    }
}

/// The metadata an extractor reads, then the cover it found, normalized.
fn extract(format: &'static str) -> fn(&Path) {
    match format {
        "epub" => |path| settle(crate::book_metadata::extract_epub_metadata_from_path(path)),
        "mobi" => |path| settle(crate::mobi_metadata::extract_mobi_metadata_from_path(path)),
        "fb2" => |path| settle(crate::fb2_metadata::extract_fb2_metadata_from_path(path)),
        "cbz" => |path| {
            settle(crate::comic_metadata::extract_comic_metadata_from_path(
                path,
            ))
        },
        "docx" => |path| {
            settle(crate::office_metadata::extract_docx_metadata_from_path(
                path,
            ))
        },
        "odt" => |path| settle(crate::office_metadata::extract_odt_metadata_from_path(path)),
        _ => unreachable!("no extractor for {format}"),
    }
}

fn settle(result: Result<crate::metadata::BookMetadata, String>) {
    if let Ok(metadata) = result {
        let _ = metadata.fields.to_fields();
        if let Some(cover) = &metadata.cover {
            let _ = crate::covers::normalize_cover(cover);
        }
    }
}

#[test]
fn epub_cases_are_read_in_bounded_time() {
    replay("epub", extract("epub"));
}

#[test]
fn mobi_cases_are_read_in_bounded_time() {
    replay("mobi", extract("mobi"));
}

#[test]
fn fb2_cases_are_read_in_bounded_time() {
    replay("fb2", extract("fb2"));
}

#[test]
fn comic_cases_are_read_in_bounded_time() {
    replay("cbz", extract("cbz"));
}

#[test]
fn office_cases_are_read_in_bounded_time() {
    replay("docx", extract("docx"));
    replay("odt", extract("odt"));
}

#[test]
fn archive_cases_are_read_in_bounded_time() {
    replay("archive", |path| {
        let Ok(mut archive) = crate::book_archive::BookArchive::open(path) else {
            return;
        };
        for entry in archive.entries() {
            let _ = archive.read(&entry.name);
            let _ = archive.read_text(&entry.name);
        }
    });
}

#[test]
fn palm_cases_are_read_in_bounded_time() {
    use crate::palm_book::{PalmBook, TextCoding};
    replay("palm", |path| {
        let Ok(mut book) = PalmBook::open(path) else {
            return;
        };
        let count = book.record_lengths().len();
        let magics = book.record_magics().unwrap_or_default();
        // The tables a HUFF/CDIC book would name: each HUFF record and the
        // CDIC records after it.
        let huff: Vec<(u32, u32)> = magics
            .iter()
            .enumerate()
            .filter(|(_, magic)| magic.as_str() == "HUFF")
            .map(|(index, _)| {
                let tables = magics[index + 1..]
                    .iter()
                    .take_while(|magic| magic.as_str() == "CDIC")
                    .count();
                (index as u32, tables as u32 + 1)
            })
            .collect();
        for index in 0..count {
            let _ = book.resource(index);
        }
        for compression in [1, 2, 17480] {
            for trailing_flags in [0, 1, 2, 3, 0xffff_ffff] {
                for &(huffcdic, huffcdic_count) in huff.iter().chain([(0, 0)].iter()) {
                    let coding = TextCoding {
                        compression,
                        trailing_flags,
                        huffcdic,
                        huffcdic_count,
                    };
                    let _ = book.text_records(1.min(count - 1), count - 1, coding);
                }
            }
        }
    });
}

#[test]
fn cover_cases_are_normalized_in_bounded_time() {
    replay("cover", |path| {
        let bytes = std::fs::read(path).unwrap();
        let _ = crate::covers::plausible_cover(&bytes);
        if let Some(cover) = crate::metadata::cover_image(bytes) {
            let _ = crate::covers::normalize_cover(&cover);
        }
    });
}

#[test]
fn kobo_cases_are_read_in_bounded_time() {
    replay("kobo", |path| {
        let _ = crate::kobo_annotations::read_kobo_annotations(path);
    });
}

#[test]
fn sniff_cases_are_decided_in_bounded_time() {
    replay("sniff", |path| {
        let mut file = std::fs::File::open(path).unwrap();
        let _ = crate::book_format::sniff_format(&mut file);
    });
}
