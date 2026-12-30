//! What is inside a book: its chapters, their text, and search.
//!
//! `ra` has no reading engine, so it reads the text the app prepared and says
//! of every other book why there is none and what the reader can do about it.
use crate::chapters::Chapters;
use crate::commands::{find_book, heading, short_id};
use crate::library;
use crate::output::{block, count, plain, Output};
use read_aware_store::book_text::prepared::{open_prepared, passage, NotReady, Prepared};
use read_aware_store::book_text::search::{clean_queries, search as search_book};
use read_aware_store::book_text::shelf::{search_shelf, ShelfHit, ShelfSearch, ShelfSource};
use read_aware_store::book_text::{open_reader, ChapterMeta};
use read_aware_store::error::CommandError;
use read_aware_store::storage::{file_content_version, list_books_inner, LibraryBook};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::ops::Range;
use std::path::Path;
use std::process::ExitCode;

/// Books named in the JSON report of a reason they could not be searched, and
/// in the text one; a shelf can hold thousands.
const NAMED_IN_JSON: usize = 10;
const NAMED_IN_TEXT: usize = 3;

/// How far into its books a search goes. Chapters count from 1.
#[derive(Clone, Copy)]
pub enum Reach {
    Whole,
    Through(u32),
    /// The chapters before the one the reader is in, or all of a book they
    /// have finished.
    SoFar,
}

/// Why a book's text cannot be read, or not as far as was asked.
enum Closed {
    NotReady(NotReady),
    /// Nothing prepared, and no file here to prepare it from.
    FileElsewhere,
    /// Nothing says which chapter the reader is in.
    PlaceUnknown,
    /// The reader is still in the first chapter.
    NothingFinished,
}

const OPEN: &str = "Open the book in the ReadAware app and leave the app running: it prepares a book’s text once the book is open.";

impl Closed {
    fn status(&self) -> &'static str {
        match self {
            Self::NotReady(why) => why.status(),
            Self::FileElsewhere => "fileElsewhere",
            Self::PlaceUnknown => "placeUnknown",
            Self::NothingFinished => "nothingFinished",
        }
    }

    fn as_json(&self) -> Value {
        match self {
            Self::NotReady(why) => json!(why),
            other => json!({ "status": other.status() }),
        }
    }

    /// The failure of a command about this one book.
    fn error(&self, book: &LibraryBook) -> CommandError {
        let title = format!("“{}”", book.title);
        match self {
            Self::NotReady(NotReady::Missing) => CommandError::new(
                "library/content-unavailable",
                format!("ReadAware has not prepared the text of {title} yet. {OPEN}"),
            ),
            Self::NotReady(NotReady::Preparing { completed, required }) => CommandError::new(
                "library/content-unavailable",
                format!("ReadAware has prepared only {completed} of {required} sections of {title}. Leave the app running until it is done; if it was stopped, open the book again and it goes on from there."),
            ),
            Self::NotReady(NotReady::Failed { failed, required, error_code }) => CommandError::new(
                "library/text-extraction-failed",
                format!("ReadAware could not read {failed} of {required} sections of {title} ({error_code}). Open the book in the app again and it tries them once more."),
            ),
            Self::NotReady(NotReady::Unsupported) => CommandError::new(
                "library/text-unsupported",
                format!("ReadAware cannot read text from {title}."),
            ),
            Self::NotReady(NotReady::NoText) => CommandError::new(
                "library/text-unsupported",
                format!("{title} has no text to read or search: ReadAware went through it and found only pages without any, as in a scan or a comic."),
            ),
            Self::NotReady(NotReady::Replaced) => CommandError::new(
                "library/content-unavailable",
                format!("The prepared text of {title} is that of an earlier file. {OPEN}"),
            ),
            Self::NotReady(NotReady::OlderFormat) => CommandError::new(
                "library/content-unavailable",
                format!("The text of {title} was prepared by an older ReadAware and has to be prepared again. {OPEN}"),
            ),
            Self::NotReady(NotReady::NewerFormat) => CommandError::new(
                "store/schema-newer",
                format!("The text of {title} was prepared by a newer ReadAware than this ra. Update ReadAware, which ra comes with."),
            ),
            Self::NotReady(NotReady::Damaged) => CommandError::new(
                "library/content-unavailable",
                format!("The prepared text of {title} is damaged and has to be prepared again. {OPEN}"),
            ),
            Self::FileElsewhere => CommandError::new(
                "library/content-unavailable",
                format!("The file of {title} is not on this device, so its text was not prepared. Open the book in the ReadAware app: it fetches the file through sync, then prepares the text."),
            ),
            Self::PlaceUnknown => CommandError::new(
                "library/invalid-query",
                format!("ReadAware does not know which chapter of {title} the reader is in. Leave out --so-far, or name the last chapter to search with --through."),
            ),
            Self::NothingFinished => CommandError::new(
                "library/invalid-query",
                format!("The reader has not finished a chapter of {title} yet."),
            ),
        }
    }

    /// What it means for `books` of a shelf, in a few words.
    fn in_short(&self) -> &'static str {
        match self {
            Self::NotReady(NotReady::Missing) => {
                "not prepared yet; opening a book in the app prepares it"
            }
            Self::NotReady(NotReady::Preparing { .. }) => {
                "prepared in part; the app goes on when the book is open"
            }
            Self::NotReady(NotReady::Failed { .. }) => {
                "could not be read; the app tries again when the book is opened"
            }
            Self::NotReady(NotReady::Unsupported) => "of a kind the app reads no text from",
            Self::NotReady(NotReady::NoText) => "without text (scans, comics)",
            Self::NotReady(NotReady::Replaced) => {
                "prepared from an earlier file; opening the book prepares it again"
            }
            Self::NotReady(NotReady::OlderFormat) => {
                "prepared by an older ReadAware; opening the book prepares it again"
            }
            Self::NotReady(NotReady::NewerFormat) => {
                "prepared by a newer ReadAware than this ra; update ReadAware"
            }
            Self::NotReady(NotReady::Damaged) => "damaged; opening the book prepares it again",
            Self::FileElsewhere => {
                "not on this device; opening a book in the app fetches it through sync"
            }
            Self::PlaceUnknown => "where the reader’s place is not known",
            Self::NothingFinished => "of which the reader has finished no chapter",
        }
    }
}

/// Report that a command about one book found no text to work on.
fn closed(book: &LibraryBook, why: &Closed, out: &Output) -> ExitCode {
    let mut details = serde_json::Map::new();
    details.insert("bookId".into(), json!(book.id));
    details.insert("bookTitle".into(), json!(book.title));
    details.insert("text".into(), why.as_json());
    out.fail_with(&why.error(book), details)
}

/// A book's prepared text, held to the file the library has for it now.
fn open(
    dir: &Path,
    conn: &Connection,
    book: &LibraryBook,
) -> Result<Result<Prepared, Closed>, CommandError> {
    let version = file_content_version(conn, &book.id)?;
    // A plugin's book has no file; its text is what the app last read of it.
    let has_file = book.format != "virtual";
    if has_file && version.is_none() {
        return Ok(Err(Closed::FileElsewhere));
    }
    Ok(
        open_prepared(dir, &book.id, version.as_deref())?.map_err(|why| match why {
            NotReady::Missing if has_file && !book.file_local => Closed::FileElsewhere,
            why => Closed::NotReady(why),
        }),
    )
}

/// The chapter the reader was last in.
fn reader_chapter<'a>(book: &LibraryBook, chapters: &'a Chapters) -> Option<&'a ChapterMeta> {
    chapters.at(book.progress["href"].as_str())
}

fn finished(book: &LibraryBook) -> bool {
    book.reading_status == "finished"
}

/// The last chapter a search of this book goes to; none for all of it.
fn limit_of(
    book: &LibraryBook,
    text: &Prepared,
    reach: Reach,
) -> Result<Result<Option<u32>, Closed>, CommandError> {
    Ok(match reach {
        Reach::Whole => Ok(None),
        Reach::Through(chapter) => Ok(Some(chapter - 1)),
        Reach::SoFar if finished(book) => Ok(None),
        Reach::SoFar => match reader_chapter(book, &Chapters::read(text)?).map(|at| at.index) {
            None if book.reading_status == "unread" => Err(Closed::NothingFinished),
            None => Err(Closed::PlaceUnknown),
            Some(0) => Err(Closed::NothingFinished),
            Some(index) => Ok(Some(index - 1)),
        },
    })
}

fn title_of(title: Option<&str>) -> String {
    title.map_or_else(|| "(untitled)".to_owned(), plain)
}

/// `books toc <id>`.
pub fn toc(dir: &Path, id: &str, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    let book = find_book(&conn, id)?;
    let text = match open(&library.dir, &conn, &book)? {
        Ok(text) => text,
        Err(why) => return Ok(closed(&book, &why, out)),
    };
    let chapters = Chapters::read(&text)?;
    let at = reader_chapter(&book, &chapters).map(|chapter| chapter.index);
    let listed: Vec<Value> = chapters
        .iter()
        .map(|chapter| {
            json!({ "chapter": chapter.index + 1, "title": chapter.title, "chars": chapter.chars })
        })
        .collect();
    let value = json!({
        "bookId": book.id,
        "bookTitle": book.title,
        "finished": finished(&book),
        "readerChapter": at.map(|index| index + 1),
        "chapters": listed,
    });
    out.emit(&value, || {
        out.line(heading(&book));
        for chapter in chapters.iter() {
            let here = if at == Some(chapter.index) {
                "  ← the reader is here"
            } else {
                ""
            };
            out.line(format_args!(
                "  {}. {}  [{}]{here}",
                chapter.index + 1,
                title_of(chapter.title.as_deref()),
                chapter.chars
            ));
        }
        out.line(count(chapters.len(), "chapter"));
    });
    Ok(ExitCode::SUCCESS)
}

/// `books read <id> <chapter> [--offset N] [--limit N] [--so-far]`: a bounded
/// stretch of a chapter, and where the next one starts.
pub fn read(
    dir: &Path,
    id: &str,
    chapter: u32,
    span: Range<u64>,
    so_far: bool,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    let book = find_book(&conn, id)?;
    let text = match open(&library.dir, &conn, &book)? {
        Ok(text) => text,
        Err(why) => return Ok(closed(&book, &why, out)),
    };
    let invalid = |message: String| Err(CommandError::new("library/invalid-query", message));
    if so_far {
        match limit_of(&book, &text, Reach::SoFar)? {
            Err(why) => return Ok(closed(&book, &why, out)),
            Ok(Some(last)) if chapter - 1 > last => {
                return invalid(format!(
                "The reader has not finished chapter {chapter} of “{}”: they are in chapter {}.",
                book.title,
                last + 2
            ))
            }
            Ok(_) => {}
        }
    }
    let limit = span.end - span.start;
    let Some(found) = passage(&text.conn, &text.generation, chapter - 1, span.start, limit)? else {
        return invalid(format!(
            "“{}” has {}; there is no chapter {chapter}.",
            book.title,
            count(Chapters::read(&text)?.len(), "chapter")
        ));
    };
    if span.start > 0 && span.start >= found.chars {
        return invalid(format!(
            "Chapter {chapter} of “{}” is {} units long; there is nothing at {}.",
            book.title, found.chars, span.start
        ));
    }
    let value = json!({
        "bookId": book.id,
        "bookTitle": book.title,
        "chapter": chapter,
        "chapterTitle": found.title,
        "text": found.text,
        "offset": found.offset,
        "nextOffset": found.next_offset,
        "chars": found.chars,
    });
    out.emit(&value, || {
        out.line(heading(&book));
        out.line(format_args!(
            "  {chapter}. {}  [{}–{} of {}]\n",
            title_of(found.title.as_deref()),
            found.offset,
            found.next_offset.unwrap_or(found.chars),
            found.chars
        ));
        out.line(block(&found.text, ""));
        if let Some(next) = found.next_offset {
            out.line(format_args!(
                "\nMore: ra books read {} {chapter} --offset {next}",
                short_id(&book.id)
            ));
        }
    });
    Ok(ExitCode::SUCCESS)
}

/// `books search <text> [--book ID] [--through N | --so-far] [--limit N]`.
pub fn search(
    dir: &Path,
    words: &str,
    book: Option<&str>,
    reach: Reach,
    limit: usize,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let queries = clean_queries(&[words.to_owned()]);
    if queries.is_empty() {
        return Err(CommandError::new(
            "library/invalid-query",
            "Give the words to search for",
        ));
    }
    let library = library::open(dir)?;
    let conn = library.db.0.lock()?;
    match book {
        Some(id) => {
            let book = find_book(&conn, id)?;
            in_book(&library.dir, &conn, &book, &queries, reach, limit, out)
        }
        None => in_shelf(&library.dir, &conn, &queries, reach, limit, out),
    }
}

fn in_book(
    dir: &Path,
    conn: &Connection,
    book: &LibraryBook,
    queries: &[String],
    reach: Reach,
    limit: usize,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let opened = match open(dir, conn, book)? {
        Ok(text) => limit_of(book, &text, reach)?.map(|through| (text, through)),
        Err(why) => Err(why),
    };
    let (text, through) = match opened {
        Ok(opened) => opened,
        Err(why) => return Ok(closed(book, &why, out)),
    };
    // One more than wanted tells whether there are more.
    let mut hits = search_book(
        &|| {
            open_reader(dir, &book.id)?.ok_or_else(|| {
                CommandError::new("reader/stale-location", "The book's text was removed")
            })
        },
        &text.generation,
        queries,
        limit + 1,
        through,
        &|| false,
    )?;
    let truncated = hits.len() > limit;
    hits.truncate(limit);
    let hits: Vec<(&LibraryBook, ShelfHit)> = hits
        .into_iter()
        .map(|hit| {
            let book_id = book.id.clone();
            (book, ShelfHit { book_id, hit })
        })
        .collect();
    let value = json!({
        "hits": hits_as_json(&hits),
        "truncated": truncated,
        "throughChapter": through.map(|index| index + 1),
    });
    out.emit(&value, || {
        print_hits(&hits, out);
        out.line(format_args!(
            "{} in “{}”{}",
            count(hits.len(), "passage"),
            plain(&book.title),
            through.map_or_else(String::new, |index| format!(
                ", up to chapter {}",
                index + 1
            ))
        ));
        if truncated {
            out.line("There are more: raise --limit, or search for more words.");
        }
    });
    Ok(ExitCode::SUCCESS)
}

/// The books a search could not read, by the reason.
#[derive(Default)]
struct Unsearched<'a>(Vec<(Closed, Vec<&'a LibraryBook>)>);

impl<'a> Unsearched<'a> {
    fn add(&mut self, book: &'a LibraryBook, why: Closed) {
        match self
            .0
            .iter_mut()
            .find(|(same, _)| same.status() == why.status())
        {
            Some((_, books)) => books.push(book),
            None => self.0.push((why, vec![book])),
        }
    }

    fn total(&self) -> usize {
        self.0.iter().map(|(_, books)| books.len()).sum()
    }

    fn as_json(&self) -> Value {
        let named = |books: &[&LibraryBook]| -> Vec<Value> {
            books
                .iter()
                .take(NAMED_IN_JSON)
                .map(|book| json!({ "bookId": book.id, "bookTitle": book.title }))
                .collect()
        };
        self.0
            .iter()
            .map(|(why, books)| {
                json!({
                    "status": why.status(),
                    "reason": why.in_short(),
                    "count": books.len(),
                    "books": named(books),
                })
            })
            .collect()
    }

    /// One line per reason, naming the first few books.
    fn lines(&self) -> Vec<String> {
        self.0
            .iter()
            .map(|(why, books)| {
                let named = books.iter().take(NAMED_IN_TEXT);
                let named: Vec<String> = named
                    .map(|book| format!("“{}”", plain(&book.title)))
                    .collect();
                let more = match books.len() - named.len() {
                    0 => String::new(),
                    more => format!(" and {more} more"),
                };
                format!(
                    "  {} {}: {}{more}",
                    books.len(),
                    why.in_short(),
                    named.join(", ")
                )
            })
            .collect()
    }
}

fn in_shelf(
    dir: &Path,
    conn: &Connection,
    queries: &[String],
    reach: Reach,
    limit: usize,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let mut shelf = list_books_inner(conn)?;
    // The books opened last come first, as in the app's own search.
    let recent = |book: &LibraryBook| {
        let opened = book.last_opened_at.as_ref();
        opened.unwrap_or(&book.updated_at).clone()
    };
    shelf.sort_by(|a, b| recent(b).cmp(&recent(a)).then_with(|| a.id.cmp(&b.id)));

    let mut sources = Vec::new();
    let mut unsearched = Unsearched::default();
    for book in &shelf {
        let opened = match open(dir, conn, book)? {
            Ok(text) => limit_of(book, &text, reach)?.map(|through| (text, through)),
            Err(why) => Err(why),
        };
        match opened {
            Ok((text, through)) => sources.push(ShelfSource {
                book_id: book.id.clone(),
                content_version: Some(text.content_version),
                through,
            }),
            Err(why) => unsearched.add(book, why),
        }
    }
    if sources.is_empty() && !shelf.is_empty() {
        let mut details = serde_json::Map::new();
        details.insert("notSearched".into(), unsearched.as_json());
        let error = CommandError::new(
            "library/content-unavailable",
            format!(
                "None of the {} on the shelf can be searched.",
                count(shelf.len(), "book")
            ),
        );
        let code = out.fail_with(&error, details);
        if !out.json() {
            unsearched.lines().iter().for_each(|line| out.problem(line));
        }
        return Ok(code);
    }

    let found: ShelfSearch = search_shelf(dir, &sources, queries, limit, &|| false)?;
    // The app replaced their text between the look at the shelf and the search.
    let changed = found.without_text;
    let hits: Vec<(&LibraryBook, ShelfHit)> = found
        .hits
        .into_iter()
        .filter_map(|hit| Some((shelf.iter().find(|book| book.id == hit.book_id)?, hit)))
        .collect();
    let value = json!({
        "hits": hits_as_json(&hits),
        "truncated": found.truncated,
        "books": shelf.len(),
        "searched": found.searched,
        "notReached": found.not_reached,
        "changedMeanwhile": changed,
        "notSearched": unsearched.as_json(),
    });
    out.emit(&value, || {
        print_hits(&hits, out);
        out.line(format_args!(
            "{}; {} of {} searched",
            count(hits.len(), "passage"),
            found.searched,
            count(shelf.len(), "book")
        ));
        if found.not_reached > 0 {
            out.line(format_args!(
                "The search stopped at --limit {limit}, before {}.",
                count(found.not_reached as usize, "more book")
            ));
        } else if found.truncated {
            out.line("There are more: raise --limit, or search one book with --book.");
        }
        if changed > 0 {
            out.line(format_args!(
                "The app was changing the text of {}; search again.",
                count(changed as usize, "book")
            ));
        }
        if unsearched.total() > 0 {
            out.line("Not searched:");
            unsearched.lines().iter().for_each(|line| out.line(line));
        }
    });
    Ok(ExitCode::SUCCESS)
}

fn hits_as_json(hits: &[(&LibraryBook, ShelfHit)]) -> Vec<Value> {
    hits.iter()
        .map(|(book, found)| {
            json!({
                "bookId": book.id,
                "bookTitle": book.title,
                "chapter": found.hit.chapter_index + 1,
                "chapterTitle": found.hit.chapter_title,
                "offset": found.hit.offset,
                "snippet": found.hit.snippet,
                "match": found.hit.kind,
            })
        })
        .collect()
}

fn print_hits(hits: &[(&LibraryBook, ShelfHit)], out: &Output) {
    let mut last = None;
    for (book, found) in hits {
        if last != Some(&book.id) {
            out.line(format_args!("{}  {}", short_id(&book.id), heading(book)));
            last = Some(&book.id);
        }
        let partial = if found.hit.kind == "exact" {
            ""
        } else {
            "  (some of the words)"
        };
        out.line(format_args!(
            "\n  {}. {}  [{}]{partial}",
            found.hit.chapter_index + 1,
            title_of(found.hit.chapter_title.as_deref()),
            found.hit.offset
        ));
        out.line(block(&found.hit.snippet, "    "));
    }
    if !hits.is_empty() {
        out.line("");
    }
}
