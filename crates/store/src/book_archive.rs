//! A book's ZIP archive (EPUB, CBZ), read where the file is.
//!
//! The reading engine used to copy a book's bytes into the webview and unpack
//! them there: every image and stylesheet a page referenced was inflated in
//! JavaScript, one after another, before the page could load. Here the
//! archive is opened natively and read an entry at a time, so the webview
//! asks for the few small documents it parses itself and leaves everything a
//! page merely displays to be fetched by URL, off its main thread.
//!
//! This is not a second parser: the engine still reads the package document,
//! the navigation and the pages. Only the unpacking moved.
use std::{
    collections::HashMap,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use schemars::JsonSchema;
use serde::Serialize;
use zip::{result::ZipError, ZipArchive};

use crate::{
    error::CommandError,
    zip_file::{open_zip, ZipSource},
};

/// One entry read whole into memory may not exceed this: a larger one is a
/// malformed or hostile archive, not a page resource.
const MAX_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
/// A document the engine parses as text (package, navigation, a page).
const MAX_TEXT_BYTES: u64 = 64 * 1024 * 1024;

/// One ZIP entry read whole, or `None` when it holds more than `limit` bytes.
/// Every reader of a book's ZIP entries goes through here. The sizes an entry
/// declares are the archive's claim, and the zip crate inflates past them (it
/// checks only the CRC, at the end), so a few kilobytes that declare a small
/// entry can inflate to gigabytes. The declared size refuses an honest
/// oversized entry before any read and sizes the buffer; the limit holds on
/// the bytes actually read.
pub(crate) fn read_entry_within<R: Read>(
    entry: &mut zip::read::ZipFile<'_, R>,
    limit: u64,
) -> std::io::Result<Option<Vec<u8>>> {
    if entry.size() > limit {
        return Ok(None);
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry.take(limit + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub name: String,
    /// Uncompressed size in bytes: what the engine weighs sections by.
    pub size: u64,
}

pub struct BookArchive {
    path: PathBuf,
    archive: ZipArchive<ZipSource>,
    /// Entries the archive lists under another name than `entry_name` gives them, by that name.
    renamed: HashMap<String, usize>,
}

/// What an entry is called. A ZIP says when its names are UTF-8; the tools
/// that forget to are taken at their bytes, which the zip crate would read as
/// the letters and lines of CP437.
fn entry_name<R: Read>(entry: &zip::read::ZipFile<'_, R>) -> String {
    std::str::from_utf8(entry.name_raw()).map_or_else(|_| entry.name().to_owned(), str::to_owned)
}

/// The file is there but is not what its format says: damaged, truncated or hostile.
fn invalid(message: impl Into<String>) -> CommandError {
    CommandError::new("book/parse-failed", message.into())
}

impl BookArchive {
    pub fn open(path: &Path) -> Result<Self, CommandError> {
        let mut archive = open_zip(path).map_err(|error| match error {
            ZipError::Io(error) => error.into(),
            error => invalid(format!("Book archive is not a readable ZIP: {error}")),
        })?;
        let foreign: Vec<usize> = (0..archive.len())
            .filter(|index| {
                archive
                    .name_for_index(*index)
                    .is_some_and(|name| !name.is_ascii())
            })
            .collect();
        let mut renamed = HashMap::new();
        for index in foreign {
            let Ok(entry) = archive.by_index_raw(index) else {
                continue;
            };
            let name = entry_name(&entry);
            if name != entry.name() {
                renamed.insert(name, index);
            }
        }
        Ok(Self {
            path: path.to_path_buf(),
            archive,
            renamed,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Every file in the archive, in archive order. Directories are not entries.
    pub fn entries(&mut self) -> Vec<ArchiveEntry> {
        let mut entries = Vec::with_capacity(self.archive.len());
        for index in 0..self.archive.len() {
            // An unreadable header hides that one entry, not the book.
            let Ok(entry) = self.archive.by_index_raw(index) else {
                continue;
            };
            if entry.is_dir() {
                continue;
            }
            entries.push(ArchiveEntry {
                name: entry_name(&entry),
                size: entry.size(),
            });
        }
        entries
    }

    /// An entry's bytes when it holds no more than `limit` of them.
    pub(crate) fn read_bounded(
        &mut self,
        name: &str,
        limit: u64,
    ) -> Result<Option<Vec<u8>>, CommandError> {
        let found = match self.renamed.get(name) {
            Some(index) => self.archive.by_index(*index),
            None => self.archive.by_name(name),
        };
        let mut entry = match found {
            Ok(entry) => entry,
            Err(ZipError::FileNotFound) => return Ok(None),
            Err(error) => {
                return Err(invalid(format!(
                    "Book archive entry {name} is unreadable: {error}"
                )))
            }
        };
        if entry.is_dir() {
            return Ok(None);
        }
        match read_entry_within(&mut entry, limit) {
            Ok(Some(bytes)) => Ok(Some(bytes)),
            Ok(None) => Err(invalid(format!(
                "Book archive entry {name} exceeds the {limit}-byte limit"
            ))),
            Err(error) => Err(invalid(format!(
                "Book archive entry {name} is unreadable: {error}"
            ))),
        }
    }

    /// An entry's bytes, or `None` when the archive has no such file.
    pub fn read(&mut self, name: &str) -> Result<Option<Vec<u8>>, CommandError> {
        self.read_bounded(name, MAX_ENTRY_BYTES)
    }

    /// An entry decoded as the engine decodes it (`decode_text`).
    pub fn read_text(&mut self, name: &str) -> Result<Option<String>, CommandError> {
        let Some(bytes) = self.read_bounded(name, MAX_TEXT_BYTES)? else {
            return Ok(None);
        };
        Ok(Some(decode_text(&bytes)))
    }
}

/// The text of a book's document, in whatever encoding it was written: the
/// rule of `decodeEntryText` in foliate-js, which reads the archives the
/// webview unpacks itself. EPUB allows UTF-8 and UTF-16. Old converters also
/// left files in the encoding of the country they worked in, which the file
/// declares; and files that were converted since still declare what they once
/// were. So bytes that are UTF-8 are read as UTF-8 whatever they say, and the
/// declaration counts only for the rest. Bytes that no reading explains are
/// replaced rather than refused, and a byte-order mark is dropped.
pub(crate) fn decode_text(bytes: &[u8]) -> String {
    match bytes {
        [0xFF, 0xFE, ..] | [b'<', 0, ..] => return decode_with(encoding_rs::UTF_16LE, bytes),
        [0xFE, 0xFF, ..] | [0, b'<', ..] => return decode_with(encoding_rs::UTF_16BE, bytes),
        _ => {}
    }
    let plain = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if let Ok(text) = std::str::from_utf8(plain) {
        return text.to_owned();
    }
    match declared_encoding(bytes) {
        Some(encoding) => decode_with(encoding, bytes),
        None => String::from_utf8_lossy(plain).into_owned(),
    }
}

fn decode_with(encoding: &'static encoding_rs::Encoding, bytes: &[u8]) -> String {
    encoding.decode_with_bom_removal(bytes).0.into_owned()
}

/// Where a document names its encoding: an XML declaration, a `<meta>` of
/// HTML, a stylesheet's first rule.
fn declared_encoding(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    static DECLARATION: LazyLock<regex::bytes::Regex> = LazyLock::new(|| {
        regex::bytes::Regex::new(
            r#"(?i-u)(?:encoding\s*=|charset\s*=|@charset)\s*["']?\s*([\w.:-]+)"#,
        )
        .expect("a valid pattern")
    });
    let head = &bytes[..bytes.len().min(1024)];
    let label = DECLARATION.captures(head)?.get(1)?.as_bytes();
    // A document that could be read for its declaration is not in UTF-16.
    encoding_rs::Encoding::for_label_no_replacement(label)
        .filter(|encoding| encoding.is_ascii_compatible())
}

/// The entry a resource URL's path names: percent-decoded UTF-8. A path that
/// does not decode names no entry.
pub fn entry_name_from_url_path(path: &str) -> Option<String> {
    percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .ok()
        .map(|name| name.into_owned())
}

/// The media type a page resource is served with. The archive does not record
/// one and the webview refuses a font or an SVG image served as plain bytes,
/// so it follows the entry's extension, then the bytes for images.
///
/// A book is untrusted content, and these responses come from the app's own
/// resource scheme. Only what a page displays gets a type the webview acts on:
/// an entry that could run as a document or a script (HTML, XHTML, XML,
/// JavaScript) is served as opaque bytes, which the engine can still read but
/// nothing can navigate to or execute. See also `RESOURCE_CONTENT_POLICY`.
pub fn entry_media_type(name: &str, bytes: &[u8]) -> &'static str {
    let extension = name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "css" => "text/css",
        "svg" => "image/svg+xml",
        "txt" => "text/plain",
        "jpg" | "jpeg" | "jpe" | "jfif" | "pjpg" | "pjpeg" | "pjp" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "jxl" => "image/jxl",
        "heic" | "heif" => "image/heic",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttc" => "font/collection",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "wav" => "audio/wav",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        _ => crate::metadata::image_mime(bytes).unwrap_or("application/octet-stream"),
    }
}

/// The `Content-Security-Policy` every book resource response carries: opened
/// as a document (an SVG is one), it runs nothing and loads nothing, whatever
/// its bytes say. Inline styles stay, which an SVG shown as an image needs.
pub const RESOURCE_CONTENT_POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    fn archive(entries: &[(&str, &[u8], CompressionMethod)]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        for (name, bytes, method) in entries {
            if name.ends_with('/') {
                writer
                    .add_directory(name.trim_end_matches('/'), SimpleFileOptions::default())
                    .unwrap();
                continue;
            }
            writer
                .start_file(
                    *name,
                    SimpleFileOptions::default().compression_method(*method),
                )
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
        (dir, path)
    }

    /// The zip crate inflates an entry past the size it declares, so the
    /// limit is held on the bytes read, not on the archive's word.
    #[test]
    fn an_entry_that_inflates_past_its_declared_size_is_refused_at_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bomb.epub");
        let inflated = vec![b'a'; 4 * 1024 * 1024];
        crate::fuzz_regressions::lying_zip(&path, &[("page.xhtml", &inflated)], 16);
        let mut zip = ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let mut entry = zip.by_name("page.xhtml").unwrap();
        assert_eq!(entry.size(), 16);
        assert_eq!(read_entry_within(&mut entry, 64 * 1024).unwrap(), None);
        drop(entry);
        let mut entry = zip.by_name("page.xhtml").unwrap();
        // An honest limit still reads what the entry really holds.
        assert_eq!(
            read_entry_within(&mut entry, 8 * 1024 * 1024)
                .unwrap()
                .map(|bytes| bytes.len()),
            Some(inflated.len())
        );
    }

    #[test]
    fn lists_files_with_uncompressed_sizes_and_reads_them_by_name() {
        let page = "<html><body>text</body></html>".repeat(200);
        let (_dir, path) = archive(&[
            (
                "mimetype",
                b"application/epub+zip",
                CompressionMethod::Stored,
            ),
            ("OEBPS/", b"", CompressionMethod::Stored),
            (
                "OEBPS/Text/one.xhtml",
                page.as_bytes(),
                CompressionMethod::Deflated,
            ),
            (
                "OEBPS/Images/a b.png",
                b"\x89PNG\r\n\x1a\nrest",
                CompressionMethod::Stored,
            ),
        ]);
        let mut book = BookArchive::open(&path).unwrap();
        assert_eq!(
            book.entries(),
            vec![
                ArchiveEntry {
                    name: "mimetype".into(),
                    size: 20
                },
                ArchiveEntry {
                    name: "OEBPS/Text/one.xhtml".into(),
                    size: page.len() as u64
                },
                ArchiveEntry {
                    name: "OEBPS/Images/a b.png".into(),
                    size: 12
                },
            ]
        );
        assert_eq!(
            book.read_text("OEBPS/Text/one.xhtml").unwrap().unwrap(),
            page
        );
        assert_eq!(
            book.read("OEBPS/Images/a b.png").unwrap().unwrap(),
            b"\x89PNG\r\n\x1a\nrest"
        );
        // Absent files and directories are not content; neither is an error.
        assert_eq!(book.read("OEBPS/missing.css").unwrap(), None);
        assert_eq!(book.read("OEBPS/").unwrap(), None);
        // The same archive answers again after a miss.
        assert_eq!(
            book.read_text("mimetype").unwrap().unwrap(),
            "application/epub+zip"
        );
    }

    /// The same bytes and answers as `entry-text.test.ts`.
    #[test]
    fn text_is_read_in_the_encoding_it_was_written_in() {
        let utf16 = |text: &str, big: bool| -> Vec<u8> {
            text.encode_utf16()
                .flat_map(|unit| {
                    if big {
                        unit.to_be_bytes()
                    } else {
                        unit.to_le_bytes()
                    }
                })
                .collect()
        };
        for big in [false, true] {
            assert_eq!(
                decode_text(&utf16("\u{feff}<p>\u{4e2d}</p>", big)),
                "<p>中</p>"
            );
            assert_eq!(decode_text(&utf16("<p>\u{4e2d}</p>", big)), "<p>中</p>");
        }
        // 中文 in GBK, declared by XML, by HTML and by nobody.
        let xml = b"<?xml version='1.0' encoding='gb2312'?><p>\xd6\xd0\xce\xc4</p>";
        assert!(decode_text(xml).ends_with("<p>中文</p>"));
        let html = b"<meta content='text/html; charset=GBK'><p>\xd6\xd0\xce\xc4</p>";
        assert!(decode_text(html).ends_with("<p>中文</p>"));
        assert_eq!(decode_text(b"<p>\xd6\xd0</p>"), "<p>\u{fffd}\u{fffd}</p>");
        // Converted since, with the declaration left as it was.
        let converted = "<?xml version='1.0' encoding='gb2312'?><p>中文</p>";
        assert_eq!(decode_text(converted.as_bytes()), converted);
        // An encoding nobody knows, and one the document cannot be in.
        assert!(decode_text(b"<?xml encoding='none'?>\xe9").ends_with('\u{fffd}'));
        assert!(decode_text(b"<?xml encoding='utf-16'?>\xe9").ends_with('\u{fffd}'));
    }

    #[test]
    fn names_in_utf8_that_the_archive_does_not_mark_are_read_as_what_they_spell() {
        let (_dir, path) = archive(&[
            ("第一章.xhtml", b"one", CompressionMethod::Deflated),
            ("plain.xhtml", b"two", CompressionMethod::Deflated),
        ]);
        let mut zip = std::fs::read(&path).unwrap();
        // Bit 11 of an entry's flags says that its name is UTF-8.
        for at in 0..zip.len() - 10 {
            match &zip[at..at + 4] {
                b"PK\x03\x04" => zip[at + 7] &= !8,
                b"PK\x01\x02" => zip[at + 9] &= !8,
                _ => {}
            }
        }
        std::fs::write(&path, zip).unwrap();
        let mut book = BookArchive::open(&path).unwrap();
        let names: Vec<String> = book.entries().into_iter().map(|entry| entry.name).collect();
        assert_eq!(names, ["第一章.xhtml", "plain.xhtml"]);
        assert_eq!(book.read("第一章.xhtml").unwrap().unwrap(), b"one");
        assert_eq!(book.read("plain.xhtml").unwrap().unwrap(), b"two");
        assert_eq!(book.read("第二章.xhtml").unwrap(), None);
    }

    #[test]
    fn text_is_utf8_without_its_byte_order_mark_and_never_refused_for_bad_bytes() {
        let (_dir, path) = archive(&[
            (
                "bom.opf",
                b"\xEF\xBB\xBF<package/>",
                CompressionMethod::Stored,
            ),
            ("broken.xhtml", b"<p>caf\xE9</p>", CompressionMethod::Stored),
            (
                "中文.xhtml",
                "<p>中文</p>".as_bytes(),
                CompressionMethod::Deflated,
            ),
        ]);
        let mut book = BookArchive::open(&path).unwrap();
        assert_eq!(book.read_text("bom.opf").unwrap().unwrap(), "<package/>");
        assert_eq!(
            book.read_text("broken.xhtml").unwrap().unwrap(),
            "<p>caf\u{fffd}</p>"
        );
        assert_eq!(
            book.read_text("中文.xhtml").unwrap().unwrap(),
            "<p>中文</p>"
        );
    }

    #[test]
    fn a_file_that_is_not_an_archive_is_damaged_and_a_missing_one_is_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.epub");
        std::fs::write(&path, b"not a zip").unwrap();
        let error = BookArchive::open(&path).err().unwrap();
        assert_eq!(error.code, "book/parse-failed");
        let missing = BookArchive::open(&dir.path().join("absent.epub"))
            .err()
            .unwrap();
        assert_eq!(missing.code, "fs/not-found");
    }

    #[test]
    fn a_resource_url_path_names_its_entry_percent_decoded() {
        assert_eq!(
            entry_name_from_url_path("OEBPS/Images/a%20b.png").as_deref(),
            Some("OEBPS/Images/a b.png")
        );
        assert_eq!(
            entry_name_from_url_path("%E4%B8%AD%E6%96%87.xhtml").as_deref(),
            Some("中文.xhtml")
        );
        assert_eq!(
            entry_name_from_url_path("plain.css").as_deref(),
            Some("plain.css")
        );
        assert_eq!(entry_name_from_url_path("bad%FFname"), None);
    }

    #[test]
    fn media_types_follow_the_extension_and_fall_back_to_image_bytes() {
        assert_eq!(entry_media_type("OEBPS/Styles/main.CSS", b""), "text/css");
        assert_eq!(entry_media_type("fonts/a.woff2", b""), "font/woff2");
        assert_eq!(entry_media_type("fonts/a.otf", b""), "font/otf");
        assert_eq!(entry_media_type("img/photo.JPG", b""), "image/jpeg");
        assert_eq!(entry_media_type("img/figure.svg", b""), "image/svg+xml");
        // Nothing a book carries is served as a document or a script.
        for active in [
            "page.xhtml",
            "page.HTML",
            "run.js",
            "package.opf",
            "toc.ncx",
            "data.xml",
        ] {
            assert_eq!(
                entry_media_type(active, b"<html/>"),
                "application/octet-stream"
            );
        }
        assert_eq!(entry_media_type("cover", b"\x89PNG\r\n\x1a\n"), "image/png");
        assert_eq!(
            entry_media_type("data.bin", b"plain"),
            "application/octet-stream"
        );
    }
}
