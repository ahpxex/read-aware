//! Import-time metadata for word-processor documents: Word (`.docx`, Office
//! Open XML) and OpenDocument text (`.odt`).
//!
//! Both are ZIP packages whose metadata sits in one small XML part — Dublin
//! Core in `docProps/core.xml` for Word, `meta.xml` for OpenDocument — and
//! whose cover, when there is one, is the first-page preview the editor saved
//! (`docProps/thumbnail.*`, `Thumbnails/thumbnail.png`). The document body is
//! the reading engine's to convert; it is never read here.

use std::{fs::File, io::Read, path::Path};

use quick_xml::{escape::resolve_xml_entity, events::Event, name::ResolveResult, NsReader};
use zip::ZipArchive;

use crate::metadata::{clean, cover_image, plain_text, BookMetadata, DescriptiveFields};

const DUBLIN_CORE: &[u8] = b"http://purl.org/dc/elements/1.1/";
const ODF_META: &[u8] = b"urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const OFFICE_CORE_PROPERTIES: &[u8] =
    b"http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const PACKAGE_RELATIONSHIPS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const THUMBNAIL_RELATIONSHIP: &str =
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail";
const CORE_RELATIONSHIP: &str =
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";

const MAX_PART_BYTES: u64 = 4 * 1024 * 1024;
const MAX_COVER_BYTES: u64 = 20 * 1024 * 1024;

pub fn extract_docx_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let mut archive = open(path)?;
    let relationships = read_part(&mut archive, "_rels/.rels", MAX_PART_BYTES)?
        .map(|xml| package_relationships(&xml))
        .unwrap_or_default();
    let target = |kind: &str| {
        relationships
            .iter()
            .find(|(relationship, _)| relationship == kind)
            .map(|(_, target)| target.trim_start_matches('/').to_owned())
    };
    let core = target(CORE_RELATIONSHIP).unwrap_or_else(|| "docProps/core.xml".into());
    let (title, author, fields) = match read_part(&mut archive, &core, MAX_PART_BYTES)? {
        Some(xml) => dublin_core(&xml, false),
        None => (None, None, DescriptiveFields::default()),
    };
    let cover = match target(THUMBNAIL_RELATIONSHIP) {
        Some(thumbnail) => {
            read_part_bytes(&mut archive, &thumbnail, MAX_COVER_BYTES)?.and_then(cover_image)
        }
        None => None,
    };
    Ok(BookMetadata {
        title,
        author,
        cover,
        fields,
    })
}

pub fn extract_odt_metadata_from_path(path: &Path) -> Result<BookMetadata, String> {
    let mut archive = open(path)?;
    let (title, author, fields) = match read_part(&mut archive, "meta.xml", MAX_PART_BYTES)? {
        Some(xml) => dublin_core(&xml, true),
        None => (None, None, DescriptiveFields::default()),
    };
    let cover = read_part_bytes(&mut archive, "Thumbnails/thumbnail.png", MAX_COVER_BYTES)?
        .and_then(cover_image);
    Ok(BookMetadata {
        title,
        author,
        cover,
        fields,
    })
}

fn open(path: &Path) -> Result<ZipArchive<File>, String> {
    let file =
        File::open(path).map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
    ZipArchive::new(file).map_err(|error| error.to_string())
}

fn read_part_bytes(
    archive: &mut ZipArchive<File>,
    name: &str,
    limit: u64,
) -> Result<Option<Vec<u8>>, String> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if entry.size() > limit {
        return Ok(None);
    }
    // The declared size is the archive's claim: bound the read itself.
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    (&mut entry)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > limit {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn read_part(
    archive: &mut ZipArchive<File>,
    name: &str,
    limit: u64,
) -> Result<Option<String>, String> {
    Ok(read_part_bytes(archive, name, limit)?
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
}

/// `(Type, Target)` of every package-level relationship.
fn package_relationships(xml: &str) -> Vec<(String, String)> {
    let mut reader = NsReader::from_str(xml);
    let mut relationships = Vec::new();
    loop {
        match reader.read_resolved_event() {
            Ok((
                ResolveResult::Bound(namespace),
                Event::Empty(element) | Event::Start(element),
            )) if namespace.as_ref() == PACKAGE_RELATIONSHIPS.as_bytes()
                && element.local_name().as_ref() == b"Relationship" =>
            {
                let attribute = |name: &[u8]| {
                    element
                        .attributes()
                        .flatten()
                        .find(|attribute| attribute.key.as_ref() == name)
                        .and_then(|attribute| attribute.unescape_value().ok())
                        .map(|value| value.into_owned())
                };
                if let (Some(kind), Some(target)) = (attribute(b"Type"), attribute(b"Target")) {
                    relationships.push((kind, target));
                }
            }
            Ok((_, Event::Eof)) | Err(_) => break,
            _ => {}
        }
    }
    relationships
}

/// The package's core properties: `dc:title`, `dc:creator` (an OpenDocument
/// without one names `meta:initial-creator`), and the descriptive fields —
/// subject and keywords as subjects, description, language. Office writes
/// several authors as one `;`-separated creator.
fn dublin_core(
    xml: &str,
    opendocument: bool,
) -> (Option<String>, Option<String>, DescriptiveFields) {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut title: Option<String> = None;
    let mut creator: Option<String> = None;
    let mut initial_creator: Option<String> = None;
    let mut fields = DescriptiveFields::default();
    let mut field: Option<&'static str> = None;
    let mut text = String::new();
    loop {
        match reader.read_resolved_event() {
            Ok((ResolveResult::Bound(namespace), Event::Start(element))) => {
                let local = element.local_name();
                field = match (namespace.as_ref(), local.as_ref()) {
                    (DUBLIN_CORE, b"title") if title.is_none() => Some("title"),
                    (DUBLIN_CORE, b"creator") if creator.is_none() => Some("creator"),
                    (DUBLIN_CORE, b"subject") => Some("subject"),
                    (DUBLIN_CORE, b"description") => Some("description"),
                    (DUBLIN_CORE, b"language") => Some("language"),
                    (ODF_META, b"initial-creator") if opendocument && initial_creator.is_none() => {
                        Some("initial-creator")
                    }
                    (ODF_META, b"keyword") => Some("keyword"),
                    (OFFICE_CORE_PROPERTIES, b"keywords") => Some("keywords"),
                    _ => field,
                };
                if field.is_some() {
                    text.clear();
                }
            }
            Ok((_, Event::Text(value))) if field.is_some() => {
                if let Ok(value) = value.decode() {
                    text.push_str(&value);
                }
            }
            // Entity references arrive as their own event ("A &amp; B").
            Ok((_, Event::GeneralRef(reference))) if field.is_some() => {
                let resolved = match reference.resolve_char_ref() {
                    Ok(Some(character)) => Some(character.to_string()),
                    _ => reference
                        .decode()
                        .ok()
                        .and_then(|name| resolve_xml_entity(&name).map(str::to_owned)),
                };
                if let Some(resolved) = resolved {
                    text.push_str(&resolved);
                }
            }
            Ok((_, Event::End(_))) => {
                match field.take() {
                    Some("title") => title = clean(&text),
                    Some("creator") => {
                        creator = clean(&text);
                        fields.authors.extend(text.split(';').filter_map(clean));
                    }
                    Some("initial-creator") => initial_creator = clean(&text),
                    Some("subject") => fields.subjects.extend(clean(&text)),
                    Some("keyword") => fields.subjects.extend(clean(&text)),
                    Some("keywords") => fields
                        .subjects
                        .extend(text.split([',', ';']).filter_map(clean)),
                    Some("description") => fields.description = plain_text(&text),
                    Some("language") => fields.language = clean(&text),
                    _ => {}
                }
                text.clear();
            }
            Ok((_, Event::Eof)) | Err(_) => break,
            _ => {}
        }
    }
    if fields.authors.is_empty() {
        fields.authors.extend(initial_creator.clone());
    }
    // The shelf shows the authors as one line, separated the way the shelf separates them.
    let author = if fields.authors.is_empty() {
        creator.or(initial_creator)
    } else {
        Some(fields.authors.join(", "))
    };
    (title, author, fields)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn package(path: &Path, parts: &[(&str, &[u8])]) {
        let mut writer = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in parts {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

    #[test]
    fn word_core_properties_and_thumbnail() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.docx");
        package(
            &path,
            &[
                (
                    "_rels/.rels",
                    br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.png"/></Relationships>"#,
                ),
                (
                    "docProps/core.xml",
                    "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>平凡的世界 &amp; more</dc:title><dc:creator>路遥; 某编者</dc:creator><dc:subject>小说</dc:subject><cp:keywords>农村, 奋斗</cp:keywords><dc:description>&lt;p&gt;三部曲&lt;/p&gt;</dc:description><dc:language>zh-CN</dc:language></cp:coreProperties>".as_bytes(),
                ),
                ("docProps/thumbnail.png", PNG),
            ],
        );
        let metadata = extract_docx_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("平凡的世界 & more"));
        assert_eq!(metadata.author.as_deref(), Some("路遥, 某编者"));
        assert_eq!(metadata.fields.authors, vec!["路遥", "某编者"]);
        assert_eq!(metadata.fields.subjects, vec!["小说", "农村", "奋斗"]);
        assert_eq!(metadata.fields.description.as_deref(), Some("三部曲"));
        assert_eq!(metadata.fields.language.as_deref(), Some("zh-CN"));
        assert_eq!(
            metadata.cover.map(|cover| cover.mime),
            Some("image/png".into())
        );
    }

    #[test]
    fn word_without_properties_yields_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.docx");
        package(&path, &[("word/document.xml", b"<w:document/>")]);
        assert_eq!(
            extract_docx_metadata_from_path(&path).unwrap(),
            BookMetadata::default()
        );
    }

    #[test]
    fn opendocument_meta_falls_back_to_the_initial_creator() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.odt");
        package(
            &path,
            &[
                ("mimetype", b"application/vnd.oasis.opendocument.text"),
                (
                    "meta.xml",
                    br#"<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><dc:title>Notes</dc:title><meta:initial-creator>Ada Lovelace</meta:initial-creator></office:meta></office:document-meta>"#,
                ),
                ("Thumbnails/thumbnail.png", PNG),
            ],
        );
        let metadata = extract_odt_metadata_from_path(&path).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Notes"));
        assert_eq!(metadata.author.as_deref(), Some("Ada Lovelace"));
        assert!(metadata.cover.is_some());
    }
}
