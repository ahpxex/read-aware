//! Reading a book's text as it stands, beside the app that prepares it.
//!
//! Only the app can prepare text (its reading engine runs in the webview), so
//! another process reads what is there or says why it cannot. Everything here
//! goes through a read-only connection (`open_reader`): `open` and `connection`
//! create a missing file, journal it, and discard one of another format, which
//! is the app's to do. SQLite may leave its empty `-wal`/`-shm` files beside a
//! file the app has closed; the app's own searches do the same.
use super::{open_reader, readable, run_row, FORMAT};
use crate::error::CommandError;
use rusqlite::{params, Connection, ErrorCode, OptionalExtension};
use serde::{Deserialize, Serialize};

/// A book's published text, held in one snapshot from the check that it is
/// there to the last read of it.
pub struct Prepared {
    pub conn: Connection,
    pub generation: String,
    pub content_version: String,
}

/// Why a book has no text to read.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NotReady {
    /// Nothing was prepared yet.
    Missing,
    /// Some sections are read. Whether the app is at it now, or was stopped
    /// and goes on when the book is next opened, the file does not tell.
    Preparing { completed: u32, required: u32 },
    /// Sections the app could not read; opening the book tries them again.
    Failed {
        failed: u32,
        required: u32,
        error_code: String,
    },
    /// The engine reads no text from this kind of book.
    Unsupported,
    /// The whole book was read and holds no text (a scan, a comic).
    NoText,
    /// The text of an earlier file of this book.
    Replaced,
    /// Text in an older layout; the app discards and prepares it again.
    OlderFormat,
    /// Text in a layout this build does not know.
    NewerFormat,
    /// SQLite cannot read the file; the app discards and prepares it again.
    Damaged,
}

impl NotReady {
    /// The `status` it serializes with.
    pub fn status(&self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Preparing { .. } => "preparing",
            Self::Failed { .. } => "failed",
            Self::Unsupported => "unsupported",
            Self::NoText => "noText",
            Self::Replaced => "replaced",
            Self::OlderFormat => "olderFormat",
            Self::NewerFormat => "newerFormat",
            Self::Damaged => "damaged",
        }
    }
}

fn damaged(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)
    )
}

/// Open a book's published text, or say why there is none. `content_version`
/// is that of the book's file; `None` takes whichever version the text is of,
/// for a book that has no file (a plugin's).
pub fn open_prepared(
    data_dir: &std::path::Path,
    book_id: &str,
    content_version: Option<&str>,
) -> Result<Result<Prepared, NotReady>, CommandError> {
    let Some(conn) = open_reader(data_dir, book_id)? else {
        return Ok(Err(NotReady::Missing));
    };
    // The snapshot starts at the first read and ends with the connection.
    conn.execute_batch("BEGIN")?;
    let format = match conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0)) {
        Ok(format) => format,
        Err(error) if damaged(&error) => return Ok(Err(NotReady::Damaged)),
        Err(error) => return Err(error.into()),
    };
    match format {
        // A file being created.
        0 => return Ok(Err(NotReady::Missing)),
        older if older < FORMAT => return Ok(Err(NotReady::OlderFormat)),
        newer if newer > FORMAT => return Ok(Err(NotReady::NewerFormat)),
        _ => {}
    }
    let run = match published(&conn) {
        Ok(run) => run,
        Err(error) if damaged(&error) => return Ok(Err(NotReady::Damaged)),
        Err(error) => return Err(error.into()),
    };
    let Some(run) = run else {
        return Ok(Err(NotReady::Missing));
    };
    if content_version.is_some_and(|version| version != run.content_version) {
        return Ok(Err(NotReady::Replaced));
    }
    if !run.finalized {
        return unfinished(&conn).map(Err);
    }
    if !run.has_text || run.chapter_count == 0 {
        return Ok(Err(NotReady::NoText));
    }
    Ok(Ok(Prepared {
        conn,
        generation: run.generation,
        content_version: run.content_version,
    }))
}

struct Published {
    content_version: String,
    generation: String,
    finalized: bool,
    has_text: bool,
    chapter_count: u32,
}

fn published(conn: &Connection) -> rusqlite::Result<Option<Published>> {
    conn.query_row(
        "SELECT content_version, generation, finalized, has_text, chapter_count
           FROM run WHERE id = 1",
        [],
        |row| {
            Ok(Published {
                content_version: row.get(0)?,
                generation: row.get(1)?,
                finalized: row.get(2)?,
                has_text: row.get(3)?,
                chapter_count: row.get(4)?,
            })
        },
    )
    .optional()
}

/// How far an unpublished run got.
fn unfinished(conn: &Connection) -> Result<NotReady, CommandError> {
    let Some(run) = run_row(conn)? else {
        return Ok(NotReady::Missing);
    };
    let unsupported = run.unsupported.len() as u32;
    Ok(if let Some(failure) = run.failures.first() {
        NotReady::Failed {
            failed: run.failures.len() as u32,
            required: run.required,
            error_code: failure.code.clone(),
        }
    } else if run.required == 0 || (unsupported > 0 && run.completed + unsupported >= run.required)
    {
        NotReady::Unsupported
    } else {
        NotReady::Preparing {
            completed: run.completed,
            required: run.required,
        }
    })
}

/// A stretch of a chapter's text. Offsets and lengths are UTF-16 units, as
/// everywhere in this store.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub title: Option<String>,
    /// The chapter's text collapses every run of whitespace to one space; the
    /// space before a paragraph is a line break here, so offsets still hold.
    pub text: String,
    /// Where `text` starts: the offset asked for, or the start of the
    /// character it falls inside.
    pub offset: u64,
    /// The length of the whole chapter.
    pub chars: u64,
    /// Where to go on reading; none at the chapter's end.
    pub next_offset: Option<u64>,
}

/// The offsets of a chapter's layout (`ChapterLayout` in packages/core) that a
/// passage is set by.
#[derive(Deserialize, Default)]
struct Layout {
    #[serde(default)]
    paragraphs: Vec<u64>,
    #[serde(default)]
    sentences: Vec<u64>,
}

/// At most `limit` units of a chapter from `offset`, ending with a sentence
/// where one ends in them. Reads only the stored parts the stretch lies in,
/// however long the chapter is. None when the book has no such chapter.
pub fn passage(
    conn: &Connection,
    generation: &str,
    chapter_index: u32,
    offset: u64,
    limit: u64,
) -> Result<Option<Passage>, CommandError> {
    readable(conn, generation)?;
    let chapter = conn
        .query_row(
            "SELECT title, chars, layout FROM chapters WHERE chapter_index = ?1",
            [chapter_index],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((title, chars, layout)) = chapter else {
        return Ok(None);
    };
    let layout: Layout = serde_json::from_str(&layout)?;
    let mut end = offset.saturating_add(limit.max(1)).min(chars);
    if end < chars {
        // Sentences are ascending; the last to start in the stretch waits for
        // the next one, unless it is all there is.
        let within = layout.sentences.partition_point(|start| *start <= end);
        if let Some(start) = layout.sentences[..within].last().filter(|at| **at > offset) {
            end = *start;
        }
    }
    let (mut text, start, end) = stretch(conn, chapter_index, offset.min(chars), end)?;
    break_paragraphs(&mut text, start, &layout.paragraphs);
    Ok(Some(Passage {
        title,
        text,
        offset: start,
        chars,
        next_offset: (end < chars).then_some(end),
    }))
}

/// The text of [from, to), and the offsets it really spans: a bound inside a
/// surrogate pair moves to the pair's start, and a stretch is never empty
/// while the chapter goes on.
fn stretch(
    conn: &Connection,
    chapter_index: u32,
    from: u64,
    to: u64,
) -> Result<(String, u64, u64), CommandError> {
    // `units` is stored before the text, so this reads none of it.
    let parts: Vec<(u32, u64)> = conn
        .prepare("SELECT part, units FROM chapter_text WHERE chapter_index = ?1 ORDER BY part")?
        .query_map([chapter_index], |row| {
            Ok((row.get(0)?, row.get::<_, i64>(1)? as u64))
        })?
        .collect::<Result<_, _>>()?;
    let mut read =
        conn.prepare("SELECT text FROM chapter_text WHERE chapter_index = ?1 AND part = ?2")?;
    let mut out = String::new();
    let mut start = from;
    let mut at = 0u64;
    for (part, units) in parts {
        if at >= to {
            break;
        }
        if at + units > from {
            let text: String = read.query_row(params![chapter_index, part], |row| row.get(0))?;
            let mut unit = at;
            for c in text.chars() {
                let next = unit + c.len_utf16() as u64;
                if next > from {
                    if out.is_empty() {
                        start = unit;
                    } else if next > to {
                        break;
                    }
                    if unit >= to {
                        break;
                    }
                    out.push(c);
                }
                unit = next;
            }
        }
        at += units;
    }
    let end = start + super::utf16_units(&out) as u64;
    Ok((out, start, end))
}

/// Set a line break in place of the space that comes before a paragraph.
fn break_paragraphs(text: &mut String, start: u64, paragraphs: &[u64]) {
    let mut breaks = paragraphs[paragraphs.partition_point(|at| *at <= start)..]
        .iter()
        .map(|at| at - 1)
        .peekable();
    let mut unit = start;
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        while breaks.next_if(|at| *at < unit).is_some() {}
        out.push(if c == ' ' && breaks.peek() == Some(&unit) {
            '\n'
        } else {
            c
        });
        unit += c.len_utf16() as u64;
    }
    *text = out;
}

#[cfg(test)]
#[path = "book_text_prepared_tests.rs"]
mod tests;
