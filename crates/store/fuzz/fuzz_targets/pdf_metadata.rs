//! `pdf_metadata`: the import-time PDF cover. On macOS it renders page one
//! through PDFKit and checks the bitmap for ink; elsewhere it answers that
//! nothing native is there, so this target only has work to do on macOS.
#![no_main]

use libfuzzer_sys::fuzz_target;
use read_aware_store::covers::normalize_cover;
use read_aware_store::pdf_metadata::extract_pdf_metadata_from_path;
use read_aware_store_fuzz::{check_metadata, scratch_file, timed};

fuzz_target!(|data: &[u8]| {
    let path = scratch_file("book.pdf", data);
    if let Ok(metadata) = timed("pdf metadata", || extract_pdf_metadata_from_path(&path)) {
        check_metadata(&metadata);
        if let Some(cover) = &metadata.cover {
            assert_eq!(cover.mime, "image/png");
            timed("cover normalization", || normalize_cover(cover));
        }
    }
});
