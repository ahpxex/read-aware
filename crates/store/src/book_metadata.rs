use std::{collections::HashMap, path::Path};

use crate::{
    lenient_xml::{attribute_value, lenient_reader, reference_text},
    metadata::{clean, plain_text, published_date, BookMetadata, CoverImage, DescriptiveFields},
    package::Package,
};
use percent_encoding::percent_decode_str;
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};

const MAX_XML_BYTES: u64 = 2 * 1024 * 1024;
const MAX_COVER_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug)]
struct ManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

fn attribute(
    element: &BytesStart<'_>,
    reader: &Reader<&[u8]>,
    wanted: &[u8],
) -> Result<Option<String>, String> {
    for attribute in element.attributes().with_checks(false) {
        let attribute = attribute.map_err(|error| error.to_string())?;
        if attribute.key.local_name().as_ref() == wanted {
            return attribute_value(&attribute, reader).map(Some);
        }
    }
    Ok(None)
}

/// The text of a part the EPUB cannot do without.
/// The package document and its path: the one the container names, or else the
/// first there is, as the engine finds it (`#loadPackage` in `epub.ts`).
fn package_document(archive: &mut Package) -> Result<(String, String), String> {
    let container = archive
        .read_text("META-INF/container.xml", MAX_XML_BYTES)
        .unwrap_or_else(|error| {
            log::warn!("The container of an EPUB could not be read: {error}");
            None
        });
    let mut paths = container.map_or_else(Vec::new, |container| named_packages(&container));
    paths.extend(
        archive
            .names()
            .iter()
            .filter(|name| name.to_ascii_lowercase().ends_with(".opf"))
            .cloned(),
    );
    for path in paths {
        if let Some(package) = archive.read_text(&path, MAX_XML_BYTES)? {
            return Ok((path, package));
        }
    }
    Err("EPUB has no package document".into())
}

/// The packages a container names, those it calls packages first.
fn named_packages(container: &str) -> Vec<String> {
    let mut reader = lenient_reader(container);
    let (mut typed, mut others) = (Vec::new(), Vec::new());
    loop {
        match reader.read_event() {
            Ok(Event::Start(element) | Event::Empty(element))
                if element.local_name().as_ref() == b"rootfile" =>
            {
                if let Ok(Some(path)) = attribute(&element, &reader, b"full-path") {
                    match attribute(&element, &reader, b"media-type") {
                        Ok(Some(kind)) if kind == "application/oebps-package+xml" => {
                            typed.push(path);
                        }
                        _ => others.push(path),
                    }
                }
            }
            // What comes before a mistake counts.
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
    typed.append(&mut others);
    typed
}

/// Where the package says the cover is: an image item, or a page (EPUB 2
/// `<guide><reference type="cover">`, or a `cover.xhtml` the metadata points
/// at) whose first image is the cover — the same fallback ladder Calibre and
/// the reading engine walk, so the shelf and the reader agree.
#[derive(Debug, PartialEq)]
enum CoverRef {
    Image { href: String, media_type: String },
    Page { href: String },
}

/// Title, author, the declared cover (if any), and the manifest + spine so a
/// coverless book can fall back to its first in-book image.
struct PackageMetadata {
    title: Option<String>,
    author: Option<String>,
    cover: Option<CoverRef>,
    items: Vec<ManifestItem>,
    spine: Vec<String>,
}

/// How many spine documents / manifest images the fallback inspects. The
/// first image of a book sits in its opening pages; scanning further would
/// only find chapter art.
const FALLBACK_SPINE_DOCS: usize = 8;
const FALLBACK_MANIFEST_IMAGES: usize = 12;

fn parse_package(opf: &str) -> Result<PackageMetadata, String> {
    let mut reader = lenient_reader(opf);
    // Boundary spaces around entity/reference events are kept ("A &amp; B" is
    // emitted as three events). The completed field is trimmed once below.
    let mut current_text: Option<&'static str> = None;
    let mut title = String::new();
    let mut author = String::new();
    let mut cover_id = None;
    let mut guide_cover = None;
    let mut items = Vec::new();
    let mut spine = Vec::new();

    loop {
        let event = match reader.read_event() {
            Ok(event) => event,
            // What was read before the mistake is the book's all the same.
            Err(_) if !items.is_empty() || !title.is_empty() => break,
            Err(error) => return Err(error.to_string()),
        };
        match event {
            Event::Start(element) => match element.local_name().as_ref() {
                b"title" if title.is_empty() => current_text = Some("title"),
                b"creator" if author.is_empty() => current_text = Some("author"),
                b"item" => items.push(parse_manifest_item(&element, &reader)?),
                b"meta" => {
                    if attribute(&element, &reader, b"name")?.as_deref() == Some("cover") {
                        cover_id = attribute(&element, &reader, b"content")?;
                    }
                }
                b"reference" => {
                    if let Some(href) = guide_cover_reference(&element, &reader)? {
                        guide_cover.get_or_insert(href);
                    }
                }
                b"itemref" => {
                    if let Some(idref) = attribute(&element, &reader, b"idref")? {
                        spine.push(idref);
                    }
                }
                _ => {}
            },
            Event::Empty(element) => match element.local_name().as_ref() {
                b"itemref" => {
                    if let Some(idref) = attribute(&element, &reader, b"idref")? {
                        spine.push(idref);
                    }
                }
                b"item" => items.push(parse_manifest_item(&element, &reader)?),
                b"meta" => {
                    if attribute(&element, &reader, b"name")?.as_deref() == Some("cover") {
                        cover_id = attribute(&element, &reader, b"content")?;
                    }
                }
                b"reference" => {
                    if let Some(href) = guide_cover_reference(&element, &reader)? {
                        guide_cover.get_or_insert(href);
                    }
                }
                _ => {}
            },
            Event::Text(text) => {
                let value = text.decode().map_err(|error| error.to_string())?;
                match current_text {
                    Some("title") => title.push_str(&value),
                    Some("author") => author.push_str(&value),
                    _ => {}
                }
            }
            Event::CData(text) => {
                let value = text.decode().map_err(|error| error.to_string())?;
                match current_text {
                    Some("title") => title.push_str(&value),
                    Some("author") => author.push_str(&value),
                    _ => {}
                }
            }
            Event::GeneralRef(reference) => {
                let value = reference_text(&reference)?;
                match current_text {
                    Some("title") => title.push_str(&value),
                    Some("author") => author.push_str(&value),
                    _ => {}
                }
            }
            Event::End(element)
                if matches!(element.local_name().as_ref(), b"title" | b"creator") =>
            {
                current_text = None;
            }
            Event::Eof => break,
            _ => {}
        }
    }

    let is_image = |item: &&ManifestItem| item.media_type.starts_with("image/");
    let is_page = |item: &&ManifestItem| {
        item.media_type == "application/xhtml+xml" || item.media_type == "text/html"
    };
    let names_cover = |item: &&ManifestItem| {
        item.id.to_ascii_lowercase().contains("cover")
            || item.href.to_ascii_lowercase().contains("cover")
    };
    // `<meta name="cover">` should carry an item id; plenty of files put the
    // image's href there instead, so both readings are tried.
    let meta_item = cover_id.as_deref().and_then(|id| {
        items
            .iter()
            .find(|item| item.id == id)
            .or_else(|| items.iter().find(|item| item.href == id))
    });

    let cover_image = items
        .iter()
        .find(|item| {
            item.properties
                .split_whitespace()
                .any(|value| value == "cover-image")
        })
        .or_else(|| meta_item.filter(is_image))
        .or_else(|| {
            items
                .iter()
                .find(|item| is_image(item) && names_cover(item))
        });

    let cover = match cover_image {
        Some(item) => Some(CoverRef::Image {
            href: item.href.clone(),
            media_type: item.media_type.clone(),
        }),
        None => meta_item
            .filter(is_page)
            .map(|item| item.href.clone())
            .or(guide_cover)
            .or_else(|| {
                items
                    .iter()
                    .find(|item| is_page(item) && names_cover(item))
                    .map(|item| item.href.clone())
            })
            .map(|href| CoverRef::Page { href }),
    };

    let title = (!title.trim().is_empty()).then(|| title.trim().to_owned());
    let author = (!author.trim().is_empty()).then(|| author.trim().to_owned());
    Ok(PackageMetadata {
        title,
        author,
        cover,
        items,
        spine,
    })
}

/// `<guide><reference type="cover" href="…"/>` — EPUB 2's way of naming the
/// cover page. `type` may carry several words ("cover title-page").
fn guide_cover_reference(
    element: &BytesStart<'_>,
    reader: &Reader<&[u8]>,
) -> Result<Option<String>, String> {
    let kind = attribute(element, reader, b"type")?.unwrap_or_default();
    if !kind
        .split_whitespace()
        .any(|word| word.eq_ignore_ascii_case("cover"))
    {
        return Ok(None);
    }
    Ok(attribute(element, reader, b"href")?.filter(|href| !href.is_empty()))
}

/// The first image a cover page shows: `<img src>` or SVG `<image href>`
/// (xlink or plain). Returns the href as written, relative to the page.
fn first_image_in_page(page: &str) -> Option<String> {
    let mut reader = lenient_reader(page);
    loop {
        let event = match reader.read_event() {
            Ok(event) => event,
            // Cover pages are frequently not well-formed XML; whatever was
            // parsed before the error is all there is.
            Err(_) => return None,
        };
        match event {
            Event::Start(element) | Event::Empty(element) => {
                let name = element.local_name();
                let wanted: &[&[u8]] = match name.as_ref() {
                    b"img" => &[b"src"],
                    b"image" => &[b"href"],
                    _ => continue,
                };
                for attribute_name in wanted {
                    if let Ok(Some(value)) = attribute(&element, &reader, attribute_name) {
                        if !value.is_empty() {
                            return Some(value);
                        }
                    }
                }
            }
            Event::Eof => return None,
            _ => {}
        }
    }
}

fn parse_manifest_item(
    element: &BytesStart<'_>,
    reader: &Reader<&[u8]>,
) -> Result<ManifestItem, String> {
    Ok(ManifestItem {
        id: attribute(element, reader, b"id")?.unwrap_or_default(),
        href: attribute(element, reader, b"href")?.unwrap_or_default(),
        media_type: attribute(element, reader, b"media-type")?
            .unwrap_or_else(|| "application/octet-stream".into()),
        properties: attribute(element, reader, b"properties")?.unwrap_or_default(),
    })
}

fn resolve_archive_path(package_path: &str, href: &str) -> Result<String, String> {
    let decoded = percent_decode_str(href.split(['?', '#']).next().unwrap_or(href))
        .decode_utf8_lossy()
        .replace('\\', "/");
    if decoded.starts_with('/') {
        return Err("Absolute EPUB manifest paths are not supported".into());
    }

    let mut segments: Vec<&str> = package_path
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect();
    segments.pop();
    for segment in decoded.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if segments.pop().is_none() {
                    return Err("EPUB manifest path escapes the archive root".into());
                }
            }
            value => segments.push(value),
        }
    }
    Ok(segments.join("/"))
}

/// A book that declares no cover shows its first image instead: the first
/// image any of the opening spine documents displays, else the first image
/// the manifest lists. Only images large enough to be artwork qualify
/// (`covers::plausible_cover`), so a spacer or an ornament never wins.
fn first_image_fallback(
    archive: &mut Package,
    package_path: &str,
    items: &[ManifestItem],
    spine: &[String],
) -> Option<CoverImage> {
    let mut seen = std::collections::HashSet::new();
    let mut try_path = |archive: &mut Package, path: String| -> Option<CoverImage> {
        if !seen.insert(path.clone()) {
            return None;
        }
        let bytes = archive.read(&path, MAX_COVER_BYTES).ok()??;
        crate::covers::plausible_cover(&bytes).then(|| {
            let mime = crate::metadata::image_mime(&bytes)
                .unwrap_or("image/jpeg")
                .to_owned();
            CoverImage { bytes, mime }
        })
    };

    let pages = spine
        .iter()
        .filter_map(|idref| items.iter().find(|item| &item.id == idref))
        .filter(|item| item.media_type == "application/xhtml+xml" || item.media_type == "text/html")
        .take(FALLBACK_SPINE_DOCS);
    for page in pages {
        let Ok(page_path) = resolve_archive_path(package_path, &page.href) else {
            continue;
        };
        let Ok(Some(page)) = archive.read_text(&page_path, MAX_XML_BYTES) else {
            continue;
        };
        let Some(image_href) = first_image_in_page(&page) else {
            continue;
        };
        let Ok(image_path) = resolve_archive_path(&page_path, &image_href) else {
            continue;
        };
        if let Some(cover) = try_path(archive, image_path) {
            return Some(cover);
        }
    }

    items
        .iter()
        .filter(|item| item.media_type.starts_with("image/"))
        .take(FALLBACK_MANIFEST_IMAGES)
        .find_map(|item| {
            let path = resolve_archive_path(package_path, &item.href).ok()?;
            try_path(archive, path)
        })
}

pub fn extract_epub_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let mut archive = Package::open(path)?;
    let (package_path, package) = package_document(&mut archive)?;
    let PackageMetadata {
        title,
        author,
        cover,
        items,
        spine,
    } = parse_package(&package)?;
    // A dangling reference is a broken file, not a broken import: the book
    // keeps its title and simply has no cover we can find there.
    let cover_entry: Option<(String, Option<String>)> = cover.and_then(|cover| match cover {
        CoverRef::Image { href, media_type } => {
            let path = resolve_archive_path(&package_path, &href).ok()?;
            Some((path, Some(media_type)))
        }
        CoverRef::Page { href } => {
            let page_path = resolve_archive_path(&package_path, &href).ok()?;
            let image_href =
                first_image_in_page(&archive.read_text(&page_path, MAX_XML_BYTES).ok()??)?;
            Some((resolve_archive_path(&page_path, &image_href).ok()?, None))
        }
    });
    let cover = cover_entry.and_then(|(cover_path, declared_type)| {
        let bytes = archive.read(&cover_path, MAX_COVER_BYTES).ok()??;
        // The manifest's media-type is the EPUB's own claim; the sniffed MIME
        // wins when the bytes say otherwise, and unrecognized bytes keep the
        // declared type (an SVG cover, say): the normalizer downstream decides
        // what it can do with them.
        crate::metadata::image_mime(&bytes)
            .map(str::to_owned)
            .or(declared_type)
            .map(|mime| CoverImage { bytes, mime })
    });
    let cover = cover.or_else(|| first_image_fallback(&mut archive, &package_path, &items, &spine));
    Ok(BookMetadata {
        title,
        author,
        cover,
        fields: package_fields(&package),
    })
}

/// One `<metadata>` child of the package document.
#[derive(Debug, Default)]
struct OpfEntry {
    name: String,
    /// Attributes by local name (`opf:role` → `role`).
    attributes: Vec<(String, String)>,
    text: String,
}

impl OpfEntry {
    fn attribute(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

/// The descriptive fields of an OPF package: Dublin Core, EPUB 2 attributes
/// (`opf:role`, `opf:scheme`, `opf:event`), EPUB 3 refinements (`role`,
/// `title-type`, `belongs-to-collection` with `group-position`) and calibre's
/// series metadata. A malformed package yields what was read before the error.
fn package_fields(opf: &str) -> DescriptiveFields {
    let entries = metadata_entries(opf);
    // The first refinement of each element and property, indexed once: a
    // package is untrusted, and looking each one up among all its entries
    // made one with tens of thousands of creators take minutes.
    let mut refined: HashMap<(&str, &str), &OpfEntry> = HashMap::new();
    for entry in entries.iter().filter(|entry| entry.name == "meta") {
        if let (Some(target), Some(property)) =
            (entry.attribute("refines"), entry.attribute("property"))
        {
            refined.entry((target, property)).or_insert(entry);
        }
    }
    let refinements = |id: Option<&str>, property: &str| -> Option<String> {
        refined
            .get(&(format!("#{}", id?).as_str(), property))
            .and_then(|entry| clean(&entry.text))
    };
    let mut fields = DescriptiveFields::default();
    for entry in &entries {
        let id = entry.attribute("id");
        match entry.name.as_str() {
            "title" => {
                let kind = refinements(id, "title-type")
                    .or_else(|| entry.attribute("type").map(str::to_owned));
                if kind.as_deref() == Some("subtitle") && fields.subtitle.is_none() {
                    fields.subtitle = clean(&entry.text);
                }
            }
            "creator" | "contributor" => {
                let Some(name) = clean(&entry.text) else {
                    continue;
                };
                let role = refinements(id, "role")
                    .or_else(|| entry.attribute("role").map(str::to_owned))
                    .unwrap_or_else(|| {
                        if entry.name == "creator" {
                            "aut".into()
                        } else {
                            String::new()
                        }
                    });
                if role == "aut" {
                    fields.authors.push(name);
                    fields.author_sorts.push(
                        refinements(id, "file-as")
                            .or_else(|| entry.attribute("file-as").and_then(clean)),
                    );
                } else if !role.is_empty() && role != "bkp" {
                    // `bkp` is the book producer: the software that built the file.
                    fields.contributors.push((name, role));
                }
            }
            "publisher" if fields.publisher.is_none() => fields.publisher = clean(&entry.text),
            "language" if fields.language.is_none() => fields.language = clean(&entry.text),
            "description" if fields.description.is_none() => {
                fields.description = plain_text(&entry.text)
            }
            "subject" => fields.subjects.extend(clean(&entry.text)),
            "date" => {
                let event = entry.attribute("event");
                if fields.published.is_none() || event == Some("publication") {
                    if let Some(date) = published_date(&entry.text) {
                        if event.is_none_or(|event| event == "publication") {
                            fields.published = Some(date);
                        }
                    }
                }
            }
            "identifier" => {
                let scheme = entry
                    .attribute("scheme")
                    .map(str::to_owned)
                    .or_else(|| refinements(id, "identifier-type"))
                    .unwrap_or_default();
                fields.add_identifier(&scheme, &entry.text);
            }
            "meta" => match (entry.attribute("name"), entry.attribute("property")) {
                (Some("calibre:series"), _) if fields.series.is_none() => {
                    fields.series = entry.attribute("content").and_then(clean);
                }
                (Some("calibre:series_index"), _) if fields.series_index.is_none() => {
                    fields.series_index = entry
                        .attribute("content")
                        .and_then(|value| value.trim().parse().ok());
                }
                (_, Some("belongs-to-collection")) if fields.series.is_none() => {
                    let kind = refinements(id, "collection-type");
                    if kind.as_deref().is_none_or(|kind| kind == "series") {
                        fields.series = clean(&entry.text);
                        fields.series_index =
                            refinements(id, "group-position").and_then(|value| value.parse().ok());
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    fields
}

fn metadata_entries(opf: &str) -> Vec<OpfEntry> {
    let mut reader = lenient_reader(opf);
    let mut entries = Vec::new();
    let mut in_metadata = false;
    let mut current: Option<OpfEntry> = None;
    let open = |element: &BytesStart<'_>, reader: &Reader<&[u8]>| OpfEntry {
        name: String::from_utf8_lossy(element.local_name().as_ref()).into_owned(),
        attributes: element
            .attributes()
            .with_checks(false)
            .flatten()
            .filter_map(|attribute| {
                Some((
                    String::from_utf8_lossy(attribute.key.local_name().as_ref()).into_owned(),
                    attribute_value(&attribute, reader).ok()?,
                ))
            })
            .collect(),
        text: String::new(),
    };
    loop {
        match reader.read_event() {
            Ok(Event::Start(element)) if element.local_name().as_ref() == b"metadata" => {
                in_metadata = true
            }
            Ok(Event::End(element)) if element.local_name().as_ref() == b"metadata" => break,
            Ok(Event::Start(element)) if in_metadata && current.is_none() => {
                current = Some(open(&element, &reader));
            }
            Ok(Event::Empty(element)) if in_metadata && current.is_none() => {
                entries.push(open(&element, &reader))
            }
            Ok(Event::Text(text)) => {
                if let (Some(entry), Ok(value)) = (current.as_mut(), text.decode()) {
                    entry.text.push_str(&value);
                }
            }
            Ok(Event::CData(text)) => {
                if let (Some(entry), Ok(value)) = (current.as_mut(), text.decode()) {
                    entry.text.push_str(&value);
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if let (Some(entry), Ok(value)) = (current.as_mut(), reference_text(&reference)) {
                    entry.text.push_str(&value);
                }
            }
            Ok(Event::End(element)) => {
                if let Some(entry) =
                    current.take_if(|entry| entry.name.as_bytes() == element.local_name().as_ref())
                {
                    entries.push(entry);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    entries
}

#[cfg(test)]
mod fields_tests {
    use super::*;

    #[test]
    fn epub_two_and_three_package_fields() {
        let opf = r##"<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <metadata>
            <dc:title>Dune</dc:title>
            <dc:title id="t2">Book One</dc:title>
            <meta refines="#t2" property="title-type">subtitle</meta>
            <dc:creator opf:role="aut" opf:file-as="Herbert, Frank">Frank Herbert</dc:creator>
            <dc:creator id="c2">Ann Translator</dc:creator>
            <meta refines="#c2" property="role" scheme="marc:relators">trl</meta>
            <dc:contributor opf:role="edt">Ed Itor</dc:contributor>
            <dc:contributor opf:role="bkp">calibre (4.23.0) [https://calibre-ebook.com]</dc:contributor>
            <dc:publisher>Chilton &amp; Co</dc:publisher>
            <dc:date opf:event="modification">2020-01-01</dc:date>
            <dc:date opf:event="publication">1965-08-01</dc:date>
            <dc:language>en</dc:language>
            <dc:description>&lt;p&gt;Desert &lt;b&gt;planet&lt;/b&gt;.&lt;/p&gt;</dc:description>
            <dc:subject>Science fiction</dc:subject>
            <dc:subject>Ecology</dc:subject>
            <dc:identifier opf:scheme="ISBN">978-0-441-17271-9</dc:identifier>
            <dc:identifier>urn:uuid:1234</dc:identifier>
            <dc:identifier opf:scheme="MOBI-ASIN">B000FC1PJI</dc:identifier>
            <meta property="belongs-to-collection" id="s">Dune Chronicles</meta>
            <meta refines="#s" property="collection-type">series</meta>
            <meta refines="#s" property="group-position">1</meta>
            <meta name="calibre:series" content="Ignored"/>
          </metadata>
          <manifest/>
        </package>"##;
        let fields = package_fields(opf);
        assert_eq!(fields.subtitle.as_deref(), Some("Book One"));
        assert_eq!(fields.authors, vec!["Frank Herbert"]);
        assert_eq!(
            fields.contributors,
            vec![
                ("Ann Translator".into(), "trl".into()),
                ("Ed Itor".into(), "edt".into())
            ]
        );
        assert_eq!(fields.publisher.as_deref(), Some("Chilton & Co"));
        assert_eq!(fields.published.as_deref(), Some("1965-08-01"));
        assert_eq!(fields.description.as_deref(), Some("Desert planet."));
        assert_eq!(fields.subjects, vec!["Science fiction", "Ecology"]);
        assert_eq!(
            fields.identifiers,
            vec![
                ("isbn".into(), "9780441172719".into()),
                ("uuid".into(), "1234".into()),
                ("asin".into(), "B000FC1PJI".into())
            ]
        );
        assert_eq!(fields.series.as_deref(), Some("Dune Chronicles"));
        assert_eq!(fields.series_index, Some(1.0));
        assert_eq!(fields.author_sort().as_deref(), Some("Herbert, Frank"));
    }

    #[test]
    fn author_sort_names_come_from_file_as_when_every_author_has_one() {
        let both = r##"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:creator id="a1">Frank Herbert</dc:creator>
            <meta refines="#a1" property="file-as">Herbert, Frank</meta>
            <dc:creator opf:file-as="Anderson, Kevin J.">Kevin J. Anderson</dc:creator>
            <dc:creator opf:file-as="Herbert, Frank">frank herbert</dc:creator>
            <dc:creator id="t" opf:file-as="Lee, Ann">Ann Lee</dc:creator>
            <meta refines="#t" property="role" scheme="marc:relators">trl</meta>
        </metadata></package>"##;
        let fields = package_fields(both);
        // A repeated author counts once; a translator's file-as is not an author's.
        assert_eq!(
            fields.author_sort().as_deref(),
            Some("Herbert, Frank & Anderson, Kevin J.")
        );
        assert_eq!(
            fields.to_fields().get("authorSort"),
            Some(&serde_json::json!("Herbert, Frank & Anderson, Kevin J."))
        );

        let partial = r#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:creator opf:file-as="Herbert, Frank">Frank Herbert</dc:creator>
            <dc:creator>Brian Herbert</dc:creator>
        </metadata></package>"#;
        let fields = package_fields(partial);
        assert_eq!(fields.author_sort(), None);
        assert!(!fields.to_fields().contains_key("authorSort"));

        // calibre's form: the list's sort name on every author.
        let calibre = r#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:creator opf:file-as="SoBooKs.cc &amp; 李光耀" opf:role="aut">SoBooKs.cc</dc:creator>
            <dc:creator opf:file-as="SoBooKs.cc &amp; 李光耀" opf:role="aut">李光耀</dc:creator>
        </metadata></package>"#;
        assert_eq!(
            package_fields(calibre).author_sort().as_deref(),
            Some("SoBooKs.cc & 李光耀")
        );
    }

    #[test]
    fn calibre_series_in_an_epub_two_package() {
        let opf = r#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <meta name="calibre:series" content="Foundation"/><meta name="calibre:series_index" content="2.5"/>
        </metadata></package>"#;
        let fields = package_fields(opf);
        assert_eq!(fields.series.as_deref(), Some("Foundation"));
        assert_eq!(fields.series_index, Some(2.5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs::File, io::Write};
    use tempfile::tempdir;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    #[test]
    fn extracts_epub_two_metadata_and_cover_without_reading_book_content() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("sample.epub");
        let file = File::create(&path).unwrap();
        let mut writer = ZipWriter::new(file);
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.start_file("mimetype", stored).unwrap();
        writer.write_all(b"application/epub+zip").unwrap();
        writer
            .start_file("META-INF/container.xml", deflated)
            .unwrap();
        writer.write_all(br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("OPS/package.opf", deflated).unwrap();
        writer.write_all(br#"<package><metadata><dc:title xmlns:dc="dc">A &amp; B</dc:title><dc:creator xmlns:dc="dc">Reader</dc:creator><meta name="cover" content="front"/></metadata><manifest><item id="front" href="images/front.jpg" media-type="image/jpeg"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest></package>"#).unwrap();
        writer.start_file("OPS/images/front.jpg", deflated).unwrap();
        writer.write_all(b"cover bytes").unwrap();
        writer.start_file("OPS/chapter.xhtml", deflated).unwrap();
        writer.write_all(&vec![b'x'; 1024 * 1024]).unwrap();
        writer.finish().unwrap();

        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("A & B"));
        assert_eq!(metadata.author.as_deref(), Some("Reader"));
        let cover = metadata.cover.expect("cover");
        assert_eq!(cover.bytes, b"cover bytes");
        assert_eq!(cover.mime, "image/jpeg");
    }

    fn epub_with_package(dir: &Path, package: &str) -> std::path::PathBuf {
        let path = dir.join("many.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer
            .start_file("META-INF/container.xml", deflated)
            .unwrap();
        writer
            .write_all(br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#)
            .unwrap();
        writer.start_file("content.opf", deflated).unwrap();
        writer.write_all(package.as_bytes()).unwrap();
        writer.finish().unwrap();
        path
    }

    /// The mistakes of `PACKAGE_FAULTS` in the web app's messy books, which
    /// the reading engine reads past as well.
    #[test]
    fn a_package_is_found_without_a_container_that_names_it() {
        let package = r#"<package><metadata><dc:title>Found</dc:title></metadata></package>"#;
        for container in [
            None,
            Some("not XML at all"),
            Some(
                r#"<container><rootfile full-path="gone.opf" media-type="application/oebps-package+xml"/></container>"#,
            ),
            Some(
                r#"<container><rootfile full-path="other.xml"/><rootfile full-path="OPS/book.OPF" media-type="application/oebps-package+xml"/></container>"#,
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.epub");
            let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            for (name, text) in [
                ("META-INF/container.xml", container),
                ("other.xml", Some("<other/>")),
                ("OPS/book.OPF", Some(package)),
            ] {
                if let Some(text) = text {
                    writer.start_file(name, options).unwrap();
                    writer.write_all(text.as_bytes()).unwrap();
                }
            }
            writer.finish().unwrap();
            let metadata = extract_epub_metadata_from_path(&path).unwrap();
            assert_eq!(metadata.title.as_deref(), Some("Found"), "{container:?}");
        }
    }

    #[test]
    fn a_package_that_is_not_strict_xml_still_names_its_book() {
        let dir = tempdir().unwrap();
        for (package, title) in [
            (
                r#"<package><metadata><dc:title>Fish & Sons&nbsp;&copy; &unknown;</dc:title></metadata></package>"#,
                "Fish & Sons\u{a0}© &unknown;",
            ),
            (
                "\n  <?xml version=\"1.0\"?><package><metadata><dc:title>Late</dc:title></metadata></package>",
                "Late",
            ),
            (
                r#"<package><metadata><dc:title>Crossed</dc:title></manifest></metadata></package>"#,
                "Crossed",
            ),
            (
                r#"<package><metadata><dc:title>Cut short</dc:title><meta name="x" conte"#,
                "Cut short",
            ),
        ] {
            let path = epub_with_package(dir.path(), package);
            let metadata = extract_epub_metadata_from_path(&path).unwrap();
            assert_eq!(metadata.title.as_deref(), Some(title), "{package}");
        }
    }

    #[test]
    fn a_cover_is_found_by_another_spelling_of_its_name_and_a_lost_one_keeps_the_title() {
        let dir = tempdir().unwrap();
        let book = |href: &str| {
            let path = dir.path().join("sample.epub");
            let mut writer = ZipWriter::new(File::create(&path).unwrap());
            let options = SimpleFileOptions::default();
            let package = format!(
                r#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="{href}" media-type="image/jpeg" properties="cover-image"/></manifest></package>"#
            );
            for (name, bytes) in [
                (
                    "META-INF/container.xml",
                    &br#"<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>"#[..],
                ),
                ("OPS\\package.opf", package.as_bytes()),
                ("OPS\\images\\Cover & back.JPG", b"cover bytes"),
            ] {
                writer.start_file(name, options).unwrap();
                writer.write_all(bytes).unwrap();
            }
            writer.finish().unwrap();
            extract_epub_metadata_from_path(&path).unwrap()
        };
        for href in ["images/cover%20&%20back.jpg", "images/Cover &amp; back.JPG"] {
            assert_eq!(book(href).cover.expect(href).bytes, b"cover bytes");
        }
        for href in ["images/gone.jpg", "/images/cover.jpg", "../../cover.jpg"] {
            let metadata = book(href);
            assert_eq!(metadata.title.as_deref(), Some("T"));
            assert!(metadata.cover.is_none(), "{href}");
        }
    }

    /// Each refinement was looked up among all of the package's entries, so
    /// a package of ten thousand creators beside ten thousand refinements of
    /// something else took minutes to read.
    #[test]
    fn a_package_of_many_creators_and_refinements_is_read_in_linear_time() {
        let creators: String = (0..15_000)
            .map(|index| format!(r#"<dc:creator id="c{index}">N{index}</dc:creator>"#))
            .collect();
        let refinements: String = (0..15_000)
            .map(|index| format!(r##"<meta refines="#x{index}" property="role">aut</meta>"##))
            .collect();
        let package = format!(
            r##"<package><metadata xmlns:dc="dc"><dc:title>T</dc:title>{creators}{refinements}<meta refines="#c7" property="file-as">Sort</meta></metadata></package>"##
        );
        let dir = tempdir().unwrap();
        let path = epub_with_package(dir.path(), &package);
        let metadata = crate::fuzz_regressions::finishes_within(
            crate::fuzz_regressions::REPLAY_LIMIT,
            move || extract_epub_metadata_from_path(&path).unwrap(),
        );
        assert_eq!(metadata.fields.authors.len(), 15_000);
        assert_eq!(metadata.fields.author_sorts[7].as_deref(), Some("Sort"));
        assert_eq!(metadata.fields.author_sorts[8], None);
    }

    /// A package document that declares a few bytes and inflates past the
    /// XML limit is refused at the limit: the zip crate inflates past an
    /// entry's declared size, so the cap holds on the bytes read.
    #[test]
    fn a_package_that_inflates_past_its_declared_size_is_refused() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("bomb.epub");
        let package = format!(
            "<package><metadata><dc:title xmlns:dc=\"dc\">T</dc:title></metadata>{}</package>",
            " ".repeat(3 * 1024 * 1024)
        );
        crate::fuzz_regressions::lying_zip(
            &path,
            &[
                (
                    "META-INF/container.xml",
                    br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
                ),
                ("content.opf", package.as_bytes()),
            ],
            90,
        );
        let error = extract_epub_metadata_from_path(&path).unwrap_err();
        assert!(error.contains("content.opf exceeds"), "{error}");
    }

    #[test]
    fn a_cover_page_yields_its_first_image_and_meta_content_may_be_an_href() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("sample.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("OEBPS/content.opf", options).unwrap();
        // No image is declared as the cover; the guide names the cover page.
        writer.write_all(br#"<package><metadata><dc:title xmlns:dc="dc">T</dc:title></metadata><manifest><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="i1" href="Images/9780.jpg" media-type="image/jpeg"/></manifest><guide><reference type="cover" title="Cover" href="cover.xhtml"/></guide></package>"#).unwrap();
        writer.start_file("OEBPS/cover.xhtml", options).unwrap();
        writer.write_all(br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><div><img src="Images/9780.jpg" alt="cover"/></div></body></html>"#).unwrap();
        writer.start_file("OEBPS/Images/9780.jpg", options).unwrap();
        writer
            .write_all(&[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
            .unwrap();
        writer.finish().unwrap();

        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        let cover = metadata.cover.expect("cover from the guide's cover page");
        assert_eq!(cover.mime, "image/jpeg");
        assert_eq!(cover.bytes, [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

        // `<meta name="cover" content="Images/9780.jpg">` — an href, not an id.
        let path = dir.path().join("meta-href.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("OEBPS/content.opf", options).unwrap();
        writer.write_all(br#"<package><metadata><meta name="cover" content="Images/9780.jpg"/></metadata><manifest><item id="i1" href="Images/9780.jpg" media-type="image/jpeg"/></manifest></package>"#).unwrap();
        writer.start_file("OEBPS/Images/9780.jpg", options).unwrap();
        writer.write_all(&[0xff, 0xd8, 0xff, 0xe0, 9]).unwrap();
        writer.finish().unwrap();
        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.cover.unwrap().bytes, [0xff, 0xd8, 0xff, 0xe0, 9]);
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(width, height, image::Rgb([7, 7, 7]))
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn a_coverless_book_falls_back_to_its_first_sizeable_image() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("plain.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("OEBPS/content.opf", options).unwrap();
        // Manifest order lists the big frontispiece AFTER an ornament; the
        // spine's first page shows the ornament, the second the frontispiece.
        writer.write_all(br#"<package><metadata><dc:title xmlns:dc="dc">Plain</dc:title></metadata><manifest><item id="orn" href="img/ornament.png" media-type="image/png"/><item id="front" href="img/front.png" media-type="image/png"/><item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/><item id="p2" href="p2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p1"/><itemref idref="p2"/></spine></package>"#).unwrap();
        writer.start_file("OEBPS/p1.xhtml", options).unwrap();
        writer
            .write_all(br#"<html><body><img src="img/ornament.png"/></body></html>"#)
            .unwrap();
        writer.start_file("OEBPS/p2.xhtml", options).unwrap();
        writer
            .write_all(br#"<html><body><p>Text</p><img src="img/front.png"/></body></html>"#)
            .unwrap();
        writer
            .start_file("OEBPS/img/ornament.png", options)
            .unwrap();
        writer.write_all(&png(30, 30)).unwrap();
        writer.start_file("OEBPS/img/front.png", options).unwrap();
        writer.write_all(&png(300, 450)).unwrap();
        writer.finish().unwrap();

        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        let cover = metadata.cover.expect("frontispiece as cover");
        assert_eq!(cover.mime, "image/png");
        assert_eq!(cover.bytes, png(300, 450));

        // No spine page shows an image: the first sizeable manifest image wins.
        let path = dir.path().join("manifest-only.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("content.opf", options).unwrap();
        writer.write_all(br#"<package><metadata/><manifest><item id="orn" href="ornament.png" media-type="image/png"/><item id="art" href="art.png" media-type="image/png"/><item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p1"/></spine></package>"#).unwrap();
        writer.start_file("p1.xhtml", options).unwrap();
        writer
            .write_all(br#"<html><body><p>No pictures here</p></body></html>"#)
            .unwrap();
        writer.start_file("ornament.png", options).unwrap();
        writer.write_all(&png(30, 30)).unwrap();
        writer.start_file("art.png", options).unwrap();
        writer.write_all(&png(200, 200)).unwrap();
        writer.finish().unwrap();
        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.cover.unwrap().bytes, png(200, 200));

        // Nothing sizeable anywhere: honestly no cover.
        let path = dir.path().join("none.epub");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("content.opf", options).unwrap();
        writer.write_all(br#"<package><metadata/><manifest><item id="orn" href="ornament.png" media-type="image/png"/></manifest><spine/></package>"#).unwrap();
        writer.start_file("ornament.png", options).unwrap();
        writer.write_all(&png(30, 30)).unwrap();
        writer.finish().unwrap();
        assert_eq!(extract_epub_metadata_from_path(&path).unwrap().cover, None);
    }

    #[test]
    fn supports_epub_three_cover_property_and_percent_encoded_paths() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("sample.epub");
        let file = File::create(&path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer
            .start_file("META-INF/container.xml", options)
            .unwrap();
        writer.write_all(br#"<container><rootfiles><rootfile full-path="package.opf"/></rootfiles></container>"#).unwrap();
        writer.start_file("package.opf", options).unwrap();
        writer.write_all(br#"<package><metadata><title>Title</title></metadata><manifest><item id="art" href="cover%20art.png" media-type="image/png" properties="nav cover-image"/></manifest></package>"#).unwrap();
        writer.start_file("cover art.png", options).unwrap();
        writer.write_all(b"png").unwrap();
        writer.finish().unwrap();

        let metadata = extract_epub_metadata_from_path(&path).unwrap();
        let cover = metadata.cover.expect("cover");
        assert_eq!(cover.bytes, b"png");
        assert_eq!(cover.mime, "image/png");
    }
}
