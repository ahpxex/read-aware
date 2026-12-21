//! `mobi_metadata`: a MOBI's or AZW3's title, author, fields and cover from
//! its record 0 (PalmDOC, MOBI and EXTH headers), a combo file's KF8 half,
//! and its resource records.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::covers::normalize_cover;
use read_aware_store::mobi_metadata::extract_mobi_metadata_from_path;
use read_aware_store_fuzz::palm::{write_palm, MobiHeader, Resource};
use read_aware_store_fuzz::{
    check_deterministic, check_metadata, dump_built, mode, scratch_file, timed, Mode,
};

#[derive(Arbitrary, Debug)]
struct Mobi {
    kind: bool,
    header: MobiHeader,
    /// A combo file's KF8 record 0, placed at the EXTH boundary.
    kf8: Option<MobiHeader>,
    text: Vec<Vec<u8>>,
    resources: Vec<Resource>,
    offset_lies: Vec<(u16, u32)>,
    count_lie: Option<u16>,
}

fn check(path: &std::path::Path) {
    let result = timed("mobi metadata", || {
        check_deterministic(|| extract_mobi_metadata_from_path(path))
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
        Some(Mode::Raw(bytes)) => check(&scratch_file("book.mobi", bytes)),
        Some(Mode::Structured(bytes)) => {
            let Ok(mobi) = Mobi::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let mut records = vec![mobi.header.build()];
            records.extend(mobi.text.iter().take(8).cloned());
            for resource in mobi.resources.iter().take(64) {
                records.push(resource.build());
            }
            if let Some(kf8) = &mobi.kf8 {
                records.push(b"BOUNDARY".to_vec());
                records.push(kf8.build());
            }
            let kind = if mobi.kind { b"BOOKMOBI" } else { b"TEXtREAd" };
            let file = write_palm(
                kind,
                &records,
                &mobi.offset_lies[..mobi.offset_lies.len().min(8)],
                mobi.count_lie,
            );
            dump_built("book.mobi", &file);
            check(&scratch_file("book.mobi", &file));
        }
        None => {}
    }
});
