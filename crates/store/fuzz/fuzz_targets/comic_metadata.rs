//! `comic_metadata`: a CBZ's ComicInfo.xml and its first page by natural
//! order, the cover.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::comic_metadata::{extract_comic_metadata_from_path, parse_comic_info};
use read_aware_store::covers::normalize_cover;
use read_aware_store_fuzz::image_spec::{cover_png, ImageSpec};
use read_aware_store_fuzz::xml::Text;
use read_aware_store_fuzz::zip_spec::{damage, honest, write_zip, Vocabulary, ZipSpec};
use read_aware_store_fuzz::{
    check_deterministic, check_metadata, dump_built, mode, scratch_file, timed, Mode,
};

const ELEMENTS: &[&str] = &[
    "Title",
    "Series",
    "Number",
    "Summary",
    "Publisher",
    "LanguageISO",
    "Writer",
    "Penciller",
    "Inker",
    "Colorist",
    "Letterer",
    "CoverArtist",
    "Editor",
    "Translator",
    "Genre",
    "Tags",
    "Year",
    "Month",
    "Day",
    "GTIN",
];

const NAMES: &[&str] = &[
    "ComicInfo.xml",
    "comicinfo.XML",
    "page-001.png",
    "page2.jpg",
    "page10.jpg",
    "pages/001.webp",
    "cover.gif",
    "thumbs/",
];

#[derive(Arbitrary, Debug)]
struct Comic {
    info: Option<Vec<(u8, Text)>>,
    info_raw: Option<String>,
    pages: Vec<(String, ImageSpec)>,
    numbered: Vec<(u64, u16, u16)>,
    extra: ZipSpec,
}

fn check(path: &std::path::Path) {
    let result = timed("comic metadata", || {
        check_deterministic(|| extract_comic_metadata_from_path(path))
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
            check(&scratch_file("book.cbz", bytes));
            // The ComicInfo parser on its own, with the same bytes as XML.
            check_metadata(&timed("comic info", || {
                parse_comic_info(&String::from_utf8_lossy(bytes))
            }));
        }
        Some(Mode::Structured(bytes)) => {
            let Ok(comic) = Comic::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let mut entries = Vec::new();
            if let Some(fields) = &comic.info {
                let mut xml = String::from(r#"<?xml version="1.0"?><ComicInfo>"#);
                for (element, text) in fields.iter().take(64) {
                    let name = ELEMENTS[usize::from(*element) % ELEMENTS.len()];
                    xml.push_str(&format!("<{name}>{}</{name}>", text.render()));
                }
                xml.push_str("</ComicInfo>");
                entries.push(honest("ComicInfo.xml", xml.as_bytes()));
            }
            if let Some(raw) = &comic.info_raw {
                entries.push(honest("ComicInfo.xml", raw.as_bytes()));
            }
            for (name, image) in comic.pages.iter().take(32) {
                entries.push(honest(name, &image.build()));
            }
            // Pages named by number: the natural order puts page 2 before page 10.
            for (number, width, height) in comic.numbered.iter().take(32) {
                let name = format!("page{number}.png");
                entries.push(honest(&name, &cover_png(width % 1024, height % 1024)));
            }
            entries.extend(comic.extra.entries(&Vocabulary {
                names: NAMES,
                contents: &[],
            }));
            let mut file = write_zip(
                &entries,
                comic.extra.count_lie.map(usize::from),
                comic.extra.directory_offset_lie,
            );
            damage(&mut file, &comic.extra.damage);
            dump_built("book.cbz", &file);
            check(&scratch_file("book.cbz", &file));
        }
        None => {}
    }
});
