//! `fb2_metadata`: a FictionBook's title-info, publish-info and cover
//! binary, from a plain `.fb2` or a zipped one. FB2 is a single XML document,
//! so raw bytes reach the parser; the structured form builds the document
//! (and optionally the ZIP around it) from fuzzed parts.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use libfuzzer_sys::fuzz_target;
use read_aware_store::covers::normalize_cover;
use read_aware_store::fb2_metadata::extract_fb2_metadata_from_path;
use read_aware_store_fuzz::image_spec::ImageSpec;
use read_aware_store_fuzz::xml::{attribute, Text};
use read_aware_store_fuzz::zip_spec::{honest, write_zip, Claim, Entry};
use read_aware_store_fuzz::{
    check_deterministic, check_metadata, dump_built, mode, scratch_file, timed, timed_over, Mode,
};

#[derive(Arbitrary, Debug)]
enum Part {
    Author(Vec<(u8, Text)>),
    Translator(Vec<(u8, Text)>),
    Title(Text),
    Genre(Text),
    Keywords(Text),
    Annotation(Vec<Text>),
    Lang(Text),
    Date(Text),
    Sequence(Text, Text),
    Cover(Text),
    Raw(String),
    /// Elements nested `depth` deep: what a parser keeps a path of.
    Nested {
        name: Text,
        depth: u16,
    },
}

#[derive(Arbitrary, Debug)]
struct Fb2 {
    windows_1251: bool,
    title_info: Vec<Part>,
    publisher: Option<Text>,
    year: Option<Text>,
    isbn: Option<Text>,
    document_id: Option<Text>,
    body: String,
    binaries: Vec<(Text, Text, BinaryData)>,
    zipped: Option<ZipForm>,
}

#[derive(Arbitrary, Debug)]
enum BinaryData {
    Image(ImageSpec),
    Text(String),
}

#[derive(Arbitrary, Debug)]
struct ZipForm {
    name: String,
    stored: bool,
    claim: Claim,
}

const NAME_PARTS: [&str; 4] = ["first-name", "middle-name", "last-name", "nickname"];

fn person(tag: &str, parts: &[(u8, Text)]) -> String {
    let mut out = format!("<{tag}>");
    for (kind, text) in parts.iter().take(8) {
        let name = NAME_PARTS[usize::from(*kind) % 4];
        out.push_str(&format!("<{name}>{}</{name}>", text.render()));
    }
    out.push_str(&format!("</{tag}>"));
    out
}

impl Fb2 {
    fn render(&self) -> Vec<u8> {
        let encoding = if self.windows_1251 {
            "windows-1251"
        } else {
            "utf-8"
        };
        let mut xml = format!(
            r#"<?xml version="1.0" encoding="{encoding}"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink"><description><title-info>"#
        );
        for part in self.title_info.iter().take(64) {
            xml.push_str(&match part {
                Part::Author(parts) => person("author", parts),
                Part::Translator(parts) => person("translator", parts),
                Part::Title(text) => format!("<book-title>{}</book-title>", text.render()),
                Part::Genre(text) => format!("<genre>{}</genre>", text.render()),
                Part::Keywords(text) => format!("<keywords>{}</keywords>", text.render()),
                Part::Annotation(paragraphs) => format!(
                    "<annotation>{}</annotation>",
                    paragraphs
                        .iter()
                        .take(32)
                        .map(|p| format!("<p>{}</p>", p.render()))
                        .collect::<String>()
                ),
                Part::Lang(text) => format!("<lang>{}</lang>", text.render()),
                Part::Date(text) => format!("<date>{}</date>", text.render()),
                Part::Sequence(name, number) => format!(
                    "<sequence{}{}/>",
                    attribute("name", name),
                    attribute("number", number)
                ),
                Part::Cover(href) => format!(
                    "<coverpage><image{}/></coverpage>",
                    attribute("l:href", href)
                ),
                Part::Raw(raw) => raw.clone(),
                Part::Nested { name, depth } => {
                    let name = name.render();
                    let name: String = name
                        .chars()
                        .filter(|c| c.is_ascii_alphabetic())
                        .take(8)
                        .collect();
                    let name = if name.is_empty() { "p".into() } else { name };
                    let depth = usize::from(*depth);
                    format!("<{name}>").repeat(depth) + &format!("</{name}>").repeat(depth)
                }
            });
        }
        xml.push_str("</title-info><publish-info>");
        if let Some(publisher) = &self.publisher {
            xml.push_str(&format!("<publisher>{}</publisher>", publisher.render()));
        }
        if let Some(year) = &self.year {
            xml.push_str(&format!("<year>{}</year>", year.render()));
        }
        if let Some(isbn) = &self.isbn {
            xml.push_str(&format!("<isbn>{}</isbn>", isbn.render()));
        }
        xml.push_str("</publish-info><document-info>");
        if let Some(id) = &self.document_id {
            xml.push_str(&format!("<id>{}</id>", id.render()));
        }
        xml.push_str("</document-info></description><body>");
        xml.push_str(&self.body);
        xml.push_str("</body>");
        for (id, content_type, data) in self.binaries.iter().take(16) {
            let payload = match data {
                BinaryData::Image(image) => STANDARD.encode(image.build()),
                BinaryData::Text(text) => text.clone(),
            };
            xml.push_str(&format!(
                "<binary{}{}>{payload}</binary>",
                attribute("id", id),
                attribute("content-type", content_type)
            ));
        }
        xml.push_str("</FictionBook>");
        if self.windows_1251 {
            // Code points the code page holds as one byte each; the rest as '?'.
            xml.chars()
                .map(|c| {
                    if (c as u32) < 0x80 {
                        c as u8
                    } else {
                        0xC0 | (c as u32 & 0x3f) as u8
                    }
                })
                .collect()
        } else {
            xml.into_bytes()
        }
    }
}

fn check(path: &std::path::Path) {
    // Read twice, for determinism; each read goes through the whole file.
    let size = std::fs::metadata(path).map_or(0, |metadata| metadata.len() as usize);
    let result = timed_over("fb2 metadata", 2 * size, || {
        check_deterministic(|| extract_fb2_metadata_from_path(path))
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
        Some(Mode::Raw(bytes)) => check(&scratch_file("book.fb2", bytes)),
        Some(Mode::Structured(bytes)) => {
            let Ok(fb2) = Fb2::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let document = fb2.render();
            let file = match &fb2.zipped {
                Some(form) => {
                    let mut entry: Entry = honest(&format!("{}.fb2", form.name), &document);
                    entry.claim = form.claim;
                    if form.stored {
                        entry.method = read_aware_store_fuzz::zip_spec::Method::Stored;
                    }
                    write_zip(&[entry], None, None)
                }
                None => document,
            };
            dump_built("book.fb2", &file);
            check(&scratch_file("book.fb2", &file));
        }
        None => {}
    }
});
