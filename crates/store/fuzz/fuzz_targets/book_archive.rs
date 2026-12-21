//! `book_archive`: the ZIP reader that serves an EPUB's or CBZ's entries to
//! the reading engine. Every listed entry is read whole and as text; an
//! honest archive reads back exactly what it holds.
#![no_main]

use std::collections::HashMap;

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::book_archive::{entry_media_type, entry_name_from_url_path, BookArchive};
use read_aware_store_fuzz::zip_spec::{Claim, Contents, Method, Vocabulary, ZipSpec};
use read_aware_store_fuzz::{dump_built, mode, scratch_file, timed, Mode};

const NAMES: &[&str] = &[
    "mimetype",
    "META-INF/container.xml",
    "OEBPS/content.opf",
    "OEBPS/Text/chapter1.xhtml",
    "OEBPS/Images/cover.jpg",
    "OEBPS/Styles/main.css",
    "OEBPS/Fonts/font.woff2",
    "OEBPS/",
    "page-001.png",
];
const CONTENTS: &[&[u8]] = &[
    b"application/epub+zip",
    b"\xEF\xBB\xBF<?xml version=\"1.0\"?><package/>",
    b"<html><body><p>caf\xE9</p></body></html>",
];

fn check(path: &std::path::Path, honest: Option<&HashMap<String, Vec<u8>>>) {
    let Ok(mut archive) = BookArchive::open(path) else {
        assert!(honest.is_none(), "an honest archive does not open");
        return;
    };
    let entries = archive.entries();
    for entry in &entries {
        let read = archive.read(&entry.name);
        let text = archive.read_text(&entry.name);
        if let Ok(Some(bytes)) = &read {
            // The size the engine weighs sections by is what the entry holds.
            if honest.is_some() {
                assert_eq!(bytes.len() as u64, entry.size, "{}", entry.name);
            }
            let _ = entry_media_type(&entry.name, bytes);
            if let Ok(Some(text)) = &text {
                let stripped = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
                assert_eq!(text, &String::from_utf8_lossy(stripped));
            }
        }
        if let Some(expected) = honest.and_then(|entries| entries.get(&entry.name)) {
            assert_eq!(
                read.as_ref().ok().cloned().flatten().as_ref(),
                Some(expected)
            );
        }
        let encoded: String = entry
            .name
            .bytes()
            .map(|byte| format!("%{byte:02X}"))
            .collect();
        assert_eq!(
            entry_name_from_url_path(&encoded).as_deref(),
            Some(&*entry.name)
        );
    }
    // Reading a name the archive does not hold is an absent entry, not a failure.
    let _ = archive.read("not/in/the/archive");
}

fuzz_target!(|data: &[u8]| {
    match mode(data) {
        Some(Mode::Raw(bytes)) => {
            let path = scratch_file("archive.epub", bytes);
            timed("book archive", || check(&path, None));
        }
        Some(Mode::Structured(bytes)) => {
            let Ok(spec) = ZipSpec::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let vocabulary = Vocabulary {
                names: NAMES,
                contents: CONTENTS,
            };
            let archive = spec.build(&vocabulary);
            dump_built("archive.epub", &archive);
            // An archive that tells no lie and names each file once reads back exactly.
            let entries = spec.entries(&vocabulary);
            let mut honest = HashMap::new();
            let truthful = spec.count_lie.is_none()
                && spec.directory_offset_lie.is_none()
                && spec.damage.is_empty()
                && entries.len() <= 512
                && entries.iter().all(|entry| {
                    matches!(entry.claim, Claim::Truthful)
                        && entry.crc_lie.is_none()
                        && !matches!(entry.method, Method::Other(_))
                        && std::str::from_utf8(&entry.name).is_ok_and(|name| !name.is_empty())
                        && matches!(&entry.data, Contents::Bytes(_))
                });
            if truthful {
                for entry in &entries {
                    let name = String::from_utf8(entry.name.clone()).unwrap();
                    if let Contents::Bytes(bytes) = &entry.data {
                        if honest.insert(name, bytes.clone()).is_some() {
                            honest.clear();
                            break;
                        }
                    }
                }
            }
            let path = scratch_file("archive.epub", &archive);
            let honest = (truthful && !honest.is_empty() && honest.len() == entries.len())
                .then_some(&honest);
            timed("book archive", || check(&path, honest));
        }
        None => {}
    }
});
