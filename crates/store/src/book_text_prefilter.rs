//! The sections an in-book search can skip. The reader's search parses each
//! section and folds its text before matching (`searchContentSection` in
//! foliate-js), which on a book of tens of thousands of sections takes
//! minutes for a rare word. Extraction stores each section's text folded the
//! same way (`piece_folds`, `piece_fold_text`); a section whose folded text
//! lacks the folded query cannot hold a hit, so only the others are searched.
//!
//! A section is a candidate unless its stored fold, in the locale the query
//! was folded for, lacks the query: a section without a fold (not extracted
//! yet, failed, or outside the extracted sections) or folded in a locale the
//! caller did not fold the query for is always searched.
use super::current;
use super::scan::{
    available_workers, reader, workers_for, Cancelled, OpenReader, Scan, UNITS_PER_WORKER,
};
use crate::error::CommandError;
use memchr::memmem::Finder;
use rusqlite::{params, Connection};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// The query folded in one locale.
#[derive(Deserialize, Debug, Clone, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Needle {
    pub locale: String,
    pub text: String,
}

/// The candidates from a section on: in order, up to the number asked for.
/// Every section in scope before `through` that is not listed cannot match.
#[derive(Serialize, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Candidates {
    pub sections: Vec<u32>,
    pub through: u32,
    /// Whether a section skipped before `through` holds text, as the reader's
    /// search would have reported had it searched it.
    pub text_seen: bool,
}

/// The locales the stored folds were made in.
pub fn fold_locales(conn: &Connection, generation: &str) -> Result<Vec<String>, CommandError> {
    current(conn, generation)?;
    Ok(conn
        .prepare("SELECT DISTINCT locale FROM piece_folds ORDER BY locale")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?)
}

const FOLD_PARTS: &str = "SELECT text FROM piece_fold_text WHERE section_index = ?1 ORDER BY part";

/// What becomes of one section.
enum Fate {
    Candidate,
    /// Skipped; whether it holds text.
    Skipped(bool),
    /// Its fold must be read; whether it holds text.
    Read(bool),
}

/// Sections settled in order, into candidates and skipped sections.
struct Settled<'a> {
    fates: &'a [(u32, Fate)],
    at: usize,
    want: usize,
}

impl Settled<'_> {
    /// Settle one section; true once enough candidates are found.
    fn settle(&mut self, out: &mut Candidates, candidate: bool, has_text: bool) -> bool {
        let index = self.fates[self.at].0;
        self.at += 1;
        if !candidate {
            out.text_seen |= has_text;
            return false;
        }
        out.sections.push(index);
        if out.sections.len() < self.want {
            return false;
        }
        out.through = index + 1;
        true
    }

    /// Settle the sections decided without a read, up to the next read.
    fn decided(&mut self, out: &mut Candidates) -> bool {
        while let Some((_, fate)) = self.fates.get(self.at) {
            let done = match fate {
                Fate::Candidate => self.settle(out, true, false),
                Fate::Skipped(has_text) => self.settle(out, false, *has_text),
                Fate::Read(_) => return false,
            };
            if done {
                return true;
            }
        }
        false
    }

    /// Settle the next section, the read one, by whether its fold matched.
    fn read(&mut self, out: &mut Candidates, matched: bool) -> bool {
        // Reads come back in order, each after the sections before it, so the
        // next section is the one read; were it not, searching it is safe.
        match self.fates.get(self.at) {
            Some((_, Fate::Read(has_text))) => {
                let has_text = *has_text;
                self.settle(out, matched, has_text)
            }
            Some(_) => self.settle(out, true, false),
            None => false,
        }
    }
}

/// The next `want` candidates among the sections from `from` on, within
/// `scope` (ascending `[start, end)` ranges of section indices; all sections
/// when none) of the generation's current run, finalized or not.
pub fn candidates(
    open_reader: OpenReader,
    generation: &str,
    needles: &[Needle],
    scope: Option<&[[u32; 2]]>,
    from: u32,
    want: usize,
    cancelled: Cancelled,
) -> Result<Candidates, CommandError> {
    candidates_with(
        open_reader,
        generation,
        needles,
        scope,
        from,
        want,
        cancelled,
        available_workers(),
        UNITS_PER_WORKER,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn candidates_with(
    open_reader: OpenReader,
    generation: &str,
    needles: &[Needle],
    scope: Option<&[[u32; 2]]>,
    from: u32,
    want: usize,
    cancelled: Cancelled,
    workers: usize,
    units_per_worker: usize,
) -> Result<Candidates, CommandError> {
    let invalid = |message: &str| CommandError::new("library/invalid-input", message.to_string());
    let conn = reader(open_reader, current, generation)?;
    let section_count: u32 =
        conn.query_row("SELECT section_count FROM run WHERE id = 1", [], |row| {
            row.get(0)
        })?;
    if want == 0 {
        return Err(invalid("A prefilter must ask for at least one section"));
    }
    if let Some(scope) = scope {
        let ordered = scope
            .iter()
            .all(|[start, end]| start < end && *end <= section_count)
            && scope.windows(2).all(|pair| pair[0][1] <= pair[1][0]);
        if !ordered {
            return Err(invalid(
                "A prefilter scope must be ascending ranges of sections",
            ));
        }
    }
    let mut finders: HashMap<&str, Finder> = HashMap::new();
    let mut lengths: HashMap<&str, u64> = HashMap::new();
    for needle in needles {
        if needle.text.is_empty() || finders.contains_key(needle.locale.as_str()) {
            return Err(invalid("A prefilter needs one non-empty needle per locale"));
        }
        finders.insert(&needle.locale, Finder::new(needle.text.as_bytes()));
        lengths.insert(&needle.locale, needle.text.encode_utf16().count() as u64);
    }
    let in_scope = |index: u32| match scope {
        None => true,
        Some(scope) => {
            let at = scope.partition_point(|[_, end]| *end <= index);
            scope.get(at).is_some_and(|[start, _]| *start <= index)
        }
    };

    // What becomes of each section in scope, in order; the folds to read.
    let mut stored = conn.prepare(
        "SELECT section_index, locale, units, has_text FROM piece_folds
         WHERE section_index >= ?1 ORDER BY section_index",
    )?;
    let mut rows = stored.query(params![from])?;
    let mut next_row: Option<(u32, String, u64, bool)> = None;
    let mut fates: Vec<(u32, Fate)> = Vec::new();
    let mut reads: Vec<(u32, String)> = Vec::new();
    let mut read_units = 0usize;
    for index in from..section_count {
        if cancelled() {
            return Err(super::scan::cancelled_error());
        }
        while next_row.as_ref().is_none_or(|row| row.0 < index) {
            match rows.next()? {
                Some(row) => {
                    next_row = Some((
                        row.get(0)?,
                        row.get(1)?,
                        row.get::<_, i64>(2)? as u64,
                        row.get(3)?,
                    ))
                }
                None => {
                    next_row = None;
                    break;
                }
            }
        }
        if !in_scope(index) {
            continue;
        }
        let fate = match &next_row {
            Some((row_index, locale, units, has_text)) if *row_index == index => {
                match lengths.get(locale.as_str()) {
                    None => Fate::Candidate,
                    Some(length) if units < length => Fate::Skipped(*has_text),
                    Some(_) => {
                        reads.push((index, locale.clone()));
                        read_units += *units as usize;
                        Fate::Read(*has_text)
                    }
                }
            }
            _ => Fate::Candidate,
        };
        fates.push((index, fate));
    }
    drop(rows);
    drop(stored);

    let mut out = Candidates {
        sections: Vec::new(),
        through: section_count,
        text_seen: false,
    };
    let mut settled = Settled {
        fates: &fates,
        at: 0,
        want,
    };
    if settled.decided(&mut out) || reads.is_empty() {
        return Ok(out);
    }
    let keys: Vec<u32> = reads.iter().map(|(index, _)| *index).collect();
    let scan = Scan {
        open_reader,
        check: current,
        generation,
        parts: FOLD_PARTS,
        keys: &keys,
        workers: workers_for(workers, read_units, units_per_worker, keys.len()),
        cancelled,
    };
    scan.run(
        conn,
        &|position, text| {
            finders[reads[position].1.as_str()]
                .find(text.as_bytes())
                .is_some()
        },
        &mut |_, matched| !settled.read(&mut out, matched) && !settled.decided(&mut out),
    )?;
    Ok(out)
}
