//! Search of the whole shelf's stored texts, or of the books a caller names.
//!
//! Each book is searched as `search` defines it. Books are read in the order
//! given, several at once, and the result is what reading them one after
//! another would give. A shelf can hold thousands of books, so the scan ends
//! once enough of them hold the words as asked for, and the answer says what it covers:
//! books read, books whose text is not stored here, and books not reached.
use super::scan::{available_workers, cancelled_error, Cancelled, UNITS_PER_WORKER};
use super::search::{search_with, Hit};
use super::{directory, file_path, open_reader, published_generation};
use crate::error::CommandError;
use schemars::JsonSchema;
use serde::Serialize;
use std::collections::HashSet;
use std::ffi::OsString;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// Hits a book contributes before the others had their turn: without this the
/// first book to mention a common word would be the whole answer.
const LEAD_HITS: usize = 3;
/// Books each worker takes between two looks at whether the scan can end.
const BOOKS_PER_TURN: usize = 8;

/// A book to search. No content version means its file is not on this device,
/// and so no text of it is current.
pub struct ShelfSource {
    pub book_id: String,
    pub content_version: Option<String>,
    /// The last chapter to search (inclusive); none means the whole book.
    pub through: Option<u32>,
}

#[derive(Serialize, Debug, Clone, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShelfHit {
    pub book_id: String,
    #[serde(flatten)]
    pub hit: Hit,
}

#[derive(Serialize, Debug, Clone, Default, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShelfSearch {
    /// Exact hits first, those written as the query asked for before the rest,
    /// then partial ones; each kind in the books' order.
    pub hits: Vec<ShelfHit>,
    /// Books whose text was read.
    pub searched: u32,
    /// Books with no current text stored on this device; nothing of them was read.
    pub without_text: u32,
    /// Books left unread because the hits before them already filled the limit.
    pub not_reached: u32,
    /// The books read hold more hits than were returned.
    pub truncated: bool,
}

/// One book's hits, or none when it has no current text.
fn search_book(
    data_dir: &Path,
    source: &ShelfSource,
    queries: &[String],
    limit: usize,
    workers: usize,
    cancelled: Cancelled,
) -> Result<Option<Vec<Hit>>, CommandError> {
    let stale = || CommandError::new("reader/stale-location", "The book's text was removed");
    let Some(version) = &source.content_version else {
        return Ok(None);
    };
    let Some(generation) = published_generation(data_dir, &source.book_id, version)? else {
        return Ok(None);
    };
    let found = search_with(
        &|| open_reader(data_dir, &source.book_id)?.ok_or_else(stale),
        &generation,
        queries,
        limit,
        source.through,
        cancelled,
        workers,
        UNITS_PER_WORKER,
    );
    match found {
        Ok(hits) => Ok(Some(hits)),
        // Its text was replaced or removed since the generation was read.
        Err(error) if error.code == "reader/stale-location" => Ok(None),
        Err(error) => Err(error),
    }
}

/// Search the stored texts of `sources`, in their order.
pub fn search_shelf(
    data_dir: &Path,
    sources: &[ShelfSource],
    queries: &[String],
    limit: usize,
    cancelled: Cancelled,
) -> Result<ShelfSearch, CommandError> {
    // Most of a large shelf was never opened and has no text: one listing of
    // the directory tells which books are worth opening a file for.
    let stored: HashSet<OsString> = match std::fs::read_dir(directory(data_dir)) {
        Ok(entries) => entries
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<Result<_, _>>()?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => HashSet::new(),
        Err(error) => return Err(error.into()),
    };
    let readable: Vec<&ShelfSource> = sources
        .iter()
        .filter(|source| {
            source.content_version.is_some()
                && file_path(data_dir, &source.book_id)
                    .file_name()
                    .is_some_and(|name| stored.contains(name))
        })
        .collect();
    let mut result = ShelfSearch {
        without_text: (sources.len() - readable.len()) as u32,
        ..ShelfSearch::default()
    };

    let workers = available_workers();
    // A few books are read one by one, each on several threads if it is long.
    let (across, within) = if readable.len() < workers {
        (1, workers)
    } else {
        (workers, 1)
    };
    let mut found: Vec<(&str, Vec<Hit>)> = Vec::new();
    let mut lead = 0usize;
    let mut reached = 0usize;
    for turn in readable.chunks(across * BOOKS_PER_TURN) {
        if cancelled() {
            return Err(cancelled_error());
        }
        if lead >= limit {
            break;
        }
        reached += turn.len();
        for (source, hits) in turn.iter().zip(search_turn(turn, across, &|source| {
            // One more than wanted tells whether the book holds more.
            search_book(data_dir, source, queries, limit + 1, within, cancelled)
        })?) {
            let Some(hits) = hits else {
                result.without_text += 1;
                continue;
            };
            result.searched += 1;
            lead += hits
                .iter()
                .filter(|hit| hit.as_asked)
                .count()
                .min(LEAD_HITS);
            if !hits.is_empty() {
                found.push((&source.book_id, hits));
            }
        }
    }
    result.not_reached = (readable.len() - reached) as u32;
    let total: usize = found.iter().map(|(_, hits)| hits.len()).sum();
    result.truncated = total > limit;
    result.hits = choose(found, limit);
    Ok(result)
}

/// One book's best hits; `None` for a book without readable text here.
type BookHits = Option<Vec<Hit>>;

/// Each book of a turn searched, in order, on `workers` threads.
fn search_turn(
    turn: &[&ShelfSource],
    workers: usize,
    search: &(dyn Fn(&ShelfSource) -> Result<BookHits, CommandError> + Sync),
) -> Result<Vec<BookHits>, CommandError> {
    if workers < 2 || turn.len() < 2 {
        return turn.iter().map(|source| search(source)).collect();
    }
    let next = AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(turn.len()));
    std::thread::scope(|scope| {
        for _ in 0..workers.min(turn.len()) {
            scope.spawn(|| loop {
                let position = next.fetch_add(1, Ordering::Relaxed);
                let Some(source) = turn.get(position) else {
                    break;
                };
                let hits = search(source);
                match done.lock() {
                    Ok(mut done) => done.push((position, hits)),
                    Err(_) => break,
                }
            });
        }
    });
    let mut done = done.into_inner()?;
    done.sort_unstable_by_key(|(position, _)| *position);
    done.into_iter().map(|(_, hits)| hits).collect()
}

/// The hits to return: as asked for, then otherwise written, then partial,
/// and of each kind a few from every book before the rest of any.
fn choose(found: Vec<(&str, Vec<Hit>)>, limit: usize) -> Vec<ShelfHit> {
    // (kind, past the book's lead, book, position in the book)
    let mut ranked: Vec<((usize, bool, usize, usize), ShelfHit)> = Vec::new();
    for (book, (book_id, hits)) in found.into_iter().enumerate() {
        let mut taken = [0usize; 3];
        for (position, hit) in hits.into_iter().enumerate() {
            let kind = match hit.kind {
                "exact" if hit.as_asked => 0,
                "exact" => 1,
                _ => 2,
            };
            let count = &mut taken[kind];
            let past_lead = *count >= LEAD_HITS;
            *count += 1;
            let book_id = book_id.to_string();
            ranked.push(((kind, past_lead, book, position), ShelfHit { book_id, hit }));
        }
    }
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.truncate(limit);
    // Shown book by book.
    ranked.sort_by_key(|((kind, _, book, position), _)| (*kind, *book, *position));
    ranked.into_iter().map(|(_, hit)| hit).collect()
}

#[cfg(test)]
#[path = "book_text_shelf_tests.rs"]
mod tests;
