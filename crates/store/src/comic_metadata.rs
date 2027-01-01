//! Import-time cover and metadata for comic archives (`.cbz`).
//!
//! The cover is the first page — the same page the reader opens on, chosen
//! with the same natural ordering the vendored comic loader uses. Metadata,
//! when the archive has any, is ComicRack's `ComicInfo.xml`.

use std::{fs::File, path::Path};

use zip::ZipArchive;

use crate::metadata::{
    clean, cover_image, plain_text, published_date, BookMetadata, DescriptiveFields,
};
use quick_xml::{escape::resolve_xml_entity, events::Event, Reader};

const MAX_COVER_BYTES: u64 = 20 * 1024 * 1024;

/// How many damaged pages a cover is looked for behind, as in the engine.
const COVER_TRIES: usize = 5;

const PICTURES: [&str; 18] = [
    "jpg", "jpeg", "jpe", "jfif", "pjpg", "pjpeg", "pjp", "png", "gif", "bmp", "webp", "svg",
    "jxl", "avif", "tif", "tiff", "heic", "heif",
];

/// The name of a file without its folders, when somebody put the file there:
/// not a folder's own entry, nor what the system that packed it added.
fn base_name(name: &str) -> Option<&str> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let of_the_system = base.starts_with('.')
        || name.split(['/', '\\']).any(|folder| {
            folder.eq_ignore_ascii_case("__MACOSX") || folder.eq_ignore_ascii_case("@eaDir")
        });
    (!base.is_empty() && !of_the_system).then_some(base)
}

/// Whether a file of an archive is a picture somebody put there (`isPicture`
/// in foliate-js).
pub(crate) fn is_picture(name: &str) -> bool {
    base_name(name)
        .and_then(|base| base.rsplit_once('.'))
        .is_some_and(|(_, extension)| PICTURES.contains(&extension.to_ascii_lowercase().as_str()))
}

/// The pages among an archive's files, in the order they are read: the rule of
/// `comicPages` in foliate-js, which opens the comic. Comics are folders of
/// scans packed by whatever was at hand, so the files of the system they were
/// packed on are no pages, and scans without an extension are, when nothing
/// else is there.
fn comic_pages<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let (mut pictures, mut unnamed) = (Vec::new(), Vec::new());
    for name in names {
        let Some(base) = base_name(name) else {
            continue;
        };
        if is_picture(name) {
            pictures.push(name.to_owned());
            continue;
        }
        // Nothing after a dot but a number, as in `page.001`, says what the file is either.
        let says_nothing = base.rsplit_once('.').is_none_or(|(_, extension)| {
            !extension.is_empty() && extension.bytes().all(|byte| byte.is_ascii_digit())
        });
        if says_nothing {
            unnamed.push(name.to_owned());
        }
    }
    let mut pages = if pictures.is_empty() {
        unnamed
    } else {
        pictures
    };
    pages.sort_by(|a, b| natural_cmp(a, b));
    pages
}

pub fn extract_comic_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let file =
        File::open(path).map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
    let mut archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let info = comic_info(&mut archive);

    let names: Vec<String> = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index_raw(index)
                .ok()
                .map(|entry| entry.name().to_owned())
        })
        .collect();
    // A page that is damaged, or no picture at all, leaves the cover to the next.
    let cover = comic_pages(names.iter().map(String::as_str))
        .iter()
        .take(COVER_TRIES)
        .find_map(|name| {
            let mut entry = archive.by_name(name).ok()?;
            crate::book_archive::read_entry_within(&mut entry, MAX_COVER_BYTES)
                .ok()
                .flatten()
                .and_then(cover_image)
        });
    Ok(BookMetadata { cover, ..info })
}

const MAX_COMIC_INFO_BYTES: u64 = 1024 * 1024;

/// `ComicInfo.xml` at the archive root (any case), read with its size bounded.
fn comic_info(archive: &mut ZipArchive<File>) -> BookMetadata {
    let Some(name) = archive
        .file_names()
        .find(|name| name.eq_ignore_ascii_case("ComicInfo.xml"))
        .map(str::to_owned)
    else {
        return BookMetadata::default();
    };
    let Ok(mut entry) = archive.by_name(&name) else {
        return BookMetadata::default();
    };
    // An unreadable or oversized ComicInfo leaves the file name and the
    // first page to describe the book, as a missing one does.
    let Ok(Some(bytes)) = crate::book_archive::read_entry_within(&mut entry, MAX_COMIC_INFO_BYTES)
    else {
        return BookMetadata::default();
    };
    parse_comic_info(&String::from_utf8_lossy(&bytes))
}

/// ComicRack's schema: one element per field, people as comma-separated lists.
pub fn parse_comic_info(xml: &str) -> BookMetadata {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut values: Vec<(String, String)> = Vec::new();
    let mut current: Option<String> = None;
    let mut text = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(element)) => {
                current = Some(String::from_utf8_lossy(element.local_name().as_ref()).into_owned());
                text.clear();
            }
            Ok(Event::Text(value)) => {
                if let Ok(value) = value.decode() {
                    text.push_str(&value);
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                let resolved = match reference.resolve_char_ref() {
                    Ok(Some(character)) => Some(character.to_string()),
                    _ => reference
                        .decode()
                        .ok()
                        .and_then(|name| resolve_xml_entity(&name).map(str::to_owned)),
                };
                text.push_str(&resolved.unwrap_or_default());
            }
            Ok(Event::End(_)) => {
                if let Some(name) = current.take() {
                    values.push((name, std::mem::take(&mut text)));
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let get = |name: &str| {
        values
            .iter()
            .find(|(key, _)| key == name)
            .and_then(|(_, value)| clean(value))
    };
    let people = |name: &str| -> Vec<String> {
        get(name)
            .map(|list| list.split(',').filter_map(clean).collect())
            .unwrap_or_default()
    };
    let mut fields = DescriptiveFields {
        series: get("Series"),
        series_index: get("Number").and_then(|number| number.parse().ok()),
        description: get("Summary").and_then(|summary| plain_text(&summary)),
        publisher: get("Publisher"),
        language: get("LanguageISO"),
        authors: people("Writer"),
        ..DescriptiveFields::default()
    };
    // MARC relators for the comic credits ComicRack records.
    for (element, role) in [
        ("Penciller", "art"),
        ("Inker", "art"),
        ("Colorist", "clr"),
        ("Letterer", "ill"),
        ("CoverArtist", "cov"),
        ("Editor", "edt"),
        ("Translator", "trl"),
    ] {
        for name in people(element) {
            fields.contributors.push((name, role.to_owned()));
        }
    }
    fields.subjects.extend(people("Genre"));
    fields.subjects.extend(people("Tags"));
    if let Some(year) = get("Year") {
        let month = get("Month").map(|month| format!("{month:0>2}"));
        let day = get("Day").map(|day| format!("{day:0>2}"));
        let date = match (month, day) {
            (Some(month), Some(day)) => format!("{year}-{month}-{day}"),
            (Some(month), None) => format!("{year}-{month}"),
            _ => year,
        };
        fields.published = published_date(&date);
    }
    if let Some(gtin) = get("GTIN") {
        fields.add_identifier("isbn", &gtin);
    }
    let author = (!fields.authors.is_empty()).then(|| fields.authors.join(", "));
    BookMetadata {
        title: get("Title"),
        author,
        cover: None,
        fields,
    }
}

/// Compare names with embedded numbers by value, so `page2` precedes `page10`.
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut left = a.chars().peekable();
    let mut right = b.chars().peekable();
    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let left_number = take_number(&mut left);
                let right_number = take_number(&mut right);
                match left_number.cmp(&right_number) {
                    std::cmp::Ordering::Equal => {}
                    other => return other,
                }
            }
            (Some(x), Some(y)) => {
                let (x, y) = (x.to_ascii_lowercase(), y.to_ascii_lowercase());
                match x.cmp(&y) {
                    std::cmp::Ordering::Equal => {}
                    other => return other,
                }
                left.next();
                right.next();
            }
        }
    }
}

fn take_number(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) -> u64 {
    let mut value = 0u64;
    while let Some(digit) = chars.peek().and_then(|c| c.to_digit(10)) {
        value = value.saturating_mul(10).saturating_add(digit as u64);
        chars.next();
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    const PNG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

    #[test]
    fn takes_the_first_page_by_natural_order_and_ignores_non_images() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("comic.cbz");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for name in ["page10.png", "ComicInfo.xml", "page2.png"] {
            writer.start_file(name, options).unwrap();
            if name.ends_with(".png") {
                let mut bytes = PNG.to_vec();
                bytes.push(if name == "page2.png" { 2 } else { 10 });
                writer.write_all(&bytes).unwrap();
            } else {
                writer.write_all(b"<ComicInfo/>").unwrap();
            }
        }
        writer.finish().unwrap();

        let metadata = extract_comic_metadata_from_path(&path).unwrap();
        let cover = metadata.cover.expect("cover");
        assert_eq!(cover.mime, "image/png");
        // page2 sorts before page10, and its payload ends with the byte 2.
        assert_eq!(cover.bytes.last(), Some(&2));
    }

    #[test]
    fn pages_are_told_from_what_lies_beside_them_as_the_engine_does() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("import_cases/comic_page_cases.json")).unwrap();
        for case in cases {
            let names =
                |key: &str| -> Vec<String> { serde_json::from_value(case[key].clone()).unwrap() };
            let files = names("files");
            assert_eq!(
                comic_pages(files.iter().map(String::as_str)),
                names("pages"),
                "{}",
                case["label"]
            );
        }
    }

    #[test]
    fn a_damaged_first_page_leaves_the_cover_to_the_next() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("comic.cbz");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        for (name, bytes) in [
            ("1.PNG", &b""[..]),
            ("2.PNG", b"<html>404"),
            ("3.PNG", &PNG),
        ] {
            writer
                .start_file(name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
        let metadata = extract_comic_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.cover.expect("cover").bytes, PNG);
    }

    #[test]
    fn comic_info_supplies_series_credits_and_dates() {
        let metadata = parse_comic_info(
            r#"<?xml version="1.0"?><ComicInfo><Title>Dawn</Title><Series>Saga</Series><Number>3</Number>
            <Summary>War &amp; love.</Summary><Year>2012</Year><Month>5</Month><Writer>Brian K. Vaughan</Writer>
            <Penciller>Fiona Staples</Penciller><Publisher>Image</Publisher><Genre>Space Opera, Fantasy</Genre>
            <LanguageISO>en</LanguageISO><GTIN>978-1-60706-601-9</GTIN></ComicInfo>"#,
        );
        assert_eq!(metadata.title.as_deref(), Some("Dawn"));
        assert_eq!(metadata.author.as_deref(), Some("Brian K. Vaughan"));
        let fields = metadata.fields;
        assert_eq!(
            (fields.series.as_deref(), fields.series_index),
            (Some("Saga"), Some(3.0))
        );
        assert_eq!(fields.description.as_deref(), Some("War & love."));
        assert_eq!(fields.published.as_deref(), Some("2012-05"));
        assert_eq!(
            fields.contributors,
            vec![("Fiona Staples".into(), "art".into())]
        );
        assert_eq!(fields.subjects, vec!["Space Opera", "Fantasy"]);
        assert_eq!(
            fields.identifiers,
            vec![("isbn".into(), "9781607066019".into())]
        );
    }

    #[test]
    fn an_archive_without_images_yields_no_cover() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("comic.cbz");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("readme.txt", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"nothing here").unwrap();
        writer.finish().unwrap();

        assert_eq!(
            extract_comic_metadata_from_path(&path).unwrap(),
            BookMetadata::default()
        );
    }
}
