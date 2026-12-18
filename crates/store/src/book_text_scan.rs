//! Reading many stored texts of one book file in order, on several threads.
//!
//! A scan of a whole book (a search of its chapters, the prefilter of its
//! sections) reads every text once and does a little work on each. On a long
//! book reading dominates, so several read-only connections read at once;
//! what each text yields is handed back in the texts' order, and the consumer
//! can stop the scan at any text, as if it had read them one by one.
use crate::error::CommandError;
use rusqlite::Connection;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;

/// Opens a read-only connection to the book's file.
pub(super) type OpenReader<'a> = &'a (dyn Fn() -> Result<Connection, CommandError> + Sync);
/// Whether the caller gave up on the scan.
pub(super) type Cancelled<'a> = &'a (dyn Fn() -> bool + Sync);
/// The check that a connection reads the generation the scan names.
pub(super) type Check = fn(&Connection, &str) -> Result<(), CommandError>;

/// Text at least this long (UTF-16 units) is read by several workers.
pub(super) const UNITS_PER_WORKER: usize = 8 << 20;
/// Workers at most. Reading the file bounds a scan, not the work on each
/// text: on a billion-character book four readers took a whole-book scan
/// from 8.5 s to 4.4 s, and eight were no faster.
const MAX_WORKERS: usize = 4;

/// The workers this machine gives a scan.
pub(super) fn available_workers() -> usize {
    std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .min(MAX_WORKERS)
}

/// The workers a scan of `texts` texts, `units` long in all, is worth.
pub(super) fn workers_for(
    workers: usize,
    units: usize,
    units_per_worker: usize,
    texts: usize,
) -> usize {
    workers
        .min(units.div_ceil(units_per_worker.max(1)))
        .min(texts)
        .max(1)
}

pub(super) fn cancelled_error() -> CommandError {
    CommandError::new("library/cancelled", "Book text search was cancelled")
}

/// A read-only connection to the book's file holding one snapshot of it,
/// checked to hold the generation scanned.
pub(super) fn reader(
    open_reader: OpenReader,
    check: Check,
    generation: &str,
) -> Result<Connection, CommandError> {
    let conn = open_reader()?;
    // The snapshot starts at the first read and lasts until the connection
    // goes: every text it reads is of the generation checked here.
    conn.execute_batch("BEGIN")?;
    check(&conn, generation)?;
    Ok(conn)
}

/// One text, read into `text` from its parts.
fn read_text(
    parts: &mut rusqlite::CachedStatement<'_>,
    key: u32,
    text: &mut String,
) -> Result<(), CommandError> {
    text.clear();
    let mut rows = parts.query([key])?;
    while let Some(part) = rows.next()? {
        text.push_str(part.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?);
    }
    Ok(())
}

/// What a scan reads: the texts `keys` name, each read with `parts` (a query
/// of one text's parts in order, its key as `?1`), on `workers` threads.
pub(super) struct Scan<'a> {
    pub open_reader: OpenReader<'a>,
    pub check: Check,
    pub generation: &'a str,
    pub parts: &'static str,
    pub keys: &'a [u32],
    pub workers: usize,
    pub cancelled: Cancelled<'a>,
}

impl Scan<'_> {
    /// Give each text to `work` (with its position in `keys`) and what it
    /// yields to `consume`, in order, until `consume` returns false or the
    /// texts run out. `conn` is a reader the caller already opened: a scan on
    /// one worker reads with it. With several, workers take texts in order and
    /// their results are put back in order; what they read past the text the
    /// consumer stopped at is dropped, errors included.
    pub fn run<T: Send>(
        &self,
        conn: Connection,
        work: &(dyn Fn(usize, &str) -> T + Sync),
        consume: &mut dyn FnMut(usize, T) -> bool,
    ) -> Result<(), CommandError> {
        if self.workers <= 1 || self.keys.len() <= 1 {
            let mut parts = conn.prepare_cached(self.parts)?;
            let mut text = String::new();
            for (position, key) in self.keys.iter().enumerate() {
                if (self.cancelled)() {
                    return Err(cancelled_error());
                }
                read_text(&mut parts, *key, &mut text)?;
                if !consume(position, work(position, &text)) {
                    break;
                }
            }
            return Ok(());
        }
        drop(conn);
        self.run_in_parallel(work, consume)
    }

    fn run_in_parallel<T: Send>(
        &self,
        work: &(dyn Fn(usize, &str) -> T + Sync),
        consume: &mut dyn FnMut(usize, T) -> bool,
    ) -> Result<(), CommandError> {
        let next = AtomicUsize::new(0);
        let stop = AtomicBool::new(false);
        let (sender, receiver) = mpsc::channel::<(usize, Result<T, CommandError>)>();
        // A worker that cannot start fails the scan wherever it would have read.
        let (start_failed, start_failures) = mpsc::channel::<CommandError>();
        std::thread::scope(|scope| {
            for _ in 0..self.workers.min(self.keys.len()) {
                let sender = sender.clone();
                let start_failed = start_failed.clone();
                let (next, stop) = (&next, &stop);
                scope.spawn(move || {
                    let fail = |error: CommandError| {
                        stop.store(true, Ordering::Relaxed);
                        let _ = start_failed.send(error);
                    };
                    let conn = match reader(self.open_reader, self.check, self.generation) {
                        Ok(conn) => conn,
                        Err(error) => return fail(error),
                    };
                    let mut parts = match conn.prepare_cached(self.parts) {
                        Ok(parts) => parts,
                        Err(error) => return fail(error.into()),
                    };
                    let mut text = String::new();
                    while !stop.load(Ordering::Relaxed) {
                        let position = next.fetch_add(1, Ordering::Relaxed);
                        let Some(key) = self.keys.get(position) else {
                            break;
                        };
                        let result = if (self.cancelled)() {
                            Err(cancelled_error())
                        } else {
                            read_text(&mut parts, *key, &mut text).map(|()| work(position, &text))
                        };
                        let failed = result.is_err();
                        if sender.send((position, result)).is_err() || failed {
                            break;
                        }
                    }
                });
            }
            drop((sender, start_failed));
            let mut pending: BTreeMap<usize, Result<T, CommandError>> = BTreeMap::new();
            let mut at = 0usize;
            let finish = |result| {
                stop.store(true, Ordering::Relaxed);
                result
            };
            for (position, result) in &receiver {
                pending.insert(position, result);
                while let Some(result) = pending.remove(&at) {
                    let position = at;
                    at += 1;
                    match result {
                        Err(error) => return finish(Err(error)),
                        Ok(found) => {
                            if !consume(position, found) {
                                return finish(Ok(()));
                            }
                        }
                    }
                }
            }
            // Every worker is done. One that could not start left texts unread.
            if let Ok(error) = start_failures.try_recv() {
                return Err(error);
            }
            if at < self.keys.len() {
                return Err(CommandError::internal("book text scan left texts unread"));
            }
            Ok(())
        })
    }
}
