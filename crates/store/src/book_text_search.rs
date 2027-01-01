//! Search of a book's published chapters, the native twin of
//! `packages/core/src/text-search.ts`: the same queries find the same hits,
//! in the same order, with the same UTF-16 offsets and snippets (the shared
//! cases in `packages/core/src/text-search-vectors.json` hold both to it).
//!
//! Letter case and curved quotation marks make no difference (`fold_printed`).
//! A query written with capitals asks for that first: where it stands as
//! written ("US") comes before where it does not ("us"), and otherwise
//! written it is no match inside a word ("AI" is not in "said").
//!
//! Each query's occurrences come first — at most three of either kind per
//! chapter, each found after the last — and a query with none anywhere falls
//! back to its tokens: a chapter holding all of them (half, from four tokens
//! up) yields one partial hit at the first token it holds. Hits in the same
//! 200-unit bucket of a chapter are one hit.
//!
//! The book is read once, chapter by chapter, matching every query and token
//! together; the hits are then replayed in the order the definition visits
//! them. Reading stops early once the first query, as it was asked for, fills
//! the limit, as nothing after it could reach the result.
use super::readable;
use super::scan::{
    available_workers, reader, workers_for, Cancelled, OpenReader, Scan, UNITS_PER_WORKER,
};
use crate::error::CommandError;
use crate::text_fold::{fold_printed, straighten, Folded};
use aho_corasick::{AhoCorasick, MatchKind};
use rusqlite::params;
use schemars::JsonSchema;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

const SNIPPET_RADIUS: usize = 160;
const MAX_HITS_PER_CHAPTER_PER_QUERY: usize = 3;
const DEDUPE_BUCKET_CHARS: u64 = 200;

#[derive(Serialize, Debug, Clone, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub chapter_index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_title: Option<String>,
    pub snippet: String,
    pub offset: u64,
    #[serde(rename = "match")]
    pub kind: &'static str,
    /// An exact hit as the query asked for it, which the shelf's search puts
    /// first too: written the same, or the query has no capitals.
    #[serde(skip)]
    pub as_asked: bool,
}

/// JavaScript's `\s`, which is also what `String.prototype.trim` removes.
pub fn js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

fn units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// Token separators: whitespace and the punctuation `tokenize` splits on.
fn separator(c: char) -> bool {
    js_space(c) || ",.。，！？!?；;：:、\"'“”‘’()（）《》〈〉【】[]-—…·".contains(c)
}

/// The query's tokens, as `tokenize` in text-search.ts: split on separators,
/// fragments shorter than two UTF-16 units dropped.
pub fn tokenize(query: &str) -> Vec<String> {
    query
        .split(separator)
        .map(js_trim)
        .filter(|token| units(token) >= 2)
        .map(str::to_string)
        .collect()
}

/// The queries `searchChapters` searches: trimmed, non-empty, first of each.
pub fn clean_queries(queries: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    queries
        .iter()
        .map(|query| js_trim(query).to_string())
        .filter(|query| !query.is_empty() && seen.insert(query.clone()))
        .collect()
}

/// One chapter's text, with conversions between its byte and UTF-16 offsets.
struct Chapter<'a> {
    text: &'a str,
    length: usize,
}

impl Chapter<'_> {
    /// UTF-16 offsets of ascending byte offsets (char boundaries).
    fn utf16_of(&self, bytes: &[usize]) -> Vec<usize> {
        let mut out = Vec::with_capacity(bytes.len());
        let (mut byte, mut unit) = (0usize, 0usize);
        let mut chars = self.text.char_indices();
        for target in bytes {
            while byte < *target {
                let Some((at, c)) = chars.next() else { break };
                byte = at + c.len_utf8();
                unit += c.len_utf16();
            }
            out.push(unit);
        }
        out
    }

    /// Byte offsets of ascending UTF-16 offsets. An offset inside a surrogate
    /// pair moves to the pair's start (`down`) or end (`!down`).
    fn bytes_of(&self, offsets: &[(usize, bool)]) -> Vec<usize> {
        let mut out = Vec::with_capacity(offsets.len());
        let (mut byte, mut unit) = (0usize, 0usize);
        let mut chars = self.text.char_indices().peekable();
        for (target, down) in offsets {
            while unit < *target {
                let Some(&(at, c)) = chars.peek() else { break };
                if unit + c.len_utf16() > *target && *down {
                    break;
                }
                chars.next();
                byte = at + c.len_utf8();
                unit += c.len_utf16();
            }
            out.push(byte);
        }
        out
    }

    /// `snippetAround`: the match with `SNIPPET_RADIUS` units on each side,
    /// marked where it was cut, never splitting a character.
    fn snippets(&self, around: &[(usize, usize)]) -> Vec<String> {
        // Bounds in UTF-16 units, then as bytes in one ascending pass.
        let mut bounds: Vec<(usize, bool, usize)> = Vec::with_capacity(around.len() * 2);
        for (index, (offset, length)) in around.iter().enumerate() {
            bounds.push((offset.saturating_sub(SNIPPET_RADIUS), true, index * 2));
            bounds.push((
                (offset + length + SNIPPET_RADIUS).min(self.length),
                false,
                index * 2 + 1,
            ));
        }
        bounds.sort_unstable_by_key(|(unit, down, _)| (*unit, !*down));
        let bytes = self.bytes_of(
            &bounds
                .iter()
                .map(|(unit, down, _)| (*unit, *down))
                .collect::<Vec<_>>(),
        );
        let mut at = vec![0usize; bounds.len()];
        for ((_, _, slot), byte) in bounds.iter().zip(bytes) {
            at[*slot] = byte;
        }
        (0..around.len())
            .map(|index| {
                let (start, end) = (at[index * 2], at[index * 2 + 1]);
                format!(
                    "{}{}{}",
                    if start > 0 { "…" } else { "" },
                    &self.text[start..end],
                    if end < self.text.len() { "…" } else { "" }
                )
            })
            .collect()
    }
}

/// A query, or a token of one, and how it is looked for.
struct Needle {
    /// With its quotation marks straight.
    written: String,
    folded: String,
    /// Written with capitals, it asks for that first.
    capitals: bool,
    /// In UTF-16 units.
    length: usize,
}

impl Needle {
    fn new(written: &str) -> Self {
        Self {
            written: written.chars().map(straighten).collect(),
            folded: written.chars().map(fold_printed).collect(),
            capitals: written.chars().any(|c| !c.to_lowercase().eq([c])),
            length: units(written),
        }
    }

    /// Whether the text from byte `start` to `end`, where this needle was
    /// found folded, is a match, and if so whether as it was asked for.
    fn judge(&self, text: &str, start: usize, end: usize) -> Option<bool> {
        let as_written = text[start..end]
            .chars()
            .map(straighten)
            .eq(self.written.chars());
        (as_written || !inside_word(text, start)).then_some(as_written || !self.capitals)
    }
}

/// Whether a word goes on at byte `at`: letters on both sides, and no new
/// capital as in "CodeSmell".
fn inside_word(text: &str, at: usize) -> bool {
    let (Some(before), Some(here)) = (text[..at].chars().next_back(), text[at..].chars().next())
    else {
        return false;
    };
    (before.is_lowercase() || before.is_uppercase())
        && (here.is_lowercase() || (here.is_uppercase() && !before.is_lowercase()))
}

/// Successive occurrences of a query in a chapter, each after the last, as
/// many as a chapter shows.
#[derive(Default)]
struct Places {
    starts: Vec<usize>,
    next_from: usize,
}

impl Places {
    fn full(&self) -> bool {
        self.starts.len() == MAX_HITS_PER_CHAPTER_PER_QUERY
    }

    /// Take an occurrence; true when it is the last one wanted.
    fn take(&mut self, start: usize, end: usize) -> bool {
        if self.full() || start < self.next_from {
            return false;
        }
        self.starts.push(start);
        self.next_from = end;
        self.full()
    }
}

/// What a needle was found as in a chapter.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Role {
    /// A query's occurrences as it was asked for.
    Asked,
    /// A query's occurrences otherwise written.
    Otherwise,
    /// A token's first occurrence.
    Token,
}

/// What one chapter holds of each needle in each role, with the words around
/// it. UTF-16 offsets, in the order of the text.
type Found = HashMap<(usize, Role), Vec<(u64, String)>>;

/// The needles of a search, matched together in one pass over each chapter.
struct Plan {
    needles: Vec<Needle>,
    query_needles: Vec<usize>,
    token_needles: Vec<Vec<usize>>,
    exact_wanted: HashSet<usize>,
    first_wanted: HashSet<usize>,
    matcher: AhoCorasick,
}

impl Plan {
    fn new(queries: &[String]) -> Result<Self, CommandError> {
        // Needles: each distinct query and fallback token, matched together.
        let mut needles: Vec<Needle> = Vec::new();
        let mut needle_of: HashMap<String, usize> = HashMap::new();
        let mut needle = |text: &str| -> usize {
            if let Some(index) = needle_of.get(text) {
                return *index;
            }
            needles.push(Needle::new(text));
            needle_of.insert(text.to_string(), needles.len() - 1);
            needles.len() - 1
        };
        let query_needles: Vec<usize> = queries.iter().map(|query| needle(query)).collect();
        let token_needles: Vec<Vec<usize>> = queries
            .iter()
            .map(|query| {
                let tokens = tokenize(query);
                if tokens.len() < 2 {
                    Vec::new()
                } else {
                    tokens.iter().map(|token| needle(token)).collect()
                }
            })
            .collect();
        let exact_wanted: HashSet<usize> = query_needles.iter().copied().collect();
        let first_wanted: HashSet<usize> = token_needles.iter().flatten().copied().collect();
        let matcher = AhoCorasick::builder()
            .match_kind(MatchKind::Standard)
            .build(needles.iter().map(|needle| &needle.folded))
            .map_err(|error| CommandError::internal(format!("search matcher: {error}")))?;
        Ok(Self {
            needles,
            query_needles,
            token_needles,
            exact_wanted,
            first_wanted,
            matcher,
        })
    }

    /// What a chapter holds, or nothing when no needle is in it.
    fn scan(&self, chapter: &Chapter) -> Option<Found> {
        debug_assert!(!self.needles.is_empty());
        let folded = Folded::new(chapter.text);
        // Byte offsets per needle, in the definition's order of discovery.
        let mut exact: HashMap<(usize, Role), Places> = HashMap::new();
        let mut first: HashMap<usize, usize> = HashMap::new();
        let mut wanting = self.first_wanted.len();
        for id in &self.exact_wanted {
            wanting += 1 + usize::from(self.needles[*id].capitals);
        }
        for found in self.matcher.find_overlapping_iter(&folded.text) {
            let id = found.pattern().as_usize();
            let (start, end) = (folded.original(found.start()), folded.original(found.end()));
            let Some(as_asked) = self.needles[id].judge(chapter.text, start, end) else {
                continue;
            };
            if self.exact_wanted.contains(&id) {
                let role = if as_asked {
                    Role::Asked
                } else {
                    Role::Otherwise
                };
                if exact.entry((id, role)).or_default().take(start, end) {
                    wanting -= 1;
                }
            }
            if self.first_wanted.contains(&id) && !first.contains_key(&id) {
                first.insert(id, start);
                wanting -= 1;
            }
            if wanting == 0 {
                break;
            }
        }
        if exact.is_empty() && first.is_empty() {
            return None;
        }
        // Offsets and snippets, converted together.
        let mut entries: Vec<((usize, Role), usize)> = Vec::new();
        for (place, places) in &exact {
            entries.extend(places.starts.iter().map(|byte| (*place, *byte)));
        }
        entries.extend(first.iter().map(|(id, byte)| ((*id, Role::Token), *byte)));
        let mut ordered: Vec<usize> = entries.iter().map(|(_, byte)| *byte).collect();
        ordered.sort_unstable();
        ordered.dedup();
        let offsets: HashMap<usize, usize> = ordered
            .iter()
            .copied()
            .zip(chapter.utf16_of(&ordered))
            .collect();
        let around: Vec<(usize, usize)> = entries
            .iter()
            .map(|((id, _), byte)| (offsets[byte], self.needles[*id].length))
            .collect();
        let snippets = chapter.snippets(&around);
        let mut found = Found::default();
        for ((place, _), ((offset, _), snippet)) in entries.iter().zip(around.iter().zip(snippets))
        {
            found
                .entry(*place)
                .or_default()
                .push((*offset as u64, snippet));
        }
        Some(found)
    }

    /// The dedupe buckets of the first query's hits, as it was asked for, in a chapter.
    fn lead_buckets<'a>(
        &'a self,
        index: u32,
        found: &'a Found,
    ) -> impl Iterator<Item = (u32, u64)> + 'a {
        found
            .get(&(self.query_needles[0], Role::Asked))
            .into_iter()
            .flatten()
            .map(move |(offset, _)| (index, offset / DEDUPE_BUCKET_CHARS))
    }
}

/// A chapter the search lists: its index, title and length in UTF-16 units.
type Listed = (u32, Option<String>, usize);

const CHAPTER_PARTS: &str = "SELECT text FROM chapter_text WHERE chapter_index = ?1 ORDER BY part";

/// Search a published generation's chapters up to `through` (inclusive).
/// A long book is read by several read-only connections at once, each on its
/// own thread, and the hits are what reading it chapter by chapter would find.
pub fn search(
    open_reader: OpenReader,
    generation: &str,
    queries: &[String],
    limit: usize,
    through: Option<u32>,
    cancelled: Cancelled,
) -> Result<Vec<Hit>, CommandError> {
    search_with(
        open_reader,
        generation,
        queries,
        limit,
        through,
        cancelled,
        available_workers(),
        UNITS_PER_WORKER,
    )
}

/// `search` with its worker count and the book length each worker takes
/// fixed by the caller, so tests can hold the parallel scan to the ordered one.
#[allow(clippy::too_many_arguments)]
pub(super) fn search_with(
    open_reader: OpenReader,
    generation: &str,
    queries: &[String],
    limit: usize,
    through: Option<u32>,
    cancelled: Cancelled,
    workers: usize,
    units_per_worker: usize,
) -> Result<Vec<Hit>, CommandError> {
    let conn = reader(open_reader, readable, generation)?;
    let queries = clean_queries(queries);
    if queries.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let plan = Plan::new(&queries)?;
    let ceiling = through.map(i64::from).unwrap_or(i64::MAX);
    let listed: Vec<Listed> = conn
        .prepare(
            "SELECT chapter_index, title, chars FROM chapters
             WHERE chapter_index <= ?1 ORDER BY chapter_index",
        )?
        .query_map(params![ceiling], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, i64>(2)? as usize))
        })?
        .collect::<Result<_, _>>()?;
    let units: usize = listed.iter().map(|(_, _, length)| length).sum();
    let keys: Vec<u32> = listed.iter().map(|(index, _, _)| *index).collect();
    let scan = Scan {
        open_reader,
        check: readable,
        generation,
        parts: CHAPTER_PARTS,
        keys: &keys,
        workers: workers_for(workers, units, units_per_worker, listed.len()),
        cancelled,
    };
    // The chapters holding a needle, up to the one whose first-query hits
    // fill the limit: nothing after it could reach the result.
    let mut chapters: Vec<(u32, Option<String>, Found)> = Vec::new();
    let mut lead_buckets: HashSet<(u32, u64)> = HashSet::new();
    scan.run(
        conn,
        &|position, text| {
            plan.scan(&Chapter {
                text,
                length: listed[position].2,
            })
        },
        &mut |position, found| {
            let Some(found) = found else { return true };
            let (index, title, _) = &listed[position];
            lead_buckets.extend(plan.lead_buckets(*index, &found));
            chapters.push((*index, title.clone(), found));
            lead_buckets.len() < limit
        },
    )?;
    Ok(replay(&plan, &chapters, limit))
}

/// The hits, in the definition's order, deduplicated as it does.
fn replay(plan: &Plan, chapters: &[(u32, Option<String>, Found)], limit: usize) -> Vec<Hit> {
    let mut seen: HashSet<(u32, u64)> = HashSet::new();
    // Exact as asked for, exact otherwise written, partial.
    let (mut asked, mut otherwise, mut partial) = (Vec::new(), Vec::new(), Vec::new());
    let mut push = |list: &mut Vec<Hit>,
                    (index, title, _): &(u32, Option<String>, Found),
                    (offset, snippet): &(u64, String),
                    role: Role| {
        if seen.insert((*index, offset / DEDUPE_BUCKET_CHARS)) {
            list.push(Hit {
                chapter_index: *index,
                chapter_title: title.clone(),
                snippet: snippet.clone(),
                offset: *offset,
                kind: if role == Role::Token {
                    "partial"
                } else {
                    "exact"
                },
                as_asked: role == Role::Asked,
            });
        }
    };
    for (query_needle, tokens) in plan.query_needles.iter().zip(&plan.token_needles) {
        let mut query_has_exact = false;
        for (role, list) in [(Role::Asked, &mut asked), (Role::Otherwise, &mut otherwise)] {
            for chapter in chapters {
                for place in chapter.2.get(&(*query_needle, role)).into_iter().flatten() {
                    query_has_exact = true;
                    push(list, chapter, place, role);
                }
            }
        }
        if query_has_exact || tokens.len() < 2 {
            continue;
        }
        let required = if tokens.len() >= 4 {
            tokens.len().div_ceil(2)
        } else {
            tokens.len()
        };
        for chapter in chapters {
            let present: Vec<&(u64, String)> = tokens
                .iter()
                .filter_map(|token| chapter.2.get(&(*token, Role::Token))?.first())
                .collect();
            if present.len() >= required {
                push(&mut partial, chapter, present[0], Role::Token);
            }
        }
    }
    asked.append(&mut otherwise);
    asked.append(&mut partial);
    asked.truncate(limit);
    asked
}
