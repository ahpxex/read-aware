//! The names of a book's chapters, for what is kept by a chapter's address.
use read_aware_store::book_text;
use read_aware_store::error::CommandError;
use read_aware_store::storage::file_content_version;
use rusqlite::Connection;
use std::path::Path;

/// More chapters than any book has.
const EVERY_CHAPTER: u32 = 10_000;

/// A book's chapter titles by their addresses, from the text the app has
/// extracted. Empty when it has not read the book's text yet.
pub struct Chapters(Vec<(Vec<String>, String)>);

impl Chapters {
    /// A name is an addition to what is listed, never a reason for it to fail.
    pub fn of(dir: &Path, conn: &Connection, book_id: &str) -> Self {
        Self::read(dir, conn, book_id).unwrap_or_else(|error| {
            log::warn!("Cannot read the chapter titles of {book_id}: {error}");
            Self(Vec::new())
        })
    }

    fn read(dir: &Path, conn: &Connection, book_id: &str) -> Result<Self, CommandError> {
        let Some(version) = file_content_version(conn, book_id)? else {
            return Ok(Self(Vec::new()));
        };
        let Some(generation) = book_text::published_generation(dir, book_id, &version)? else {
            return Ok(Self(Vec::new()));
        };
        let Some(text) = book_text::open_reader(dir, book_id)? else {
            return Ok(Self(Vec::new()));
        };
        let chapters = book_text::chapters(&text, &generation, 0, EVERY_CHAPTER)?;
        Ok(Self(
            chapters
                .into_iter()
                .filter_map(|chapter| Some((chapter.hrefs, chapter.title?)))
                .collect(),
        ))
    }

    /// The title of the chapter at `href`: the one that has that very address,
    /// else the only one in the same document.
    pub fn title(&self, href: Option<&str>) -> Option<&str> {
        let href = href?;
        let document = |href: &str| href.split('#').next().unwrap_or_default().to_owned();
        let has = |same: &dyn Fn(&str) -> bool| {
            let mut found = self
                .0
                .iter()
                .filter(|(hrefs, _)| hrefs.iter().any(|candidate| same(candidate)));
            match (found.next(), found.next()) {
                (Some((_, title)), None) => Some(title.as_str()),
                _ => None,
            }
        };
        has(&|candidate| candidate == href)
            .or_else(|| has(&|candidate| document(candidate) == document(href)))
    }
}

#[cfg(test)]
mod tests {
    use super::Chapters;

    #[test]
    fn a_chapter_is_named_by_its_address_or_by_the_only_one_in_its_document() {
        let chapter = |hrefs: &[&str], title: &str| {
            (
                hrefs.iter().map(|href| (*href).to_owned()).collect(),
                title.to_owned(),
            )
        };
        let chapters = Chapters(vec![
            chapter(&["one.xhtml"], "One"),
            chapter(&["rest.xhtml#two"], "Two"),
            chapter(&["rest.xhtml#three"], "Three"),
        ]);
        assert_eq!(chapters.title(Some("one.xhtml#p4")), Some("One"));
        assert_eq!(chapters.title(Some("rest.xhtml#three")), Some("Three"));
        // Two chapters share the document, and nothing says which it is.
        assert_eq!(chapters.title(Some("rest.xhtml#p9")), None);
        assert_eq!(chapters.title(Some("gone.xhtml")), None);
        assert_eq!(chapters.title(None), None);
    }
}
