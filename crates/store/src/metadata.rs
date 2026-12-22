//! Shared shape for import-time book metadata.
//!
//! Every format extractor answers the same three questions — title, author,
//! cover — by reading only the bytes that carry them. The whole book never
//! enters the webview and the reading engine never starts; the shelf paints a
//! real cover the moment a file is imported.

/// What an extractor found. The cover stays RAW BYTES: it never crosses IPC —
/// `import.rs` normalizes it (downscale + re-encode) and files it in the blob
/// store, and the shelf paints it through the `rablob://` scheme.
#[derive(Debug, Default, PartialEq)]
pub struct BookMetadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub cover: Option<CoverImage>,
    /// Everything else the file says about itself: the `file` source of the
    /// book's descriptive fields (docs/features/book-metadata.md).
    pub fields: DescriptiveFields,
}

/// The standard descriptive fields, as a file carries them. Empty values are
/// absent; `to_fields` gives the `book.metadataExtracted` payload object.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct DescriptiveFields {
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    /// Each author's sort name, in step with `authors` when the format gives
    /// them (EPUB `file-as`, FB2 last and first names). `authorSort` is
    /// recorded only when every author has one.
    pub author_sorts: Vec<Option<String>>,
    /// `(name, MARC relator)`: translators, editors, illustrators.
    pub contributors: Vec<(String, String)>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub description: Option<String>,
    pub publisher: Option<String>,
    pub published: Option<String>,
    pub language: Option<String>,
    /// `(scheme, value)`, scheme lowercase.
    pub identifiers: Vec<(String, String)>,
    pub subjects: Vec<String>,
}

/// What one extracted value may hold: file metadata is untrusted, and the
/// projector rejects an oversized event (`book_metadata.rs`), which would fail
/// the whole import. Mirrors `engine-metadata.ts`.
pub const TEXT_MAX_CHARS: usize = 2000;
pub const DESCRIPTION_MAX_CHARS: usize = 20_000;
pub const LIST_MAX_ITEMS: usize = 64;
pub const LIST_ITEM_MAX_CHARS: usize = 500;

fn clip(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

/// A list's leading items, as many as keep the list's JSON within what the
/// projector admits for one value
/// ([`CORE_VALUE_MAX_BYTES`](crate::storage::book_metadata::CORE_VALUE_MAX_BYTES)).
/// The caps above bound characters, but a control character takes six bytes
/// once escaped: sixty-four items of five hundred would no longer fit, and
/// one oversized value fails the whole import. Mirrors `engine-metadata.ts`.
fn within_value_limit(items: impl IntoIterator<Item = serde_json::Value>) -> serde_json::Value {
    let mut size = "[]".len();
    let mut kept = Vec::new();
    for item in items {
        let item_size = serde_json::to_string(&item).map_or(usize::MAX, |json| json.len());
        let next = size
            .saturating_add(item_size)
            .saturating_add(usize::from(!kept.is_empty()));
        if next > crate::storage::book_metadata::CORE_VALUE_MAX_BYTES {
            break;
        }
        size = next;
        kept.push(item);
    }
    serde_json::Value::Array(kept)
}

impl DescriptiveFields {
    pub fn to_fields(&self) -> serde_json::Map<String, serde_json::Value> {
        use serde_json::{json, Value};
        let text = |value: &Option<String>| {
            value
                .as_deref()
                .map(|value| Value::from(clip(value, TEXT_MAX_CHARS)))
                .unwrap_or(Value::Null)
        };
        let items = |values: Vec<String>| -> Value {
            within_value_limit(
                values
                    .iter()
                    .take(LIST_MAX_ITEMS)
                    .map(|value| Value::from(clip(value, LIST_ITEM_MAX_CHARS))),
            )
        };
        crate::storage::book_metadata::fields_object([
            ("subtitle", text(&self.subtitle)),
            ("authors", items(dedupe(&self.authors))),
            (
                "authorSort",
                self.author_sort()
                    .map(|value| Value::from(clip(&value, TEXT_MAX_CHARS)))
                    .unwrap_or(Value::Null),
            ),
            (
                "contributors",
                within_value_limit(self.contributors.iter().take(LIST_MAX_ITEMS).map(
                    |(name, role)| {
                        json!({ "name": clip(name, LIST_ITEM_MAX_CHARS), "role": clip(role, 16) })
                    },
                )),
            ),
            ("series", text(&self.series)),
            (
                "seriesIndex",
                self.series_index
                    .filter(|index| index.is_finite())
                    .map(Value::from)
                    .unwrap_or(Value::Null),
            ),
            (
                "description",
                self.description
                    .as_deref()
                    .map(|value| Value::from(clip(value, DESCRIPTION_MAX_CHARS)))
                    .unwrap_or(Value::Null),
            ),
            ("publisher", text(&self.publisher)),
            ("published", text(&self.published)),
            ("language", text(&self.language)),
            (
                "identifiers",
                within_value_limit(self.identifiers.iter().take(LIST_MAX_ITEMS).map(
                    |(scheme, value)| {
                        json!({ "scheme": clip(scheme, 32), "value": clip(value, 200) })
                    },
                )),
            ),
            ("subjects", items(dedupe(&self.subjects))),
        ])
    }

    /// The authors' sort names joined by " & ", once per author (the first
    /// spelling of a repeated name, as `authors` keeps it), when every author
    /// has one; one name when every author carries the same one (calibre puts
    /// the whole list's sort name on each). Mirrors `engine-metadata.ts`.
    pub fn author_sort(&self) -> Option<String> {
        if self.authors.is_empty() || self.author_sorts.len() != self.authors.len() {
            return None;
        }
        let mut seen = std::collections::HashSet::new();
        let mut sorts = Vec::new();
        for (name, sort) in self.authors.iter().zip(&self.author_sorts) {
            if !clean(name).is_some_and(|name| seen.insert(name.to_lowercase())) {
                continue;
            }
            sorts.push(sort.as_deref()?.to_owned());
        }
        // calibre writes the whole list's sort name on every author: the same
        // value on each is that one name, not one per author.
        if sorts.iter().all(|sort| sort == &sorts[0]) {
            return sorts.into_iter().next();
        }
        Some(sorts.join(" & "))
    }

    /// Record an identifier once; ISBNs are normalized and validated. Past
    /// [`LIST_MAX_ITEMS`] distinct ones, which is all `to_fields` keeps, the
    /// rest are not recorded: each is checked against those before it, and a
    /// file may declare tens of thousands.
    pub fn add_identifier(&mut self, scheme: &str, value: &str) {
        if self.identifiers.len() >= LIST_MAX_ITEMS {
            return;
        }
        let scheme = scheme.trim().to_ascii_lowercase();
        let value = value.trim();
        let (scheme, value) =
            if scheme == "isbn" || value.to_ascii_lowercase().starts_with("urn:isbn:") {
                match normalize_isbn(value) {
                    Some(isbn) => ("isbn".to_owned(), isbn),
                    None => return,
                }
            } else if let Some(uuid) = value.strip_prefix("urn:uuid:") {
                ("uuid".to_owned(), uuid.to_owned())
            } else if matches!(scheme.as_str(), "mobi-asin" | "amazon") {
                // calibre's names for the Amazon identifier.
                ("asin".to_owned(), value.to_owned())
            } else if scheme.is_empty() {
                return;
            } else {
                (scheme, value.to_owned())
            };
        if !value.is_empty()
            && !self
                .identifiers
                .iter()
                .any(|(s, v)| *s == scheme && *v == value)
        {
            self.identifiers.push((scheme, value));
        }
    }
}

/// Keep the first of each case-insensitively equal entry.
fn dedupe(values: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    values
        .iter()
        .filter_map(clean)
        .filter(|value| seen.insert(value.to_lowercase()))
        .collect()
}

/// An ISBN-10 or ISBN-13 without separators or prefix; None when the digits
/// are not one.
pub fn normalize_isbn(value: &str) -> Option<String> {
    let lower = value.trim().to_ascii_lowercase();
    let bare = lower
        .strip_prefix("urn:isbn:")
        .or_else(|| lower.strip_prefix("isbn:"))
        .or_else(|| lower.strip_prefix("isbn"))
        .unwrap_or(&lower);
    let digits: String = bare
        .chars()
        .filter(|c| !matches!(c, '-' | ' ' | '\u{2010}' | '\u{2011}'))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    // Byte slicing below needs ASCII; a full-width digit is not an ISBN digit.
    if !digits.is_ascii() {
        return None;
    }
    let valid = match digits.len() {
        13 => digits.chars().all(|c| c.is_ascii_digit()),
        10 => {
            digits[..9].chars().all(|c| c.is_ascii_digit())
                && digits[9..].chars().all(|c| c.is_ascii_digit() || c == 'X')
        }
        _ => false,
    };
    valid.then_some(digits)
}

/// A date as `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, from ISO strings, PDF
/// `D:YYYYMMDD…` dates and bare years; None when the value names no year.
pub fn published_date(value: &str) -> Option<String> {
    let value = value.trim();
    let value = value.strip_prefix("D:").unwrap_or(value);
    let digits: Vec<char> = value.chars().collect();
    let year: String = digits.iter().take(4).collect();
    if year.len() != 4
        || !year.chars().all(|c| c.is_ascii_digit())
        || year == "0101"
        || year == "0000"
    {
        return None;
    }
    let rest: String = digits[4..].iter().collect();
    let parts: Vec<&str> = if let Some(dashed) = rest.strip_prefix('-') {
        dashed.splitn(3, ['-', 'T', ' ']).take(2).collect()
    } else {
        // Compact PDF form: YYYYMMDD…
        let compact: Vec<char> = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        let month: String = compact.iter().take(2).collect();
        let day: String = compact.iter().skip(2).take(2).collect();
        return Some(match (month.len(), day.len()) {
            (2, 2) if valid_month_day(&month, Some(&day)) => format!("{year}-{month}-{day}"),
            (2, _) if valid_month_day(&month, None) => format!("{year}-{month}"),
            _ => year,
        });
    };
    let month = parts
        .first()
        .filter(|m| m.len() == 2 && m.chars().all(|c| c.is_ascii_digit()));
    let day = parts
        .get(1)
        .filter(|d| d.len() >= 2)
        .and_then(|d| d.get(..2))
        .filter(|d| d.chars().all(|c| c.is_ascii_digit()));
    Some(match (month, day) {
        (Some(month), Some(day)) if valid_month_day(month, Some(day)) => {
            format!("{year}-{month}-{day}")
        }
        (Some(month), _) if valid_month_day(month, None) => format!("{year}-{month}"),
        _ => year,
    })
}

fn valid_month_day(month: &str, day: Option<&str>) -> bool {
    let month_ok = month.parse::<u8>().is_ok_and(|m| (1..=12).contains(&m));
    let day_ok = day.is_none_or(|d| d.parse::<u8>().is_ok_and(|d| (1..=31).contains(&d)));
    month_ok && day_ok
}

/// Plain text from an HTML or plain description: tags dropped, block ends
/// become paragraph breaks, entities resolved, whitespace tidied.
pub fn plain_text(value: &str) -> Option<String> {
    let mut text = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('<') {
        text.push_str(&rest[..start]);
        let Some(end) = rest[start..].find('>') else {
            text.push_str(&rest[start..]);
            rest = "";
            break;
        };
        let tag = rest[start + 1..start + end]
            .trim_start_matches('/')
            .to_ascii_lowercase();
        let name: String = tag
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect();
        if matches!(
            name.as_str(),
            "p" | "br" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr"
        ) {
            text.push('\n');
        }
        rest = &rest[start + end + 1..];
    }
    text.push_str(rest);
    let text = unescape_entities(&text);
    let paragraphs: Vec<String> = text.split('\n').filter_map(clean).collect();
    (!paragraphs.is_empty()).then(|| paragraphs.join("\n\n"))
}

/// An image as the book carried it, with the MIME its magic number reveals.
#[derive(Debug, PartialEq)]
pub struct CoverImage {
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// Wrap extracted bytes as a cover — or reject them: an unrecognized blob is
/// not a cover (a MOBI resource record can just as well hold a font).
pub fn cover_image(bytes: Vec<u8>) -> Option<CoverImage> {
    let mime = image_mime(&bytes)?.to_owned();
    Some(CoverImage { bytes, mime })
}

/// Identify an image by its magic number. An unrecognized blob is not a cover:
/// a MOBI resource record can just as well hold a font or an audio clip.
pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'B', b'M', ..] => Some("image/bmp"),
        _ if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" => {
            Some("image/webp")
        }
        _ if starts_with_svg(bytes) => Some("image/svg+xml"),
        _ => None,
    }
}

fn starts_with_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(512)];
    let text = String::from_utf8_lossy(head);
    let trimmed = text.trim_start();
    trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && text.contains("<svg"))
}

/// Collapse whitespace and drop empties, so a shelf never shows a blank title
/// that merely looked non-empty in the file.
pub fn clean(value: impl AsRef<str>) -> Option<String> {
    let collapsed = value
        .as_ref()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!collapsed.is_empty()).then_some(collapsed)
}

/// Resolve the handful of HTML entities that turn up in packed metadata
/// strings (MOBI titles routinely carry `&amp;`, FB2 ones `&#8212;`).
pub fn unescape_entities(value: &str) -> String {
    if !value.contains('&') {
        return value.to_owned();
    }
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        match tail.find(';').filter(|end| *end <= 10) {
            Some(end) => {
                let entity = &tail[1..end];
                match resolve_entity(entity) {
                    Some(resolved) => out.push_str(&resolved),
                    None => out.push_str(&tail[..=end]),
                }
                rest = &tail[end + 1..];
            }
            None => {
                out.push_str(tail);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

fn resolve_entity(entity: &str) -> Option<String> {
    match entity {
        "amp" => Some("&".into()),
        "lt" => Some("<".into()),
        "gt" => Some(">".into()),
        "quot" => Some("\"".into()),
        "apos" | "#39" => Some("'".into()),
        "nbsp" => Some(" ".into()),
        _ => {
            let digits = entity.strip_prefix('#')?;
            let code = match digits.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => digits.parse().ok()?,
            };
            char::from_u32(code).map(String::from)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each identifier was checked against every one before it, so a file
    /// declaring a hundred thousand took minutes; only the first
    /// `LIST_MAX_ITEMS` are ever recorded in the fields.
    #[test]
    fn identifiers_past_the_list_limit_are_not_recorded() {
        let fields =
            crate::fuzz_regressions::finishes_within(crate::fuzz_regressions::REPLAY_LIMIT, || {
                let mut fields = DescriptiveFields::default();
                for index in 0..200_000 {
                    fields.add_identifier("custom", &format!("id-{index}"));
                    fields.add_identifier("custom", "id-0");
                }
                fields
            });
        assert_eq!(fields.identifiers.len(), LIST_MAX_ITEMS);
        assert_eq!(fields.identifiers[1], ("custom".into(), "id-1".into()));
        let recorded = fields.to_fields();
        assert_eq!(
            recorded["identifiers"].as_array().unwrap().len(),
            LIST_MAX_ITEMS
        );
    }

    #[test]
    fn identifies_images_and_rejects_other_resources() {
        assert_eq!(
            image_mime(&[0xff, 0xd8, 0xff, 0xe0, 0, 0]),
            Some("image/jpeg")
        );
        assert_eq!(image_mime(b"FONT\0\0\0\0"), None);
    }

    #[test]
    fn unescapes_named_and_numeric_entities() {
        assert_eq!(unescape_entities("A &amp; B"), "A & B");
        assert_eq!(unescape_entities("dash &#8212; here"), "dash — here");
        assert_eq!(unescape_entities("&unknown; stays"), "&unknown; stays");
        assert_eq!(unescape_entities("no entities"), "no entities");
    }

    #[test]
    fn normalizes_isbns_dates_and_descriptions() {
        assert_eq!(
            normalize_isbn("urn:isbn:978-7-02-000220-7").as_deref(),
            Some("9787020002207")
        );
        assert_eq!(
            normalize_isbn("0-306-40615-x").as_deref(),
            Some("030640615X")
        );
        assert_eq!(normalize_isbn("12345"), None);
        assert_eq!(
            published_date("2001-05-06T00:00:00Z").as_deref(),
            Some("2001-05-06")
        );
        assert_eq!(published_date("1998").as_deref(), Some("1998"));
        assert_eq!(published_date("1998-13").as_deref(), Some("1998"));
        assert_eq!(
            published_date("D:20010506120000+08'00'").as_deref(),
            Some("2001-05-06")
        );
        assert_eq!(published_date("0101-01-01").as_deref(), None);
        assert_eq!(published_date("unknown"), None);
        // Every form a date comes in, and a part that is no month or day left
        // out instead of kept.
        for (value, date) in [
            ("2001-05", Some("2001-05")),
            ("2001-05-06 12:00", Some("2001-05-06")),
            ("2001-05-6", Some("2001-05")),
            ("2001-05-32", Some("2001-05")),
            ("2001-05-00", Some("2001-05")),
            ("2001-05-31", Some("2001-05-31")),
            ("2001-12-01", Some("2001-12-01")),
            ("2001-00-06", Some("2001")),
            ("2001-13-06", Some("2001")),
            ("2001-5-06", Some("2001")),
            ("2001-May", Some("2001")),
            ("20010506", Some("2001-05-06")),
            ("D:200105", Some("2001-05")),
            ("D:20010532", Some("2001-05")),
            ("D:20010500", Some("2001-05")),
            ("D:2001050", Some("2001-05")),
            ("D:20011306", Some("2001")),
            ("D:20010006", Some("2001")),
            ("D:2001", Some("2001")),
            ("D:20015", Some("2001")),
            ("2001/05/06", Some("2001")),
            ("  2001 ", Some("2001")),
            ("0000-05-06", None),
            ("200", None),
            ("200a-05", None),
            ("", None),
        ] {
            assert_eq!(published_date(value).as_deref(), date, "{value:?}");
        }
        assert_eq!(
            plain_text("<p>One &amp; <b>two</b></p><p>Three</p>").as_deref(),
            Some("One & two\n\nThree")
        );
        assert_eq!(plain_text("  "), None);
    }

    /// Sixty-four list items of five hundred control characters are 192 KB
    /// of JSON, past the 128 KiB the projector admits for one value, which
    /// failed the whole import. A list keeps the items that fit.
    #[test]
    fn a_list_of_escaped_characters_is_cut_to_the_value_limit() {
        use crate::storage::book_metadata::CORE_VALUE_MAX_BYTES;
        let long = |index: usize| format!("{index}{}", "\u{1}".repeat(LIST_ITEM_MAX_CHARS));
        let fields = DescriptiveFields {
            authors: (0..LIST_MAX_ITEMS).map(long).collect(),
            subjects: (0..LIST_MAX_ITEMS).map(long).collect(),
            contributors: (0..LIST_MAX_ITEMS)
                .map(|index| (long(index), "\u{1}".repeat(16)))
                .collect(),
            ..DescriptiveFields::default()
        }
        .to_fields();
        for key in ["authors", "subjects", "contributors"] {
            let size = serde_json::to_string(&fields[key]).unwrap().len();
            assert!(size <= CORE_VALUE_MAX_BYTES, "{key}: {size}");
            let kept = fields[key].as_array().unwrap().len();
            assert!(kept > 30 && kept < LIST_MAX_ITEMS, "{key}: {kept}");
        }
        // Items keep their order: the first ones are the ones kept.
        assert!(fields["authors"][1].as_str().unwrap().starts_with('1'));
    }

    #[test]
    fn fields_drop_empties_and_duplicates() {
        let mut fields = DescriptiveFields {
            authors: vec!["Ann".into(), "ann".into(), " ".into()],
            series_index: Some(2.0),
            ..DescriptiveFields::default()
        };
        fields.add_identifier("ISBN", "978-0-306-40615-7");
        fields.add_identifier("", "urn:uuid:abc");
        fields.add_identifier("", "no scheme");
        assert_eq!(
            serde_json::Value::Object(fields.to_fields()),
            serde_json::json!({
                "authors": ["Ann"],
                "seriesIndex": 2.0,
                "identifiers": [
                    { "scheme": "isbn", "value": "9780306406157" },
                    { "scheme": "uuid", "value": "abc" }
                ]
            })
        );
    }

    #[test]
    fn untrusted_values_never_panic_and_are_clipped_to_what_the_projector_admits() {
        assert_eq!(normalize_isbn("９７８０３０６４０６１５７"), None);
        assert_eq!(normalize_isbn("978030640615é"), None);
        assert_eq!(published_date("2001-05-0é"), Some("2001-05".into()));
        assert_eq!(published_date("2001-é"), Some("2001".into()));
        let fields = DescriptiveFields {
            description: Some("界".repeat(50_000)),
            subjects: (0..500).map(|index| format!("s{index}")).collect(),
            ..DescriptiveFields::default()
        }
        .to_fields();
        assert_eq!(
            fields["description"].as_str().unwrap().chars().count(),
            DESCRIPTION_MAX_CHARS
        );
        assert_eq!(fields["subjects"].as_array().unwrap().len(), LIST_MAX_ITEMS);
        let size = serde_json::to_string(&fields["description"]).unwrap().len();
        assert!(size <= crate::storage::book_metadata::CORE_VALUE_MAX_BYTES);
    }

    #[test]
    fn cleans_whitespace_and_drops_empty() {
        assert_eq!(clean("  A   title\n"), Some("A title".to_owned()));
        assert_eq!(clean("   "), None);
    }
}
