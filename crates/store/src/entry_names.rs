//! A book names its files as the disk it was made on took them.
//!
//! `Cover.jpg` in the manifest and `cover.JPG` in the archive are one file on
//! macOS and Windows, and so are an accent typed as one character and as two,
//! a name written with its escapes, and one with backslashes. The engine finds
//! an entry by the same rule (`entryFinder` in foliate-js).

use std::collections::{HashMap, HashSet};

use icu_normalizer::ComposingNormalizerBorrowed;

fn fold(name: &str) -> String {
    // A percent sign that escapes nothing belongs to the name.
    let plain = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_or_else(|_| name.to_owned(), |name| name.into_owned())
        .replace('\\', "/");
    let mut rest = plain.as_str();
    while let Some(next) = rest.strip_prefix("./").or_else(|| rest.strip_prefix('/')) {
        rest = next;
    }
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(rest)
        .to_lowercase()
}

/// An archive's entry names, found by what a book calls them.
pub struct EntryNames {
    exact: HashSet<String>,
    folded: HashMap<String, String>,
}

impl EntryNames {
    pub fn new<'a>(names: impl Iterator<Item = &'a str>) -> Self {
        let mut exact = HashSet::new();
        let mut folded = HashMap::new();
        for name in names {
            folded.entry(fold(name)).or_insert_with(|| name.to_owned());
            exact.insert(name.to_owned());
        }
        Self { exact, folded }
    }

    /// The entry called exactly that, or the first that differs only in how it is written.
    pub fn find(&self, name: &str) -> Option<&str> {
        if let Some(name) = self.exact.get(name) {
            return Some(name);
        }
        self.folded.get(&fold(name)).map(String::as_str)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_found_however_it_is_written() {
        let names = EntryNames::new(
            [
                "OPS\\Text\\one.xhtml",
                "OPS/Cafe\u{301}.xhtml",
                "OPS/a b.xhtml",
                "OPS/100%.xhtml",
                "ops/Same.xhtml",
                "OPS/same.xhtml",
            ]
            .into_iter(),
        );
        assert_eq!(
            names.find("OPS/text/One.XHTML"),
            Some("OPS\\Text\\one.xhtml")
        );
        assert_eq!(
            names.find("OPS/Caf\u{e9}.xhtml"),
            Some("OPS/Cafe\u{301}.xhtml")
        );
        assert_eq!(names.find("/OPS/a%20b.xhtml"), Some("OPS/a b.xhtml"));
        assert_eq!(names.find("./OPS/100%.xhtml"), Some("OPS/100%.xhtml"));
        // The name itself comes before one that is like it.
        assert_eq!(names.find("OPS/same.xhtml"), Some("OPS/same.xhtml"));
        assert_eq!(names.find("OPS/gone.xhtml"), None);
    }
}
