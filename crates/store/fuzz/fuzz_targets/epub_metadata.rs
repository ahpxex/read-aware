//! `book_metadata`: an EPUB's title, author, descriptive fields and cover,
//! read from its container, package document, cover page and images.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::book_metadata::extract_epub_metadata_from_path;
use read_aware_store::covers::normalize_cover;
use read_aware_store_fuzz::image_spec::{cover_png, ImageSpec};
use read_aware_store_fuzz::xml::{attribute, Text};
use read_aware_store_fuzz::zip_spec::{damage, honest, write_zip, Entry, Vocabulary, ZipSpec};
use read_aware_store_fuzz::{
    check_deterministic, check_metadata, dump_built, mode, scratch_file, timed, Mode,
};

const PATHS: &[&str] = &[
    "OEBPS/content.opf",
    "content.opf",
    "OEBPS/Text/cover.xhtml",
    "OEBPS/Text/chapter1.xhtml",
    "OEBPS/Images/cover.jpg",
    "OEBPS/Images/cover.png",
    "OEBPS/../cover.png",
    "/absolute.opf",
    "OEBPS/Images/a%20b.png",
];

#[derive(Arbitrary, Debug)]
enum PathRef {
    Known(u8),
    Free(Text),
}

impl PathRef {
    fn render(&self) -> String {
        match self {
            PathRef::Known(index) => PATHS[usize::from(*index) % PATHS.len()].to_owned(),
            PathRef::Free(text) => text.render(),
        }
    }

    /// The href of this path from the package directory `OEBPS/`.
    fn href(&self) -> String {
        let path = self.render();
        path.strip_prefix("OEBPS/")
            .map(str::to_owned)
            .unwrap_or(path)
    }
}

#[derive(Arbitrary, Debug)]
enum Meta {
    Title(Text, Option<Text>),
    Creator(Text, Option<Text>, Option<Text>),
    Contributor(Text, Option<Text>),
    Publisher(Text),
    Language(Text),
    Description(Text),
    Subject(Text),
    Date(Text, Option<Text>),
    Identifier(Text, Option<Text>),
    Named(Text, Text),
    Property {
        property: Text,
        refines: Option<Text>,
        id: Option<Text>,
        text: Text,
    },
    Raw(String),
}

impl Meta {
    fn render(&self) -> String {
        let opt = |name: &str, value: &Option<Text>| {
            value
                .as_ref()
                .map(|value| attribute(name, value))
                .unwrap_or_default()
        };
        match self {
            Meta::Title(text, id) => {
                format!("<dc:title{}>{}</dc:title>", opt("id", id), text.render())
            }
            Meta::Creator(text, role, file_as) => format!(
                "<dc:creator{}{}>{}</dc:creator>",
                opt("opf:role", role),
                opt("opf:file-as", file_as),
                text.render()
            ),
            Meta::Contributor(text, role) => {
                format!(
                    "<dc:contributor{}>{}</dc:contributor>",
                    opt("opf:role", role),
                    text.render()
                )
            }
            Meta::Publisher(text) => format!("<dc:publisher>{}</dc:publisher>", text.render()),
            Meta::Language(text) => format!("<dc:language>{}</dc:language>", text.render()),
            Meta::Description(text) => {
                format!("<dc:description>{}</dc:description>", text.render())
            }
            Meta::Subject(text) => format!("<dc:subject>{}</dc:subject>", text.render()),
            Meta::Date(text, event) => {
                format!(
                    "<dc:date{}>{}</dc:date>",
                    opt("opf:event", event),
                    text.render()
                )
            }
            Meta::Identifier(text, scheme) => {
                format!(
                    "<dc:identifier{}>{}</dc:identifier>",
                    opt("opf:scheme", scheme),
                    text.render()
                )
            }
            Meta::Named(name, content) => {
                format!(
                    "<meta{}{}/>",
                    attribute("name", name),
                    attribute("content", content)
                )
            }
            Meta::Property {
                property,
                refines,
                id,
                text,
            } => format!(
                "<meta{}{}{}>{}</meta>",
                attribute("property", property),
                opt("refines", refines),
                opt("id", id),
                text.render()
            ),
            Meta::Raw(raw) => raw.clone(),
        }
    }
}

#[derive(Arbitrary, Debug)]
struct Item {
    id: Text,
    href: PathRef,
    media_type: u8,
    properties: Option<Text>,
}

const MEDIA_TYPES: &[&str] = &[
    "image/jpeg",
    "image/png",
    "image/svg+xml",
    "application/xhtml+xml",
    "text/html",
    "text/css",
    "application/x-dtbncx+xml",
];

#[derive(Arbitrary, Debug)]
struct Package {
    metadata: Vec<Meta>,
    items: Vec<Item>,
    spine: Vec<Text>,
    guide: Vec<(Text, PathRef)>,
    unclosed: bool,
}

impl Package {
    fn render(&self) -> String {
        let mut opf = String::from(
            r#"<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="3.0"><metadata>"#,
        );
        for meta in self.metadata.iter().take(256) {
            opf.push_str(&meta.render());
        }
        opf.push_str("</metadata><manifest>");
        for item in self.items.iter().take(256) {
            opf.push_str(&format!(
                "<item{}{}{}{}/>",
                attribute("id", &item.id),
                attribute("href", &Text::Raw(item.href.href())),
                attribute(
                    "media-type",
                    &Text::Raw(
                        MEDIA_TYPES[usize::from(item.media_type) % MEDIA_TYPES.len()].into()
                    )
                ),
                item.properties
                    .as_ref()
                    .map(|p| attribute("properties", p))
                    .unwrap_or_default()
            ));
        }
        opf.push_str("</manifest><spine>");
        for idref in self.spine.iter().take(256) {
            opf.push_str(&format!("<itemref{}/>", attribute("idref", idref)));
        }
        opf.push_str("</spine><guide>");
        for (kind, href) in self.guide.iter().take(16) {
            opf.push_str(&format!(
                "<reference{}{}/>",
                attribute("type", kind),
                attribute("href", &Text::Raw(href.href()))
            ));
        }
        opf.push_str("</guide>");
        if !self.unclosed {
            opf.push_str("</package>");
        }
        opf
    }
}

#[derive(Arbitrary, Debug)]
enum Page {
    Img(PathRef),
    SvgImage(PathRef),
    Raw(String),
}

#[derive(Arbitrary, Debug)]
struct Epub {
    package_path: PathRef,
    container_raw: Option<String>,
    package: Package,
    pages: Vec<(PathRef, Page)>,
    images: Vec<(PathRef, ImageSpec)>,
    /// A real cover at `OEBPS/Images/cover.png`.
    cover: Option<(u16, u16)>,
    /// Anything else, lies included.
    extra: ZipSpec,
}

fn check(path: &std::path::Path) {
    let result = timed("epub metadata", || {
        check_deterministic(|| extract_epub_metadata_from_path(path))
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
        Some(Mode::Raw(bytes)) => check(&scratch_file("book.epub", bytes)),
        Some(Mode::Structured(bytes)) => {
            let Ok(epub) = Epub::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let package_path = epub.package_path.render();
            let container = epub.container_raw.clone().unwrap_or_else(|| {
                format!(
                    r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile{} media-type="application/oebps-package+xml"/></rootfiles></container>"#,
                    attribute("full-path", &Text::Raw(package_path.clone()))
                )
            });
            let mut entries: Vec<Entry> = vec![
                honest("mimetype", b"application/epub+zip"),
                honest("META-INF/container.xml", container.as_bytes()),
                honest(&package_path, epub.package.render().as_bytes()),
            ];
            for (path, page) in epub.pages.iter().take(16) {
                let body = match page {
                    Page::Img(src) => format!(
                        "<html><body><img{}/></body></html>",
                        attribute("src", &Text::Raw(src.render()))
                    ),
                    Page::SvgImage(href) => format!(
                        r#"<html><body><svg xmlns:xlink="http://www.w3.org/1999/xlink"><image{}/></svg></body></html>"#,
                        attribute("xlink:href", &Text::Raw(href.render()))
                    ),
                    Page::Raw(raw) => raw.clone(),
                };
                entries.push(honest(&path.render(), body.as_bytes()));
            }
            for (path, image) in epub.images.iter().take(16) {
                entries.push(honest(&path.render(), &image.build()));
            }
            if let Some((width, height)) = epub.cover {
                entries.push(honest(
                    "OEBPS/Images/cover.png",
                    &cover_png(width % 2048, height % 2048),
                ));
            }
            entries.extend(epub.extra.entries(&Vocabulary {
                names: PATHS,
                contents: &[],
            }));
            let mut file = write_zip(
                &entries,
                epub.extra.count_lie.map(usize::from),
                epub.extra.directory_offset_lie,
            );
            damage(&mut file, &epub.extra.damage);
            dump_built("book.epub", &file);
            check(&scratch_file("book.epub", &file));
        }
        None => {}
    }
});
