//! Import-time cover and metadata for comic archives (`.cbz`).
//!
//! The cover is the first page — the same page the reader opens on, chosen
//! with the same natural ordering the vendored comic loader uses. Metadata,
//! when the archive has any, is ComicRack's `ComicInfo.xml`.

use std::{fs::File, io::Read, path::Path};

use zip::ZipArchive;

use crate::metadata::{
    clean, cover_image, plain_text, published_date, BookMetadata, DescriptiveFields,
};
use quick_xml::{escape::resolve_xml_entity, events::Event, Reader};

const MAX_COVER_BYTES: u64 = 20 * 1024 * 1024;

const IMAGE_EXTENSIONS: [&str; 9] = [
    ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg", ".jxl", ".avif",
];

pub fn extract_comic_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let file =
        File::open(path).map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
    let mut archive = ZipArchive::new(file).map_err(|error| error.to_string())?;
    let info = comic_info(&mut archive);

    let mut names: Vec<String> = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index(index)
                .ok()
                .map(|entry| entry.name().to_owned())
        })
        .filter(|name| {
            let lower = name.to_ascii_lowercase();
            IMAGE_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
        })
        .collect();
    names.sort_by(|a, b| natural_cmp(a, b));

    let cover = match names.first() {
        Some(first) => {
            let mut entry = archive.by_name(first).map_err(|error| error.to_string())?;
            if entry.size() > MAX_COVER_BYTES {
                None
            } else {
                let mut bytes = Vec::with_capacity(entry.size() as usize);
                (&mut entry)
                    .take(MAX_COVER_BYTES)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                cover_image(bytes)
            }
        }
        None => None,
    };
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
    let Ok(entry) = archive.by_name(&name) else {
        return BookMetadata::default();
    };
    let mut bytes = Vec::new();
    if entry
        .take(MAX_COMIC_INFO_BYTES)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return BookMetadata::default();
    }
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
