//! `palm_book`: the MOBI/AZW3 record reader and its codecs (PalmDOC,
//! HUFF/CDIC, trailing entries, fonts). Raw files go through every request
//! the engine can make; built ones are held to the reference: text coded
//! here decodes to exactly what was coded.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::palm_book::{frame_texts, resource_media_type, PalmBook, TextCoding};
use read_aware_store_fuzz::palm::{
    font_record, palmdoc_compress, write_palm, HuffSpec, Stop, Trailing,
};
use read_aware_store_fuzz::{dump_built, mode, scratch_file, timed, Mode};

const NONE: u32 = 1;
const PALMDOC: u32 = 2;
const HUFFCDIC: u32 = 17480;

#[derive(Arbitrary, Debug)]
enum Compression {
    Stored,
    PalmDoc,
    Huff(HuffSpec),
}

#[derive(Arbitrary, Debug)]
struct Built {
    texts: Vec<(Vec<u8>, Trailing)>,
    compression: Compression,
    trailing_flags: u8,
    fonts: Vec<(Vec<u8>, bool, Vec<u8>)>,
}

#[derive(Debug)]
struct Requests {
    codings: Vec<(u32, u32, u16, u16)>,
    ranges: Vec<(u16, u16)>,
}

/// Every request the engine makes, on any file: none may panic or hang.
fn exercise(book: &mut PalmBook, requests: &Requests) {
    let count = book.record_lengths().len();
    let _ = book.record_magics();
    for index in 0..count.min(256) {
        if let Ok(resource) = book.resource(index) {
            let _ = resource_media_type(&resource);
        }
    }
    let codings = requests.codings.iter().take(4).map(|coding| TextCoding {
        // Mostly a real compression type, sometimes any.
        compression: [NONE, PALMDOC, HUFFCDIC, coding.0][coding.0 as usize % 4],
        trailing_flags: coding.1,
        huffcdic: u32::from(coding.2),
        huffcdic_count: u32::from(coding.3),
    });
    for coding in codings {
        for (first, last) in requests.ranges.iter().take(4) {
            if let Ok(texts) = book.text_records(usize::from(*first), usize::from(*last), coding) {
                let _ = frame_texts(&texts);
            }
        }
    }
    for (first, last) in requests.ranges.iter().take(4) {
        let _ = book.records(usize::from(*first), usize::from(*last));
    }
}

fuzz_target!(|data: &[u8]| {
    match mode(data) {
        Some(Mode::Raw(bytes)) => {
            // A few requests, then the file: counts and fixed-size fields
            // from the front, so a seed is a short header before a real book.
            let mut input = Unstructured::new(bytes);
            let mut requests = Requests {
                codings: Vec::new(),
                ranges: Vec::new(),
            };
            for _ in 0..input.arbitrary::<u8>().unwrap_or(0) % 5 {
                if let Ok(coding) = input.arbitrary() {
                    requests.codings.push(coding);
                }
            }
            for _ in 0..input.arbitrary::<u8>().unwrap_or(0) % 5 {
                if let Ok(range) = input.arbitrary() {
                    requests.ranges.push(range);
                }
            }
            let file = input.take_rest();
            let path = scratch_file("book.mobi", file);
            timed("palm book", || {
                if let Ok(mut book) = PalmBook::open(&path) {
                    exercise(&mut book, &requests);
                }
            });
        }
        Some(Mode::Structured(bytes)) => {
            let Ok(built) = Built::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let flags = u32::from(built.trailing_flags);
            // Record 0 stands for the headers; text follows.
            let mut records = vec![b"header".to_vec()];
            let texts = &built.texts[..built.texts.len().min(16)];
            for (text, trailing) in texts {
                let mut record = match &built.compression {
                    Compression::Stored => text.clone(),
                    Compression::PalmDoc => palmdoc_compress(text),
                    Compression::Huff(_) => text.clone(),
                };
                trailing.append(&mut record, flags);
                records.push(record);
            }
            let huff_first = records.len();
            if let Compression::Huff(spec) = &built.compression {
                records.extend(spec.records());
            }
            let fonts_first = records.len();
            let fonts = &built.fonts[..built.fonts.len().min(4)];
            for (font, compress, key) in fonts {
                records.push(font_record(font, *compress, &key[..key.len().min(64)]));
            }
            let file = write_palm(b"BOOKMOBI", &records, &[], None);
            dump_built("book.mobi", &file);
            let path = scratch_file("book.mobi", &file);
            timed("palm book", || {
                let mut book = PalmBook::open(&path).expect("a well-formed database opens");
                assert_eq!(book.record_lengths().len(), records.len());
                for (index, record) in records.iter().enumerate() {
                    assert_eq!(&book.record(index).unwrap(), record);
                }
                if !texts.is_empty() {
                    let coding = TextCoding {
                        compression: match built.compression {
                            Compression::Stored => NONE,
                            Compression::PalmDoc => PALMDOC,
                            Compression::Huff(_) => HUFFCDIC,
                        },
                        trailing_flags: flags,
                        huffcdic: huff_first as u32,
                        huffcdic_count: 2,
                    };
                    let decoded = book.text_records(1, texts.len(), coding);
                    match &built.compression {
                        Compression::Stored | Compression::PalmDoc => {
                            let decoded = decoded.expect("coded text decodes");
                            for ((text, _), decoded) in texts.iter().zip(decoded) {
                                assert!(!decoded.damaged);
                                assert_eq!(text, &decoded.text);
                            }
                        }
                        Compression::Huff(spec) => {
                            let expected: Vec<_> =
                                texts.iter().map(|(text, _)| spec.expand(text)).collect();
                            if let Ok(decoded) = &decoded {
                                // Whatever decodes is what the dictionary says.
                                for (expected, decoded) in expected.iter().zip(decoded) {
                                    if let (Ok(expected), false) = (expected, decoded.damaged) {
                                        if spec.addressable() {
                                            assert_eq!(expected, &decoded.text);
                                        }
                                    }
                                }
                            }
                            if decoded.map_or(true, |texts| texts.iter().any(|text| text.damaged)) {
                                // A failure needs a cause: an invalid code,
                                // or a dictionary past what the store holds.
                                let valid = expected.iter().all(Result::is_ok);
                                let long = expected.iter().any(|e| e == &Err(Stop::TooLong));
                                assert!(
                                    !valid
                                        || long
                                        || !spec.addressable()
                                        || decoded_over_limit(&expected),
                                    "valid HUFF/CDIC text failed to decode"
                                );
                            }
                        }
                    }
                }
                for (offset, (font, _, _)) in fonts.iter().enumerate() {
                    // A font record decodes to the font it was made from.
                    assert_eq!(&book.resource(fonts_first + offset).unwrap(), font);
                }
                exercise(
                    &mut book,
                    &Requests {
                        codings: vec![(PALMDOC, flags, huff_first as u16, 2)],
                        ranges: vec![(0, records.len() as u16)],
                    },
                );
            });
        }
        None => {}
    }
});

/// Whether a valid expansion is longer than one dictionary entry may expand
/// to (64 KiB): the store refuses those, as the engine does.
fn decoded_over_limit(expected: &[Result<Vec<u8>, Stop>]) -> bool {
    expected
        .iter()
        .any(|text| text.as_ref().is_ok_and(|text| text.len() > 64 * 1024))
}
