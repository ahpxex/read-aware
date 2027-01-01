//! A book that is a ZIP of parts (EPUB, DOCX, ODT): a part is found however
//! the package writes its name, and its text read in whatever encoding it has.

use std::path::Path;

use crate::{
    book_archive::{decode_text, BookArchive},
    entry_names::EntryNames,
    lenient_xml::without_control_characters,
};

pub(crate) struct Package {
    archive: BookArchive,
    names: EntryNames,
    /// Every part, as the archive lists them.
    listed: Vec<String>,
}

impl Package {
    pub(crate) fn open(path: &Path) -> Result<Self, String> {
        let mut archive = BookArchive::open(path).map_err(|error| error.to_string())?;
        let entries = archive.entries();
        Ok(Self {
            archive,
            names: EntryNames::new(entries.iter().map(|entry| entry.name.as_str())),
            listed: entries.into_iter().map(|entry| entry.name).collect(),
        })
    }

    pub(crate) fn names(&self) -> &[String] {
        &self.listed
    }

    /// A part's bytes, or `None` when the package has no such part.
    pub(crate) fn read(&mut self, name: &str, max_bytes: u64) -> Result<Option<Vec<u8>>, String> {
        let entry = self.names.find(name).unwrap_or(name);
        self.archive
            .read_bounded(entry, max_bytes)
            .map_err(|error| error.to_string())
    }

    pub(crate) fn read_text(
        &mut self,
        name: &str,
        max_bytes: u64,
    ) -> Result<Option<String>, String> {
        Ok(self
            .read(name, max_bytes)?
            .map(|bytes| without_control_characters(decode_text(&bytes))))
    }
}
