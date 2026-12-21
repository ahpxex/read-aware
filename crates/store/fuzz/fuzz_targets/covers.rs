//! `covers`: every extracted cover is normalized here (decoded, bounded to
//! the shelf's box, re-encoded), and in-book images are judged as fallback
//! covers. Whatever the bytes, the stored cover fits the box.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use libfuzzer_sys::fuzz_target;
use read_aware_store::covers::{
    cover_from_data_url, normalize_cover, plausible_cover, COVER_MAX_HEIGHT, COVER_MAX_WIDTH,
};
use read_aware_store::metadata::{cover_image, image_mime, CoverImage};
use read_aware_store_fuzz::image_spec::ImageSpec;
use read_aware_store_fuzz::{dump_built, mode, timed, Mode};

#[derive(Arbitrary, Debug)]
struct Structured {
    image: ImageSpec,
    declared: Option<String>,
}

fn check(bytes: &[u8], declared: Option<&str>) {
    let mime = declared
        .map(str::to_owned)
        .or_else(|| image_mime(bytes).map(str::to_owned))
        .unwrap_or_else(|| "image/jpeg".to_owned());
    let cover = CoverImage {
        bytes: bytes.to_vec(),
        mime,
    };
    let normalized = timed("cover normalization", || normalize_cover(&cover));
    if let Some(normalized) = &normalized {
        match normalized.mime.as_str() {
            "image/svg+xml" => assert!(normalized.bytes.len() <= 1024 * 1024),
            mime => {
                // A raster cover is stored as a decodable image that fits the box.
                let image = image::load_from_memory(&normalized.bytes).unwrap_or_else(|error| {
                    panic!("a stored {mime} cover does not decode: {error}")
                });
                assert!(image.width() <= COVER_MAX_WIDTH && image.height() <= COVER_MAX_HEIGHT);
                assert!(image.width() > 0 && image.height() > 0);
                assert_eq!(image_mime(&normalized.bytes), Some(mime));
                if normalized.bytes != bytes {
                    assert_eq!(mime, "image/jpeg");
                }
            }
        }
        // Normalizing a stored cover again keeps it.
        let again = normalize_cover(&CoverImage {
            bytes: normalized.bytes.clone(),
            mime: normalized.mime.clone(),
        });
        assert!(again.is_some(), "a stored cover is not a cover");
    }
    assert_eq!(normalize_cover(&cover), normalized, "normalization differs");
    timed("plausible cover", || plausible_cover(bytes));
    let _ = cover_image(bytes.to_vec());
    let url = format!("data:{};base64,{}", cover.mime, STANDARD.encode(bytes));
    if let Some(decoded) = cover_from_data_url(&url) {
        assert_eq!(decoded.bytes, bytes);
    }
    let _ = cover_from_data_url(&String::from_utf8_lossy(bytes));
}

fuzz_target!(|data: &[u8]| {
    match mode(data) {
        Some(Mode::Raw(bytes)) => check(bytes, None),
        Some(Mode::Structured(bytes)) => {
            let Ok(spec) = Structured::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let image = spec.image.build();
            dump_built("cover.bin", &image);
            check(&image, spec.declared.as_deref());
        }
        None => {}
    }
});
