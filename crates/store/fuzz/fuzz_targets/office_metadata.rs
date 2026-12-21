//! `office_metadata`: a DOCX's package relationships, core properties and
//! thumbnail; an ODT's meta.xml and thumbnail.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::covers::normalize_cover;
use read_aware_store::office_metadata::{
    extract_docx_metadata_from_path, extract_odt_metadata_from_path,
};
use read_aware_store_fuzz::image_spec::ImageSpec;
use read_aware_store_fuzz::xml::{attribute, Text};
use read_aware_store_fuzz::zip_spec::{damage, honest, write_zip, Vocabulary, ZipSpec};
use read_aware_store_fuzz::{
    check_deterministic, check_metadata, dump_built, mode, scratch_file, timed, Mode,
};

const NAMES: &[&str] = &[
    "_rels/.rels",
    "docProps/core.xml",
    "docProps/thumbnail.jpeg",
    "meta.xml",
    "Thumbnails/thumbnail.png",
    "word/document.xml",
    "content.xml",
];

const RELATIONSHIP_TYPES: &[&str] = &[
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
];

#[derive(Arbitrary, Debug)]
enum Property {
    Title(Text),
    Creator(Text),
    Subject(Text),
    Description(Text),
    Language(Text),
    Keywords(Text),
    InitialCreator(Text),
    Keyword(Text),
    Raw(String),
}

impl Property {
    fn render(&self) -> String {
        match self {
            Property::Title(t) => format!("<dc:title>{}</dc:title>", t.render()),
            Property::Creator(t) => format!("<dc:creator>{}</dc:creator>", t.render()),
            Property::Subject(t) => format!("<dc:subject>{}</dc:subject>", t.render()),
            Property::Description(t) => format!("<dc:description>{}</dc:description>", t.render()),
            Property::Language(t) => format!("<dc:language>{}</dc:language>", t.render()),
            Property::Keywords(t) => format!("<cp:keywords>{}</cp:keywords>", t.render()),
            Property::InitialCreator(t) => {
                format!(
                    "<meta:initial-creator>{}</meta:initial-creator>",
                    t.render()
                )
            }
            Property::Keyword(t) => format!("<meta:keyword>{}</meta:keyword>", t.render()),
            Property::Raw(raw) => raw.clone(),
        }
    }
}

#[derive(Arbitrary, Debug)]
struct Office {
    odt: bool,
    relationships: Vec<(u8, Text)>,
    properties: Vec<Property>,
    thumbnail: Option<(Text, ImageSpec)>,
    extra: ZipSpec,
}

const NAMESPACES: &str = r#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0""#;

fn check(path: &std::path::Path, odt: bool) {
    let result = timed("office metadata", || {
        check_deterministic(|| {
            if odt {
                extract_odt_metadata_from_path(path)
            } else {
                extract_docx_metadata_from_path(path)
            }
        })
    });
    if let Ok(metadata) = result {
        check_metadata(&metadata);
        if let Some(cover) = &metadata.cover {
            timed("cover normalization", || normalize_cover(cover));
        }
    }
}

fuzz_target!(|data: &[u8]| {
    match mode(data) {
        Some(Mode::Raw(bytes)) => {
            let path = scratch_file("document.docx", bytes);
            check(&path, false);
            check(&path, true);
        }
        Some(Mode::Structured(bytes)) => {
            let Ok(office) = Office::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let mut entries = Vec::new();
            let properties: String = office
                .properties
                .iter()
                .take(64)
                .map(Property::render)
                .collect();
            if office.odt {
                entries.push(honest(
                    "mimetype",
                    b"application/vnd.oasis.opendocument.text",
                ));
                entries.push(honest(
                    "meta.xml",
                    format!("<office:document-meta{NAMESPACES}><office:meta>{properties}</office:meta></office:document-meta>").as_bytes(),
                ));
                if let Some((_, image)) = &office.thumbnail {
                    entries.push(honest("Thumbnails/thumbnail.png", &image.build()));
                }
            } else {
                let mut rels = String::from(
                    r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
                );
                for (index, (kind, target)) in office.relationships.iter().take(16).enumerate() {
                    rels.push_str(&format!(
                        "<Relationship Id=\"rId{index}\"{}{}/>",
                        attribute(
                            "Type",
                            &Text::Raw(
                                RELATIONSHIP_TYPES[usize::from(*kind) % RELATIONSHIP_TYPES.len()]
                                    .into()
                            )
                        ),
                        attribute("Target", target)
                    ));
                }
                rels.push_str("</Relationships>");
                entries.push(honest("_rels/.rels", rels.as_bytes()));
                entries.push(honest(
                    "docProps/core.xml",
                    format!("<cp:coreProperties{NAMESPACES}>{properties}</cp:coreProperties>")
                        .as_bytes(),
                ));
                if let Some((name, image)) = &office.thumbnail {
                    entries.push(honest(
                        name.render().trim_start_matches('/'),
                        &image.build(),
                    ));
                }
            }
            entries.extend(office.extra.entries(&Vocabulary {
                names: NAMES,
                contents: &[],
            }));
            let mut file = write_zip(
                &entries,
                office.extra.count_lie.map(usize::from),
                office.extra.directory_offset_lie,
            );
            damage(&mut file, &office.extra.damage);
            dump_built(
                if office.odt {
                    "document.odt"
                } else {
                    "document.docx"
                },
                &file,
            );
            check(&scratch_file("document.zip", &file), office.odt);
        }
        None => {}
    }
});
