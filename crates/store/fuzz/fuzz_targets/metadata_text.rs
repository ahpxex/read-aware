//! `metadata`: the string helpers every extractor runs a file's values
//! through — ISBNs, dates, HTML descriptions, entities, whitespace — and
//! the fields object they end up in.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::book_archive::entry_media_type;
use read_aware_store::metadata::{
    clean, normalize_isbn, plain_text, published_date, unescape_entities, BookMetadata,
    DescriptiveFields,
};
use read_aware_store::palm_book::resource_media_type;
use read_aware_store_fuzz::{check_metadata, timed};

#[derive(Arbitrary, Debug)]
struct Fields {
    subtitle: Option<String>,
    authors: Vec<String>,
    author_sorts: Vec<Option<String>>,
    contributors: Vec<(String, String)>,
    series: Option<String>,
    series_index: Option<f64>,
    description: Option<String>,
    identifiers: Vec<(String, String)>,
    subjects: Vec<String>,
    /// Repeat every list this many times: a file that declares many.
    repeat: u8,
}

fn check_text(value: &str) {
    if let Some(isbn) = normalize_isbn(value) {
        assert!(isbn.len() == 10 || isbn.len() == 13, "{isbn}");
        assert!(isbn
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'X'));
        assert_eq!(normalize_isbn(&isbn).as_deref(), Some(&*isbn));
    }
    if let Some(date) = published_date(value) {
        let parts: Vec<&str> = date.split('-').collect();
        assert!((1..=3).contains(&parts.len()), "{date}");
        assert_eq!(parts[0].len(), 4);
        assert!(parts
            .iter()
            .all(|part| part.bytes().all(|byte| byte.is_ascii_digit())));
        assert_eq!(
            published_date(&date).as_deref(),
            Some(&*date),
            "dates are stable"
        );
    }
    if let Some(cleaned) = clean(value) {
        assert!(!cleaned.is_empty());
        assert!(
            !cleaned.starts_with(char::is_whitespace) && !cleaned.ends_with(char::is_whitespace)
        );
        assert_eq!(
            clean(&cleaned).as_deref(),
            Some(&*cleaned),
            "clean is idempotent"
        );
    }
    if let Some(text) = plain_text(value) {
        assert!(!text.trim().is_empty());
    }
    let unescaped = unescape_entities(value);
    if !value.contains('&') {
        assert_eq!(unescaped, value);
    }
    let _ = entry_media_type(value, value.as_bytes());
    let _ = resource_media_type(value.as_bytes());
}

fuzz_target!(|data: &[u8]| {
    let mut input = Unstructured::new(data);
    let Ok(fields) = Fields::arbitrary(&mut input) else {
        return;
    };
    let text = String::from_utf8_lossy(input.take_rest()).into_owned();
    timed("metadata text", || check_text(&text));

    let repeat = usize::from(fields.repeat % 64) + 1;
    let many = |list: &[String]| -> Vec<String> {
        list.iter()
            .cycle()
            .take(list.len() * repeat)
            .cloned()
            .collect()
    };
    let metadata = BookMetadata {
        fields: DescriptiveFields {
            subtitle: fields.subtitle,
            authors: many(&fields.authors),
            author_sorts: fields
                .author_sorts
                .iter()
                .cycle()
                .take(fields.author_sorts.len() * repeat)
                .cloned()
                .collect(),
            contributors: fields
                .contributors
                .iter()
                .cycle()
                .take(fields.contributors.len() * repeat)
                .cloned()
                .collect(),
            series: fields.series,
            series_index: fields.series_index,
            description: fields.description.map(|value| value.repeat(repeat)),
            publisher: Some(text.clone()),
            published: published_date(&text),
            language: clean(&text),
            identifiers: fields
                .identifiers
                .iter()
                .cycle()
                .take(fields.identifiers.len() * repeat)
                .cloned()
                .collect(),
            subjects: many(&fields.subjects),
        },
        ..BookMetadata::default()
    };
    timed("fields", || check_metadata(&metadata));
});
