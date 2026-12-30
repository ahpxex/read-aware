//! The chapters of a book's text, and which of them an address is in.
use read_aware_store::book_text::prepared::{open_prepared, Prepared};
use read_aware_store::book_text::{self, ChapterMeta};
use read_aware_store::error::CommandError;
use read_aware_store::storage::file_content_version;
use rusqlite::Connection;
use std::path::Path;

/// The most chapters the store lists at once.
const PAGE: u32 = 10_000;

/// A book's chapters, in order, from the text the app has prepared.
pub struct Chapters(Vec<ChapterMeta>);

impl Chapters {
    /// The chapters behind the names of what is kept by a chapter's address;
    /// none when the app has not prepared the book's text. A name is an
    /// addition to what is listed, never a reason for it to fail.
    pub fn of(dir: &Path, conn: &Connection, book_id: &str) -> Self {
        let read = || -> Result<Self, CommandError> {
            let Some(version) = file_content_version(conn, book_id)? else {
                return Ok(Self(Vec::new()));
            };
            match open_prepared(dir, book_id, Some(&version))? {
                Ok(text) => Self::read(&text),
                Err(_) => Ok(Self(Vec::new())),
            }
        };
        read().unwrap_or_else(|error| {
            log::warn!("Cannot read the chapter titles of {book_id}: {error}");
            Self(Vec::new())
        })
    }

    /// Every chapter of a book's text.
    pub fn read(text: &Prepared) -> Result<Self, CommandError> {
        let mut all = Vec::new();
        loop {
            let from = all.len() as u32;
            let page = book_text::chapters(&text.conn, &text.generation, from, PAGE)?;
            let last = page.len() < PAGE as usize;
            all.extend(page);
            if last {
                return Ok(Self(all));
            }
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = &ChapterMeta> {
        self.0.iter()
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// The title of the chapter at `href`.
    pub fn title(&self, href: Option<&str>) -> Option<&str> {
        self.at(href)?.title.as_deref()
    }

    /// The chapter at `href`: the one that has that very address, else the
    /// only one in the same document.
    pub fn at(&self, href: Option<&str>) -> Option<&ChapterMeta> {
        let href = href?;
        let document = |href: &str| href.split('#').next().unwrap_or_default().to_owned();
        let has = |same: &dyn Fn(&str) -> bool| {
            let mut found = self
                .0
                .iter()
                .filter(|chapter| chapter.hrefs.iter().any(|candidate| same(candidate)));
            match (found.next(), found.next()) {
                (Some(chapter), None) => Some(chapter),
                _ => None,
            }
        };
        has(&|candidate| candidate == href)
            .or_else(|| has(&|candidate| document(candidate) == document(href)))
    }
}

#[cfg(test)]
mod tests {
    use super::{ChapterMeta, Chapters};

    #[test]
    fn a_chapter_is_named_by_its_address_or_by_the_only_one_in_its_document() {
        let chapter = |hrefs: &[&str], title: &str| ChapterMeta {
            index: 0,
            title: Some(title.to_owned()),
            chars: 1,
            hrefs: hrefs.iter().map(|href| (*href).to_owned()).collect(),
            sources: Vec::new(),
            blocks: 1,
            unit: "paragraph".to_owned(),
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
