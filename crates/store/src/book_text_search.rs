//! Search of a book's published chapters, the native twin of
//! `packages/core/src/text-search.ts`: the same queries find the same hits,
//! in the same order, with the same UTF-16 offsets and snippets (the shared
//! cases in `packages/core/src/text-search-vectors.json` hold both to it).
//!
//! Each query's exact occurrences come first — at most three per chapter,
//! each found after the last — and a query with none anywhere falls back to
//! its tokens: a chapter holding all of them (half, from four tokens up)
//! yields one partial hit at the first token it holds. Hits in the same
//! 200-unit bucket of a chapter are one hit.
//!
//! The book is read once, chapter by chapter, matching every query and token
//! together; the hits are then replayed in the order the definition visits
//! them. Reading stops early once the first query alone fills the limit, as
//! nothing after it could reach the result.
use super::readable;
use crate::error::CommandError;
use aho_corasick::{AhoCorasick, MatchKind};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

const SNIPPET_RADIUS: usize = 160;
const MAX_HITS_PER_CHAPTER_PER_QUERY: usize = 3;
const DEDUPE_BUCKET_CHARS: u64 = 200;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub chapter_index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_title: Option<String>,
    pub snippet: String,
    pub offset: u64,
    #[serde(rename = "match")]
    pub kind: &'static str,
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

/// What one chapter holds for each needle: up to three successive exact
/// occurrences of a query, the first occurrence of a token. UTF-16 offsets.
#[derive(Default)]
struct Found {
    exact: HashMap<usize, Vec<(u64, String)>>,
    first: HashMap<usize, (u64, String)>,
}

/// Search a published generation's chapters up to `through` (inclusive).
pub fn search(
    conn: &Connection,
    generation: &str,
    queries: &[String],
    limit: usize,
    through: Option<u32>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<Hit>, CommandError> {
    readable(conn, generation)?;
    let queries = clean_queries(queries);
    if queries.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    // Needles: each distinct query and fallback token, matched together.
    let mut needles: Vec<String> = Vec::new();
    let mut needle_of: HashMap<String, usize> = HashMap::new();
    let mut needle = |text: &str| -> usize {
        if let Some(index) = needle_of.get(text) {
            return *index;
        }
        needles.push(text.to_string());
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
    let lengths: Vec<usize> = needles.iter().map(|needle| units(needle)).collect();
    let matcher = AhoCorasick::builder()
        .match_kind(MatchKind::Standard)
        .build(&needles)
        .map_err(|error| CommandError::internal(format!("search matcher: {error}")))?;

    let mut chapters: Vec<(u32, Option<String>, Found)> = Vec::new();
    let mut lead_buckets: HashSet<(u32, u64)> = HashSet::new();
    let mut meta = conn.prepare(
        "SELECT chapter_index, title, chars FROM chapters
         WHERE chapter_index <= ?1 ORDER BY chapter_index",
    )?;
    let mut parts = conn
        .prepare_cached("SELECT text FROM chapter_text WHERE chapter_index = ?1 ORDER BY part")?;
    let ceiling = through.map(i64::from).unwrap_or(i64::MAX);
    let mut rows = meta.query(params![ceiling])?;
    let mut text = String::new();
    while let Some(row) = rows.next()? {
        if cancelled() {
            return Err(CommandError::new(
                "library/cancelled",
                "Book text search was cancelled",
            ));
        }
        let index: u32 = row.get(0)?;
        let title: Option<String> = row.get(1)?;
        let length = row.get::<_, i64>(2)? as usize;
        text.clear();
        let mut part_rows = parts.query([index])?;
        while let Some(part) = part_rows.next()? {
            text.push_str(part.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?);
        }
        let chapter = Chapter {
            text: &text,
            length,
        };
        // Byte offsets per needle, in the definition's order of discovery.
        let mut exact: HashMap<usize, Vec<usize>> = HashMap::new();
        let mut next_from: HashMap<usize, usize> = HashMap::new();
        let mut first: HashMap<usize, usize> = HashMap::new();
        let wanted = exact_wanted.len() + first_wanted.len();
        let mut satisfied = 0usize;
        for found in matcher.find_overlapping_iter(chapter.text) {
            let id = found.pattern().as_usize();
            if exact_wanted.contains(&id) {
                let from = next_from.get(&id).copied().unwrap_or(0);
                let list = exact.entry(id).or_default();
                if list.len() < MAX_HITS_PER_CHAPTER_PER_QUERY && found.start() >= from {
                    list.push(found.start());
                    next_from.insert(id, found.end());
                    if list.len() == MAX_HITS_PER_CHAPTER_PER_QUERY {
                        satisfied += 1;
                    }
                }
            }
            if first_wanted.contains(&id) && !first.contains_key(&id) {
                first.insert(id, found.start());
                satisfied += 1;
            }
            if satisfied == wanted {
                break;
            }
        }
        if exact.is_empty() && first.is_empty() {
            continue;
        }
        // Offsets and snippets, converted together: (needle, byte, is a token's first).
        let mut entries: Vec<(usize, usize, bool)> = Vec::new();
        for (id, list) in &exact {
            entries.extend(list.iter().map(|byte| (*id, *byte, false)));
        }
        entries.extend(first.iter().map(|(id, byte)| (*id, *byte, true)));
        let mut ordered: Vec<usize> = entries.iter().map(|(_, byte, _)| *byte).collect();
        ordered.sort_unstable();
        ordered.dedup();
        let offsets: HashMap<usize, usize> = ordered
            .iter()
            .copied()
            .zip(chapter.utf16_of(&ordered))
            .collect();
        let around: Vec<(usize, usize)> = entries
            .iter()
            .map(|(id, byte, _)| (offsets[byte], lengths[*id]))
            .collect();
        let snippets = chapter.snippets(&around);
        let mut found = Found::default();
        for ((id, _, token), ((offset, _), snippet)) in
            entries.iter().zip(around.iter().zip(snippets))
        {
            if *token {
                found.first.insert(*id, (*offset as u64, snippet));
            } else {
                found
                    .exact
                    .entry(*id)
                    .or_default()
                    .push((*offset as u64, snippet));
            }
        }
        if let Some(hits) = found.exact.get(&query_needles[0]) {
            for (offset, _) in hits {
                lead_buckets.insert((index, offset / DEDUPE_BUCKET_CHARS));
            }
        }
        chapters.push((index, title, found));
        // The first query's exact hits come first; once they fill the limit
        // the result is decided.
        if lead_buckets.len() >= limit {
            break;
        }
    }

    // Replay in the definition's order, deduplicating as it does.
    let mut seen: HashSet<(u32, u64)> = HashSet::new();
    let mut exact_hits: Vec<Hit> = Vec::new();
    let mut partial_hits: Vec<Hit> = Vec::new();
    let push = |list: &mut Vec<Hit>, seen: &mut HashSet<(u32, u64)>, hit: Hit| {
        if seen.insert((hit.chapter_index, hit.offset / DEDUPE_BUCKET_CHARS)) {
            list.push(hit);
        }
    };
    for (position, query_needle) in query_needles.iter().enumerate() {
        let mut query_has_exact = false;
        for (index, title, found) in &chapters {
            for (offset, snippet) in found.exact.get(query_needle).into_iter().flatten() {
                query_has_exact = true;
                push(
                    &mut exact_hits,
                    &mut seen,
                    Hit {
                        chapter_index: *index,
                        chapter_title: title.clone(),
                        snippet: snippet.clone(),
                        offset: *offset,
                        kind: "exact",
                    },
                );
            }
        }
        if query_has_exact {
            continue;
        }
        let tokens = &token_needles[position];
        if tokens.len() < 2 {
            continue;
        }
        let required = if tokens.len() >= 4 {
            tokens.len().div_ceil(2)
        } else {
            tokens.len()
        };
        for (index, title, found) in &chapters {
            let present: Vec<&(u64, String)> = tokens
                .iter()
                .filter_map(|token| found.first.get(token))
                .collect();
            if present.len() < required {
                continue;
            }
            let (offset, snippet) = present[0];
            push(
                &mut partial_hits,
                &mut seen,
                Hit {
                    chapter_index: *index,
                    chapter_title: title.clone(),
                    snippet: snippet.clone(),
                    offset: *offset,
                    kind: "partial",
                },
            );
        }
    }
    exact_hits.extend(partial_hits);
    exact_hits.truncate(limit);
    Ok(exact_hits)
}
