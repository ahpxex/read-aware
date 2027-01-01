//! Import-time metadata for FictionBook 2, plain (`.fb2`) or zipped
//! (`.fb2.zip` / `.fbz`).
//!
//! FB2 keeps its metadata in `<description><title-info>` at the head of the
//! file and its images, base64-encoded, in `<binary>` elements at the tail.
//! One streaming pass reads the first and, if the title info named a cover,
//! carries on to the matching binary — decoding no other image on the way.

use std::{collections::HashMap, fs::File, io::Read, path::Path};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use zip::ZipArchive;

use crate::book_archive::decode_text;
use crate::lenient_xml::{
    attribute_value, lenient_reader, reference_text, without_control_characters,
};
use crate::metadata::{clean, cover_image, published_date, BookMetadata, DescriptiveFields};

/// FB2 books are single XML documents; a very large one is still bounded.
const MAX_XML_BYTES: u64 = 96 * 1024 * 1024;
const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;

#[derive(Default)]
struct TitleInfo {
    title: String,
    author_parts: Vec<String>,
    cover_id: Option<String>,
}

pub fn extract_fb2_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let xml = read_document(path)?;
    Ok(parse_fb2(&xml))
}

/// Read the FictionBook document, unwrapping the ZIP form when present.
fn read_document(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
    let mut head = [0u8; 4];
    let is_zip = matches!(file.read(&mut head), Ok(4)) && head == [0x50, 0x4b, 0x03, 0x04];

    let bytes = if is_zip {
        let mut archive = ZipArchive::new(File::open(path).map_err(|e| e.to_string())?)
            .map_err(|error| error.to_string())?;
        let names: Vec<(usize, String)> = (0..archive.len())
            .filter_map(|index| {
                let entry = archive.by_index(index).ok()?;
                entry
                    .is_file()
                    .then(|| (index, entry.name().to_ascii_lowercase()))
            })
            .collect();
        let (index, _) = names
            .iter()
            .find(|(_, name)| name.ends_with(".fb2"))
            .or(names.first())
            .ok_or("Zipped FictionBook holds no document")?;
        let mut entry = archive
            .by_index(*index)
            .map_err(|error| error.to_string())?;
        crate::book_archive::read_entry_within(&mut entry, MAX_XML_BYTES)
            .map_err(|error| error.to_string())?
            .ok_or("FictionBook exceeds the size limit for metadata extraction")?
    } else {
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        if size > MAX_XML_BYTES {
            return Err("FictionBook exceeds the size limit for metadata extraction".into());
        }
        let mut bytes = Vec::with_capacity(size as usize);
        File::open(path)
            .map_err(|e| e.to_string())?
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        bytes
    };

    Ok(without_control_characters(decode_text(&bytes)))
}

fn parse_fb2(xml: &str) -> BookMetadata {
    let mut reader = lenient_reader(xml);
    // Keep the spaces around entity references: "A &amp; B" arrives as three
    // events, and trimming each would glue the parts together. `clean` collapses
    // the assembled field once at the end.
    reader.config_mut().trim_text(false);

    let mut info = TitleInfo::default();
    let mut in_title_info = false;
    let mut in_author = false;
    let mut field: Option<&'static str> = None;
    let mut binary: Option<(String, String)> = None;
    let mut cover: Option<Vec<u8>> = None;
    // Coverless fallback: the first sizeable image binary in the file.
    let mut in_fallback_binary = false;
    let mut fallback: Option<Vec<u8>> = None;

    loop {
        // Where the document makes no sense any more, what it said before still does.
        let Ok(event) = reader.read_event() else {
            break;
        };
        match event {
            Event::Start(element) => match element.local_name().as_ref() {
                b"title-info" => in_title_info = true,
                b"author" if in_title_info => in_author = true,
                b"book-title" if in_title_info => field = Some("title"),
                b"first-name" | b"middle-name" | b"last-name" | b"nickname" if in_author => {
                    field = Some("author");
                }
                b"binary" => {
                    let id = attribute(&element, &reader, b"id").unwrap_or_default();
                    let content_type =
                        attribute(&element, &reader, b"content-type").unwrap_or_default();
                    // Only the cover binary is worth decoding; skip the rest.
                    if info
                        .cover_id
                        .as_deref()
                        .is_some_and(|wanted| wanted == id.trim_start_matches('#'))
                    {
                        binary = Some((id, content_type));
                    } else if fallback.is_none() && content_type.starts_with("image/") {
                        in_fallback_binary = true;
                    }
                }
                b"image" if in_title_info && info.cover_id.is_none() => {
                    info.cover_id = cover_reference(&element, &reader);
                }
                _ => {}
            },
            Event::Empty(element) if element.local_name().as_ref() == b"image" => {
                if in_title_info && info.cover_id.is_none() {
                    info.cover_id = cover_reference(&element, &reader);
                }
            }
            Event::Text(text) => {
                let Ok(value) = text.decode() else { continue };
                match field {
                    Some("title") => info.title.push_str(&value),
                    Some("author") => {
                        if let Some(part) = clean(&*value) {
                            info.author_parts.push(part);
                        }
                    }
                    _ => {}
                }
                if binary.is_some() && cover.is_none() {
                    let packed: String = value.split_whitespace().collect();
                    cover = STANDARD
                        .decode(packed)
                        .ok()
                        .filter(|bytes| bytes.len() <= MAX_COVER_BYTES);
                } else if in_fallback_binary && fallback.is_none() {
                    let packed: String = value.split_whitespace().collect();
                    fallback = STANDARD
                        .decode(packed)
                        .ok()
                        .filter(|bytes| bytes.len() <= MAX_COVER_BYTES)
                        .filter(|bytes| crate::covers::plausible_cover(bytes));
                }
            }
            // Entity references arrive as their own event; a title like
            // "Отцы &amp; дети" would otherwise lose everything after "Отцы".
            Event::GeneralRef(reference) => {
                let Ok(resolved) = reference_text(&reference) else {
                    continue;
                };
                match field {
                    Some("title") => info.title.push_str(&resolved),
                    Some("author") => info.author_parts.push(resolved),
                    _ => {}
                }
            }
            Event::End(element) => match element.local_name().as_ref() {
                b"title-info" => in_title_info = false,
                b"author" => {
                    in_author = false;
                    field = None;
                }
                b"binary" => {
                    if cover.is_some() {
                        break;
                    }
                    binary = None;
                    in_fallback_binary = false;
                }
                _ => field = None,
            },
            Event::Eof => break,
            _ => {}
        }

        // Nothing after the cover binary can change the answer; a book that
        // names no cover is settled by its first sizeable image just the same
        // (binaries sit past the description, so the title is complete).
        if cover.is_some() || (info.cover_id.is_none() && fallback.is_some()) {
            break;
        }
    }

    BookMetadata {
        title: clean(&info.title),
        author: clean(info.author_parts.join(" ")),
        cover: cover.or(fallback).and_then(cover_image),
        fields: description_fields(xml),
    }
}

/// The id of the binary an `<image>` shows.
fn cover_reference(image: &BytesStart<'_>, reader: &Reader<&[u8]>) -> Option<String> {
    attribute(image, reader, b"href").map(|href| href.trim_start_matches('#').to_owned())
}

/// An FB2 person's sort name from `[first, middle, last, nickname]`: "last,
/// first middle", or none without a last name or with a nickname (which the
/// engine shows instead of the name). Mirrors foliate-js `fb2.ts`.
fn person_sort_name(parts: &[Option<String>; 4]) -> Option<String> {
    let [first, middle, last, nickname] = parts;
    if nickname.is_some() {
        return None;
    }
    let last = last.as_deref()?;
    let given = [first.as_deref(), middle.as_deref()]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");
    Some(if given.is_empty() {
        last.to_owned()
    } else {
        format!("{last}, {given}")
    })
}

/// The `<description>` block's descriptive fields: authors and translators,
/// genres and keywords, the annotation, language and series from
/// `<title-info>`; publisher, year and ISBN from `<publish-info>`.
fn description_fields(xml: &str) -> DescriptiveFields {
    let mut reader = lenient_reader(xml);
    reader.config_mut().trim_text(false);
    let mut fields = DescriptiveFields::default();
    let mut path = ElementPath::default();
    let mut text = String::new();
    let mut person: Vec<String> = Vec::new();
    // The current person's names by part, for the sort name: "last, first
    // middle" when there is a last name and no nickname (as the engine does).
    let mut parts: [Option<String>; 4] = Default::default();
    let mut annotation: Vec<String> = Vec::new();
    let mut written_year: Option<String> = None;
    let sequence =
        |element: &BytesStart<'_>, reader: &Reader<&[u8]>, fields: &mut DescriptiveFields| {
            if fields.series.is_none() {
                fields.series = attribute(element, reader, b"name").and_then(|name| clean(&name));
                fields.series_index = attribute(element, reader, b"number")
                    .and_then(|number| number.trim().parse().ok());
            }
        };
    loop {
        match reader.read_event() {
            Ok(Event::Start(element)) => {
                let name = String::from_utf8_lossy(element.local_name().as_ref()).into_owned();
                if name == "sequence" && path.within(Section::Description) {
                    sequence(&element, &reader, &mut fields);
                }
                path.push(name);
                text.clear();
            }
            Ok(Event::Empty(element)) if element.local_name().as_ref() == b"sequence" => {
                if path.within(Section::Description) {
                    sequence(&element, &reader, &mut fields);
                }
            }
            Ok(Event::Text(value)) => {
                if let Ok(value) = value.decode() {
                    text.push_str(&value);
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                text.push_str(&reference_text(&reference).unwrap_or_default());
            }
            Ok(Event::End(element)) => {
                let name = String::from_utf8_lossy(element.local_name().as_ref()).into_owned();
                // An end that nothing began ends nothing.
                if !path.close(&name) {
                    continue;
                }
                let parent = path.last().map(String::as_str);
                let in_title = path.within(Section::TitleInfo);
                let in_publish = path.within(Section::PublishInfo);
                let value = clean(&text);
                match (name.as_str(), parent) {
                    ("description", _) => break,
                    (
                        "first-name" | "middle-name" | "last-name" | "nickname",
                        Some("author" | "translator"),
                    ) => {
                        let slot = match name.as_str() {
                            "first-name" => 0,
                            "middle-name" => 1,
                            "last-name" => 2,
                            _ => 3,
                        };
                        if parts[slot].is_none() {
                            parts[slot] = value.clone();
                        }
                        person.extend(value);
                    }
                    ("author", _) if in_title => {
                        if let Some(author) = clean(person.join(" ")) {
                            fields.authors.push(author);
                            fields.author_sorts.push(person_sort_name(&parts));
                        }
                        person.clear();
                        parts = Default::default();
                    }
                    ("translator", _) if in_title => {
                        if let Some(name) = clean(person.join(" ")) {
                            fields.contributors.push((name, "trl".into()));
                        }
                        person.clear();
                        parts = Default::default();
                    }
                    ("author" | "translator", _) => {
                        person.clear();
                        parts = Default::default();
                    }
                    ("genre", _) if in_title => fields.subjects.extend(value),
                    ("keywords", _) if in_title => fields
                        .subjects
                        .extend(text.split([',', ';']).filter_map(clean)),
                    ("p", _) if path.within(Section::Annotation) && in_title => {
                        annotation.extend(value)
                    }
                    ("lang", _) if in_title => fields.language = fields.language.take().or(value),
                    ("date", _) if in_title => written_year = written_year.take().or(value),
                    ("publisher", _) if in_publish => {
                        fields.publisher = fields.publisher.take().or(value)
                    }
                    ("year", _) if in_publish => {
                        fields.published =
                            fields.published.take().or_else(|| published_date(&text));
                    }
                    ("isbn", _) if in_publish => fields.add_identifier("isbn", &text),
                    ("id", _) if path.within(Section::DocumentInfo) => {
                        fields.add_identifier("fb2", &text)
                    }
                    _ => {}
                }
                text.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    if !annotation.is_empty() {
        fields.description = Some(annotation.join("\n\n"));
    }
    // Without a publication year, the title info's date is the best year there is.
    if fields.published.is_none() {
        fields.published = written_year.and_then(|date| published_date(&date));
    }
    fields
}

/// The sections of `<description>` whose fields depend on where they sit.
#[derive(Clone, Copy)]
enum Section {
    Description,
    TitleInfo,
    PublishInfo,
    DocumentInfo,
    Annotation,
}

impl Section {
    const ALL: [Section; 5] = [
        Section::Description,
        Section::TitleInfo,
        Section::PublishInfo,
        Section::DocumentInfo,
        Section::Annotation,
    ];

    fn of(name: &str) -> Option<Self> {
        match name {
            "description" => Some(Section::Description),
            "title-info" => Some(Section::TitleInfo),
            "publish-info" => Some(Section::PublishInfo),
            "document-info" => Some(Section::DocumentInfo),
            "annotation" => Some(Section::Annotation),
            _ => None,
        }
    }
}

/// The open elements, and how many of them are each section. Asking whether
/// an element sits inside a section is a count, not a walk up the path: a
/// document nested a hundred thousand deep would otherwise make every
/// closing tag walk the whole path again.
#[derive(Default)]
struct ElementPath {
    names: Vec<String>,
    open: [usize; Section::ALL.len()],
    /// How many of the open elements have each name.
    counts: HashMap<String, usize>,
}

impl ElementPath {
    fn push(&mut self, name: String) {
        if let Some(section) = Section::of(&name) {
            self.open[section as usize] += 1;
        }
        *self.counts.entry(name.clone()).or_default() += 1;
        self.names.push(name);
    }

    /// End the innermost element of this name, and with it those still open inside; false when there is none.
    fn close(&mut self, name: &str) -> bool {
        if self.counts.get(name).copied().unwrap_or(0) == 0 {
            return false;
        }
        while self.pop().is_some_and(|ended| ended != name) {}
        true
    }

    fn pop(&mut self) -> Option<String> {
        let name = self.names.pop()?;
        if let Some(section) = Section::of(&name) {
            self.open[section as usize] -= 1;
        }
        if let Some(count) = self.counts.get_mut(&name) {
            *count -= 1;
        }
        Some(name)
    }

    fn last(&self) -> Option<&String> {
        self.names.last()
    }

    fn within(&self, section: Section) -> bool {
        self.open[section as usize] > 0
    }
}

fn attribute(element: &BytesStart<'_>, reader: &Reader<&[u8]>, wanted: &[u8]) -> Option<String> {
    element
        .attributes()
        .with_checks(false)
        .filter_map(Result::ok)
        .find(|attribute| attribute.key.local_name().as_ref() == wanted)
        .and_then(|attribute| attribute_value(&attribute, reader).ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    const JPEG: [u8; 6] = [0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02];

    fn document(cover: bool) -> String {
        let coverpage = if cover {
            r##"<coverpage><image xmlns:l="http://www.w3.org/1999/xlink" l:href="#cover.jpg"/></coverpage>"##
        } else {
            ""
        };
        let binary = if cover {
            format!(
                r#"<binary id="cover.jpg" content-type="image/jpeg">{}</binary>"#,
                STANDARD.encode(JPEG)
            )
        } else {
            String::new()
        };
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<FictionBook><description><title-info><author><first-name>Иван</first-name><last-name>Тургенев</last-name></author><book-title>Отцы &amp; дети</book-title>{coverpage}</title-info></description><body><section><p>text</p></section></body>{binary}</FictionBook>"#
        )
    }

    #[test]
    fn reads_title_author_and_the_referenced_cover_binary() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2");
        File::create(&path)
            .unwrap()
            .write_all(document(true).as_bytes())
            .unwrap();

        let metadata = extract_fb2_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Отцы & дети"));
        assert_eq!(metadata.author.as_deref(), Some("Иван Тургенев"));
        assert_eq!(metadata.cover.unwrap().mime, "image/jpeg");
    }

    #[test]
    fn a_book_without_a_coverpage_still_yields_title_and_author() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2");
        File::create(&path)
            .unwrap()
            .write_all(document(false).as_bytes())
            .unwrap();

        let metadata = extract_fb2_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Отцы & дети"));
        assert_eq!(metadata.cover, None);
    }

    #[test]
    fn a_book_without_a_coverpage_falls_back_to_its_first_sizeable_image() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2");
        let mut picture = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(200, 260, image::Rgb([5, 5, 5]))
            .write_to(&mut picture, image::ImageFormat::Png)
            .unwrap();
        let picture = picture.into_inner();
        let mut ornament = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(16, 16, image::Rgb([5, 5, 5]))
            .write_to(&mut ornament, image::ImageFormat::Png)
            .unwrap();
        let xml = format!(
            r#"<FictionBook><description><title-info><book-title>T</book-title></title-info></description><body/><binary id="o.png" content-type="image/png">{}</binary><binary id="p.png" content-type="image/png">{}</binary></FictionBook>"#,
            STANDARD.encode(ornament.into_inner()),
            STANDARD.encode(&picture)
        );
        File::create(&path)
            .unwrap()
            .write_all(xml.as_bytes())
            .unwrap();

        let metadata = extract_fb2_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("T"));
        assert_eq!(metadata.cover.unwrap().bytes, picture);
    }

    /// The mistakes of the engine's messy FictionBooks (`messy-fictionbook.ts`) hide neither the title nor the cover.
    #[test]
    fn mistakes_hide_neither_title_nor_cover() {
        let sound = document(true);
        let utf16 = |text: &str| {
            [0xfeff]
                .into_iter()
                .chain(text.encode_utf16())
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<u8>>()
        };
        let cases: [(&str, Vec<u8>); 7] = [
            ("sound", sound.clone().into_bytes()),
            ("late declaration", format!("\n\n {sound}").into_bytes()),
            ("bare ampersand", sound.replace("&amp;", "&").into_bytes()),
            (
                "control character",
                sound.replace("Отцы", "От\u{1}цы").into_bytes(),
            ),
            ("UTF-16", utf16(&sound.replace("utf-8", "utf-16"))),
            (
                "a declaration that was true once",
                sound.replace("utf-8", "windows-1251").into_bytes(),
            ),
            (
                "crossed and unmatched ends",
                sound
                    .replace("<title-info>", "<title-info><b><i></b></i></p>")
                    .into_bytes(),
            ),
        ];
        let dir = tempdir().unwrap();
        for (name, bytes) in cases {
            let path = dir.path().join("book.fb2");
            std::fs::write(&path, bytes).unwrap();
            let metadata = extract_fb2_metadata_from_path(&path).unwrap();
            assert_eq!(metadata.title.as_deref(), Some("Отцы & дети"), "{name}");
            assert_eq!(metadata.author.as_deref(), Some("Иван Тургенев"), "{name}");
            assert_eq!(metadata.fields.authors, ["Иван Тургенев"], "{name}");
            assert!(metadata.cover.is_some(), "{name}");
        }
    }

    #[test]
    fn a_book_cut_short_keeps_what_was_said_before_the_cut() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2");
        let sound = document(true);
        std::fs::write(&path, &sound[..sound.find("</section>").unwrap()]).unwrap();
        let metadata = extract_fb2_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Отцы & дети"));
    }

    #[test]
    fn reads_the_zipped_form() {
        use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2.zip");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file(
                "book.fb2",
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(document(true).as_bytes()).unwrap();
        writer.finish().unwrap();

        let metadata = extract_fb2_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Отцы & дети"));
        assert!(metadata.cover.is_some());
    }

    /// A zipped FictionBook whose entry declares a few bytes and inflates
    /// past the metadata limit is refused at the limit, not read whole.
    #[test]
    fn a_zipped_document_that_inflates_past_its_declared_size_is_refused() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("book.fb2.zip");
        let padding = " ".repeat(MAX_XML_BYTES as usize);
        let xml = document(true).replacen("<description>", &format!("{padding}<description>"), 1);
        crate::fuzz_regressions::lying_zip(&path, &[("book.fb2", xml.as_bytes())], 64);
        let error = extract_fb2_metadata_from_path(&path).unwrap_err();
        assert!(error.contains("size limit"), "{error}");
    }

    /// Found by fuzzing: every closing tag walked the whole path of open
    /// elements, so a document nested a hundred thousand deep (a megabyte
    /// of `<p>`) took minutes to read.
    #[test]
    fn a_deeply_nested_document_is_read_in_linear_time() {
        let depth = 200_000;
        let xml = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><FictionBook><description><title-info><book-title>Deep</book-title>{}{}<genre>sf</genre></title-info></description></FictionBook>"#,
            "<p>".repeat(depth),
            "</p>".repeat(depth)
        );
        let metadata = crate::fuzz_regressions::finishes_within(
            crate::fuzz_regressions::REPLAY_LIMIT,
            move || parse_fb2(&xml),
        );
        assert_eq!(metadata.title.as_deref(), Some("Deep"));
        assert_eq!(metadata.fields.subjects, ["sf"]);
    }

    #[test]
    fn description_fields_cover_title_and_publish_info() {
        let xml = r#"<FictionBook><description><title-info>
            <genre>sf_space</genre><author><first-name>Isaac</first-name><last-name>Asimov</last-name></author>
            <book-title>Foundation</book-title>
            <annotation><p>The fall of an empire.</p><p>And after.</p></annotation>
            <keywords>empire, psychohistory</keywords><date>1951</date><lang>en</lang>
            <translator><first-name>Ann</first-name><last-name>Lee</last-name></translator>
            <sequence name="Foundation" number="1"/>
          </title-info>
          <document-info><id>abc-1</id></document-info>
          <publish-info><publisher>Gnome</publisher><year>1951</year><isbn>0-553-29335-4</isbn></publish-info>
        </description><body/></FictionBook>"#;
        let fields = description_fields(xml);
        assert_eq!(fields.authors, vec!["Isaac Asimov"]);
        assert_eq!(fields.author_sort().as_deref(), Some("Asimov, Isaac"));
        assert_eq!(fields.contributors, vec![("Ann Lee".into(), "trl".into())]);
        assert_eq!(fields.subjects, vec!["sf_space", "empire", "psychohistory"]);
        assert_eq!(
            fields.description.as_deref(),
            Some("The fall of an empire.\n\nAnd after.")
        );
        assert_eq!(fields.language.as_deref(), Some("en"));
        assert_eq!(fields.series.as_deref(), Some("Foundation"));
        assert_eq!(fields.series_index, Some(1.0));
        assert_eq!(fields.publisher.as_deref(), Some("Gnome"));
        assert_eq!(fields.published.as_deref(), Some("1951"));
        assert_eq!(
            fields.identifiers,
            vec![
                ("fb2".into(), "abc-1".into()),
                ("isbn".into(), "0553293354".into())
            ]
        );
    }

    #[test]
    fn fb2_sort_names_put_the_last_name_first_and_need_one_for_every_author() {
        let title_info = |authors: &str| {
            format!("<FictionBook><description><title-info>{authors}<book-title>T</book-title></title-info></description><body/></FictionBook>")
        };
        let fields = description_fields(&title_info(
            "<author><first-name>Arkady</first-name><middle-name>N.</middle-name><last-name>Strugatsky</last-name></author>\
             <author><last-name>Strugatsky</last-name><first-name>Boris</first-name></author>\
             <author><last-name>Homer</last-name></author>",
        ));
        assert_eq!(
            fields.author_sort().as_deref(),
            Some("Strugatsky, Arkady N. & Strugatsky, Boris & Homer")
        );
        // A nickname is shown instead of the name, so it has no sort name.
        let fields = description_fields(&title_info(
            "<author><last-name>Herbert</last-name><first-name>Frank</first-name></author>\
             <author><nickname>Anon</nickname></author>",
        ));
        assert_eq!(fields.author_sort(), None);
    }
}
