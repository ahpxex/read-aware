//! `book_text`: a book's derived text, the cache the reading engine fills
//! from the book (sections, folded search text, chapters) and every reader
//! (the Agent, search, the in-book prefilter) reads. The text is the book's
//! own, so it is as untrusted as the file; the calls arrive over IPC in any
//! order. A sequence of fuzzed calls runs against a fresh file; what was
//! stored whole reads back whole, and every search hit holds its query.
#![no_main]

use std::collections::{HashMap, HashSet};
use std::path::Path;

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::book_text::{
    self, prefilter::Needle, ChapterDone, ChapterItem, ChapterSource, Failure, FoldDone, FoldItem,
    PieceDone, PieceItem,
};
use read_aware_store::error::CommandError;
use read_aware_store::text_fold::Folded;
use read_aware_store_fuzz::{scratch_dir, timed};
use rusqlite::Connection;
use serde_json::value::RawValue;

const BOOK: &str = "fuzz-book";

#[derive(Arbitrary, Debug, Clone)]
enum Json {
    Null,
    Cuts,
    Number(i32),
    Text(String),
    /// Whatever the string is: invalid JSON is refused before it is stored.
    Raw(String),
}

impl Json {
    fn raw(&self) -> Option<Box<RawValue>> {
        let text = match self {
            Json::Null => "null".to_owned(),
            Json::Cuts => r#"{"starts":[],"anchors":[]}"#.to_owned(),
            Json::Number(value) => value.to_string(),
            Json::Text(text) => serde_json::to_string(text).ok()?,
            Json::Raw(raw) => raw.clone(),
        };
        RawValue::from_string(text).ok()
    }
}

/// A section count: mostly a book's, sometimes anything.
#[derive(Arbitrary, Debug, Clone, Copy)]
enum Count {
    Small(u8),
    Any(u32),
}

impl Count {
    fn get(self) -> u32 {
        match self {
            Count::Small(count) => u32::from(count),
            Count::Any(count) => count,
        }
    }
}

/// A raw piece item: section, part, text, and with the last part its
/// completion (parts, length, has text, cuts, layout).
type RawPiece = (u32, u32, String, Option<(u32, u64, bool, Json, Json)>);
/// A raw fold item: section, part, text, and its completion (parts, length,
/// locale, has text).
type RawFold = (u32, u32, String, Option<(u32, u64, String, bool)>);
/// A raw chapter item: chapter, part, text, and its completion (parts,
/// length, sources as section/start/end/at, blocks, unit, layout).
type RawChapter = (
    u32,
    u32,
    String,
    Option<(u32, u64, Vec<(u32, u64, u64, u64)>, u32, String, Json)>,
);

#[derive(Arbitrary, Debug)]
enum Op {
    Begin {
        version: String,
        sections: Count,
        required: Vec<u32>,
        all: bool,
        reset: bool,
    },
    /// A whole section, in parts of `split` characters, done with the right length.
    Section {
        index: u8,
        text: String,
        split: u8,
        href: Option<String>,
    },
    /// Its folded search text, likewise.
    Fold {
        index: u8,
        text: String,
        split: u8,
        locale: String,
    },
    /// A whole chapter.
    Chapter {
        index: u8,
        text: String,
        split: u8,
        title: Option<String>,
        sources: Vec<(u8, u16, u16, u16)>,
    },
    /// Raw calls, with whatever parts and lengths.
    Pieces {
        items: Vec<RawPiece>,
        folds: Vec<RawFold>,
    },
    Chapters {
        items: Vec<RawChapter>,
    },
    Outcomes {
        failures: Vec<(u32, String)>,
        unsupported: Vec<u32>,
    },
    ResetChapters,
    Finalize {
        chapters: Count,
        outline: Option<Json>,
    },
    ReadPiece {
        index: u32,
        from: u32,
        budget: u32,
    },
    Cuts {
        from: u32,
        limit: u32,
        outlines: bool,
    },
    ListChapters {
        from: u32,
        limit: u32,
    },
    ReadChapter {
        index: u32,
        from: u32,
        budget: u32,
        layout: bool,
    },
    Outline,
    Search {
        queries: Vec<String>,
        limit: u8,
        through: Option<u32>,
    },
    Prefilter {
        needles: Vec<(String, String)>,
        scope: Option<Vec<[u32; 2]>>,
        from: u32,
        want: u8,
    },
    /// The next call names a generation that is not the file's.
    Stale,
}

fn split(text: &str, size: u8) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return vec![String::new()];
    }
    chars
        .chunks(usize::from(size).max(1))
        .map(|chunk| chunk.iter().collect())
        .collect()
}

fn units(text: &str) -> u64 {
    text.encode_utf16().count() as u64
}

/// What the file was given whole, to check reads against.
#[derive(Default)]
struct Model {
    sections: HashMap<u32, String>,
    chapters: HashMap<u32, String>,
    /// Sections or chapters a raw call touched: no longer what the model holds.
    dirty_sections: HashSet<u32>,
    dirty_chapters: HashSet<u32>,
}

fn expected_failure(error: &CommandError) {
    // A refused call is a stale generation, invalid input or a cancelled
    // read — never a database failure or a panic.
    assert!(
        matches!(
            error.code.as_str(),
            "reader/stale-location" | "library/invalid-input" | "internal" | "library/cancelled"
        ),
        "{error}"
    );
}

fn run(dir: &Path, ops: &[Op]) {
    book_text::remove_files(dir, BOOK).unwrap();
    let mut conn = book_text::open(dir, BOOK).unwrap();
    let mut generation = String::from("none");
    let mut model = Model::default();
    let mut stale = false;
    let open_reader = || -> Result<Connection, CommandError> {
        book_text::open_reader(dir, BOOK)?.ok_or_else(|| CommandError::internal("no book text"))
    };
    for op in ops.iter().take(24) {
        let named = if std::mem::take(&mut stale) {
            "0".repeat(64)
        } else {
            generation.clone()
        };
        let result: Result<(), CommandError> = (|| {
            match op {
                Op::Begin {
                    version,
                    sections,
                    required,
                    all,
                    reset,
                } => {
                    let count = sections.get();
                    let required: Vec<u32> = if *all {
                        (0..count.min(64)).collect()
                    } else {
                        required.iter().take(64).copied().collect()
                    };
                    let begun =
                        book_text::begin(&mut conn, BOOK, version, count, &required, *reset)?;
                    if begun.run.generation != generation {
                        model = Model::default();
                    }
                    generation = begun.run.generation;
                }
                Op::Section {
                    index,
                    text,
                    split: size,
                    href,
                } => {
                    let parts = split(text, *size);
                    let count = parts.len() as u32;
                    let items = parts
                        .into_iter()
                        .enumerate()
                        .map(|(part, piece)| PieceItem {
                            section_index: u32::from(*index),
                            part: part as u32,
                            text: piece,
                            done: (part as u32 == count - 1).then(|| PieceDone {
                                parts: count,
                                chars: units(text),
                                href: href.clone(),
                                has_text: !text.trim().is_empty(),
                                cuts: Json::Cuts.raw().unwrap(),
                                layout: Json::Null.raw().unwrap(),
                                outline: None,
                            }),
                        })
                        .collect();
                    book_text::put_pieces(&mut conn, &named, items, Vec::new())?;
                    model.sections.insert(u32::from(*index), text.clone());
                    model.dirty_sections.remove(&u32::from(*index));
                }
                Op::Fold {
                    index,
                    text,
                    split: size,
                    locale,
                } => {
                    let parts = split(text, *size);
                    let count = parts.len() as u32;
                    let folds = parts
                        .into_iter()
                        .enumerate()
                        .map(|(part, piece)| FoldItem {
                            section_index: u32::from(*index),
                            part: part as u32,
                            text: piece,
                            done: (part as u32 == count - 1).then(|| FoldDone {
                                parts: count,
                                units: units(text),
                                locale: locale.clone(),
                                has_text: !text.trim().is_empty(),
                            }),
                        })
                        .collect();
                    book_text::put_pieces(&mut conn, &named, Vec::new(), folds)?;
                }
                Op::Chapter {
                    index,
                    text,
                    split: size,
                    title,
                    sources,
                } => {
                    let parts = split(text, *size);
                    let count = parts.len() as u32;
                    let chars = units(text);
                    let items = parts
                        .into_iter()
                        .enumerate()
                        .map(|(part, piece)| ChapterItem {
                            chapter_index: u32::from(*index),
                            part: part as u32,
                            text: piece,
                            done: (part as u32 == count - 1).then(|| ChapterDone {
                                parts: count,
                                chars,
                                title: title.clone(),
                                hrefs: Vec::new(),
                                sources: sources
                                    .iter()
                                    .take(8)
                                    .map(|(section, start, end, at)| ChapterSource {
                                        section_index: u32::from(*section),
                                        start: u64::from(*start.min(end)),
                                        end: u64::from(*end.max(start)),
                                        at: u64::from(*at).min(chars),
                                    })
                                    .collect(),
                                blocks: 0,
                                unit: "utf16".into(),
                                layout: Json::Null.raw().unwrap(),
                            }),
                        })
                        .collect();
                    book_text::put_chapters(&mut conn, &named, items)?;
                    model.chapters.insert(u32::from(*index), text.clone());
                    model.dirty_chapters.remove(&u32::from(*index));
                }
                Op::Pieces { items, folds } => {
                    let items = items
                        .iter()
                        .take(8)
                        .map(|(index, part, text, done)| {
                            model.dirty_sections.insert(*index);
                            PieceItem {
                                section_index: *index,
                                part: *part,
                                text: text.clone(),
                                done: done.as_ref().map(
                                    |(parts, chars, has_text, cuts, layout)| PieceDone {
                                        parts: *parts,
                                        chars: *chars,
                                        href: None,
                                        has_text: *has_text,
                                        cuts: cuts
                                            .raw()
                                            .unwrap_or_else(|| Json::Null.raw().unwrap()),
                                        layout: layout
                                            .raw()
                                            .unwrap_or_else(|| Json::Null.raw().unwrap()),
                                        outline: None,
                                    },
                                ),
                            }
                        })
                        .collect();
                    let folds = folds
                        .iter()
                        .take(8)
                        .map(|(index, part, text, done)| FoldItem {
                            section_index: *index,
                            part: *part,
                            text: text.clone(),
                            done: done
                                .as_ref()
                                .map(|(parts, units, locale, has_text)| FoldDone {
                                    parts: *parts,
                                    units: *units,
                                    locale: locale.clone(),
                                    has_text: *has_text,
                                }),
                        })
                        .collect();
                    book_text::put_pieces(&mut conn, &named, items, folds)?;
                }
                Op::Chapters { items } => {
                    let items = items
                        .iter()
                        .take(8)
                        .map(|(index, part, text, done)| {
                            model.dirty_chapters.insert(*index);
                            ChapterItem {
                                chapter_index: *index,
                                part: *part,
                                text: text.clone(),
                                done: done.as_ref().map(
                                    |(parts, chars, sources, blocks, unit, layout)| ChapterDone {
                                        parts: *parts,
                                        chars: *chars,
                                        title: None,
                                        hrefs: Vec::new(),
                                        sources: sources
                                            .iter()
                                            .take(8)
                                            .map(|(section_index, start, end, at)| ChapterSource {
                                                section_index: *section_index,
                                                start: *start,
                                                end: *end,
                                                at: *at,
                                            })
                                            .collect(),
                                        blocks: *blocks,
                                        unit: unit.clone(),
                                        layout: layout
                                            .raw()
                                            .unwrap_or_else(|| Json::Null.raw().unwrap()),
                                    },
                                ),
                            }
                        })
                        .collect();
                    book_text::put_chapters(&mut conn, &named, items)?;
                }
                Op::Outcomes {
                    failures,
                    unsupported,
                } => {
                    let failures: Vec<Failure> = failures
                        .iter()
                        .take(8)
                        .map(|(section_index, code)| Failure {
                            section_index: *section_index,
                            code: code.clone(),
                        })
                        .collect();
                    let unsupported: Vec<u32> = unsupported.iter().take(8).copied().collect();
                    book_text::put_outcomes(&mut conn, &named, &failures, &unsupported)?;
                }
                Op::ResetChapters => {
                    book_text::reset_chapters(&mut conn, &named)?;
                    model.chapters.clear();
                    model.dirty_chapters.clear();
                }
                Op::Finalize { chapters, outline } => {
                    let outline = outline.as_ref().and_then(Json::raw);
                    book_text::finalize(&mut conn, &named, chapters.get(), outline.as_deref())?;
                }
                Op::ReadPiece {
                    index,
                    from,
                    budget,
                } => {
                    let read =
                        book_text::read_piece(&conn, &named, *index, *from, *budget as usize)?;
                    // A section given whole reads back whole, part by part.
                    if let (Some(read), Some(text), 0) = (read, model.sections.get(index), *from) {
                        if !model.dirty_sections.contains(index) {
                            let mut whole = read.text.parts.concat();
                            let mut next = read.text.next_part;
                            while let Some(part) = next {
                                let more = book_text::read_piece(
                                    &conn,
                                    &named,
                                    *index,
                                    part,
                                    *budget as usize,
                                )?
                                .expect("a stored section stays");
                                assert!(
                                    !more.text.parts.is_empty(),
                                    "a read that makes no progress"
                                );
                                whole.push_str(&more.text.parts.concat());
                                next = more.text.next_part;
                            }
                            assert_eq!(&whole, text);
                            assert_eq!(read.chars, units(text));
                        }
                    }
                }
                Op::Cuts {
                    from,
                    limit,
                    outlines,
                } => {
                    book_text::piece_cuts(&conn, &named, *from, *limit, *outlines)?;
                }
                Op::ListChapters { from, limit } => {
                    book_text::chapters(&conn, &named, *from, *limit)?;
                }
                Op::ReadChapter {
                    index,
                    from,
                    budget,
                    layout,
                } => {
                    let read = book_text::read_chapter(
                        &conn,
                        &named,
                        *index,
                        *from,
                        *budget as usize,
                        *layout,
                    )?;
                    if let (Some(read), Some(text), 0) = (read, model.chapters.get(index), *from) {
                        if !model.dirty_chapters.contains(index) && *budget > 0 {
                            let mut whole = read.text.parts.concat();
                            let mut next = read.text.next_part;
                            while let Some(part) = next {
                                let more = book_text::read_chapter(
                                    &conn,
                                    &named,
                                    *index,
                                    part,
                                    *budget as usize,
                                    false,
                                )?
                                .expect("a stored chapter stays");
                                assert!(
                                    !more.text.parts.is_empty(),
                                    "a read that makes no progress"
                                );
                                whole.push_str(&more.text.parts.concat());
                                next = more.text.next_part;
                            }
                            assert_eq!(&whole, text);
                        }
                    }
                }
                Op::Outline => {
                    book_text::outline(&conn, &named)?;
                }
                Op::Search {
                    queries,
                    limit,
                    through,
                } => {
                    let queries: Vec<String> = queries.iter().take(8).cloned().collect();
                    let hits = book_text::search::search(
                        &open_reader,
                        &named,
                        &queries,
                        usize::from(*limit),
                        *through,
                        &|| false,
                    )?;
                    assert!(hits.len() <= usize::from(*limit));
                    for hit in &hits {
                        if hit.kind == "exact" {
                            let snippet = Folded::new(&hit.snippet).text;
                            assert!(
                                queries.iter().any(|query| snippet.contains(
                                    &Folded::new(query.trim_matches(book_text::search::js_space))
                                        .text
                                )),
                                "an exact hit without its query: {hit:?}"
                            );
                        }
                        if let Some(text) = model.chapters.get(&hit.chapter_index) {
                            if !model.dirty_chapters.contains(&hit.chapter_index) {
                                assert!(hit.offset <= units(text));
                            }
                        }
                    }
                }
                Op::Prefilter {
                    needles,
                    scope,
                    from,
                    want,
                } => {
                    let needles: Vec<Needle> = needles
                        .iter()
                        .take(4)
                        .map(|(locale, text)| Needle {
                            locale: locale.clone(),
                            text: text.clone(),
                        })
                        .collect();
                    let scope: Option<Vec<[u32; 2]>> = scope
                        .as_ref()
                        .map(|scope| scope.iter().take(8).copied().collect());
                    let candidates = book_text::prefilter::candidates(
                        &open_reader,
                        &named,
                        &needles,
                        scope.as_deref(),
                        *from,
                        usize::from(*want),
                        &|| false,
                    )?;
                    assert!(candidates.sections.len() <= usize::from(*want));
                    assert!(candidates.sections.windows(2).all(|pair| pair[0] < pair[1]));
                }
                Op::Stale => stale = true,
            }
            Ok(())
        })();
        if let Err(error) = result {
            expected_failure(&error);
        }
    }
}

fuzz_target!(|data: &[u8]| {
    let Ok(ops) = Vec::<Op>::arbitrary_take_rest(Unstructured::new(data)) else {
        return;
    };
    let dir = scratch_dir();
    timed("book text calls", || run(dir, &ops));
});
