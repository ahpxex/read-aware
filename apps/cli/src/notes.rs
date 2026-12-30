//! `ra notes`: the reader's highlights and notes.
use crate::chapters::Chapters;
use crate::commands::{find_book, heading, short_id};
use crate::library;
use crate::output::{block, count, day, plain, Output};
use read_aware_store::error::CommandError;
use read_aware_store::storage::{
    annotations_list_inner, annotations_search_inner, list_books_inner, Annotation, LibraryBook,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::process::ExitCode;

#[derive(Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Kind {
    Highlight,
    Note,
    /// A passage the reader asked ReadAware about
    Ask,
}

impl Kind {
    fn stored(self) -> &'static str {
        match self {
            Self::Highlight => "highlight",
            Self::Note => "note",
            Self::Ask => "ask",
        }
    }
}

/// The reader's own marks; what they asked about is only listed when named.
const MARKS: [Kind; 2] = [Kind::Highlight, Kind::Note];

/// One book's marks, in the order they were made.
struct Marked<'a> {
    /// None for a book that is no longer on the shelf.
    book: Option<&'a LibraryBook>,
    id: String,
    marks: Vec<(Annotation, Option<String>)>,
}

/// `notes list [--book ID] [--kind KIND]... [--search TEXT]`.
pub fn list(
    dir: &Path,
    book: Option<&str>,
    kinds: &[Kind],
    search: Option<&str>,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    // One view of the library, however much the app writes meanwhile.
    let read = conn.unchecked_transaction()?;
    let book = book.map(|id| find_book(&read, id)).transpose()?;
    let book_id = book.as_ref().map(|book| book.id.as_str());
    let mut found = match search {
        Some(words) => annotations_search_inner(&read, words, book_id, None)?,
        None => annotations_list_inner(&read, book_id)?,
    };
    let kinds = if kinds.is_empty() { &MARKS } else { kinds };
    found.retain(|mark| kinds.iter().any(|kind| kind.stored() == mark.kind));
    found.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let shelf = list_books_inner(&read)?;
    let shelf: HashMap<&str, &LibraryBook> =
        shelf.iter().map(|book| (book.id.as_str(), book)).collect();
    let mut by_book: HashMap<String, Vec<Annotation>> = HashMap::new();
    for mark in found {
        by_book.entry(mark.book_id.clone()).or_default().push(mark);
    }
    let mut marked: Vec<Marked> = by_book
        .into_iter()
        .map(|(id, marks)| {
            let chapters = Chapters::of(&library.dir, &read, &id);
            Marked {
                book: shelf.get(id.as_str()).copied(),
                marks: marks
                    .into_iter()
                    .map(|mark| {
                        let chapter = chapters.title(mark.chapter_href.as_deref());
                        let chapter = chapter.map(str::to_owned);
                        (mark, chapter)
                    })
                    .collect(),
                id,
            }
        })
        .collect();
    let title = |marked: &Marked| marked.book.map(|book| book.title.clone());
    marked.sort_by(|a, b| title(a).cmp(&title(b)).then_with(|| a.id.cmp(&b.id)));

    let total = marked.iter().map(|book| book.marks.len()).sum();
    out.emit(&json!({ "notes": as_json(&marked)? }), || {
        for book in &marked {
            print_book(book, out);
        }
        out.line(format_args!(
            "{} in {}",
            count(total, "note"),
            count(marked.len(), "book")
        ));
    });
    Ok(ExitCode::SUCCESS)
}

/// Every mark with the names an outside reader needs to make sense of it.
fn as_json(marked: &[Marked]) -> Result<Vec<Value>, CommandError> {
    let mut all = Vec::new();
    for book in marked {
        for (mark, chapter) in &book.marks {
            let mut value = serde_json::to_value(mark)?;
            value["bookTitle"] = json!(book.book.map(|book| &book.title));
            value["bookAuthor"] = json!(book.book.map(|book| &book.author));
            value["chapterTitle"] = json!(chapter);
            all.push(value);
        }
    }
    Ok(all)
}

fn print_book(marked: &Marked, out: &Output) {
    out.line(match marked.book {
        Some(book) => heading(book),
        None => format!("{} (no longer on the shelf)", short_id(&marked.id)),
    });
    for (mark, chapter) in &marked.marks {
        let chapter = chapter
            .as_ref()
            .map(|title| format!("  {}", plain(title)))
            .unwrap_or_default();
        out.line(format_args!(
            "\n  {}  {}{chapter}",
            day(&mark.created_at),
            plain(&mark.kind)
        ));
        if !mark.text.trim().is_empty() {
            out.line(block(&mark.text, "  > "));
        }
        if let Some(note) = mark.content.as_ref().filter(|note| !note.trim().is_empty()) {
            out.line(block(note, "  "));
        }
    }
    out.line("");
}
