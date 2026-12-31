//! Model-based sync tests: random devices, commands and delivery schedules.
//!
//! The fixed sync tests in this directory each prove one interleaving. This
//! harness generates them: 2–4 devices, each with its own store, run random
//! sequences of the domain commands the app issues — through the same native
//! entry points (`commit_events`, the conditional annotation and memory
//! commits, the reading-session flush, the duplicate merge, the preference
//! KV write) — while a simulated relay and a second, order-free transport move
//! their events around on random schedules: partial pushes, lost acks,
//! small pages, crashes between applying a page and committing its cursor,
//! duplicated and reordered delivery, devices offline for long stretches,
//! skewed and corrected clocks, projection rebuilds, local checkpoints, a
//! published checkpoint a reinstalled device bootstraps from, and a device
//! wiped and restored from a full backup.
//!
//! The oracle is the engine's documented semantics, not a second engine:
//!
//!   - after every step, a device's incrementally maintained projections
//!     equal a replay of its own log (`replay_into`), unless the store says
//!     they are knowingly stale (`projections_stale`, a log still
//!     backfilling);
//!   - once every device holds every event: all projections are identical
//!     (convergence); the same events applied to a fresh store in any order
//!     and batching give the same projections (order independence);
//!     delivering them all again changes nothing (idempotence); and no event
//!     is lost or resurrected — what the log removed last stays removed,
//!     nothing hangs off a removed book or collection, the last observed
//!     reading position and the last written preference win, and no valid
//!     event is left dormant;
//!   - after every step, a device's own local layer survives whatever
//!     replaced its projections (`local_layer.rs`): a message it saved shows
//!     the parts it saved for as long as the log keeps the message, no
//!     device shows another device's failed turn, and nothing stays held
//!     once the projections are settled.
//!
//! Compared state is `apply::DIFF_SPECS` (the event-derived columns and rows of
//! every projection `apply.rs` owns) plus `dormant_events`. Excluded by the
//! documented retention rules (docs/architecture/data-model.md), because no
//! event describes them and they legitimately differ per device: the
//! `DIFF_SPECS` local columns and rows (chat presentation `parts_json`,
//! `error`, `error_code`, `seq`; error stubs; `ai_conversations.updated_at`;
//! checked per device by the oracle above instead),
//! and every device-local table — `app_kv`, `local_device`, the blob registry
//! and its sync state, the event outbox and cursors, pending reading
//! sessions, checkpoints. Reading time on a removed book is kept on purpose
//! (`book.removed` leaves the totals for the reading statistics), so the
//! no-orphan check leaves `reading_time_*` out.
//!
//! `PROPTEST_CASES` sets how many random scenarios run (default below);
//! `PROPTEST_RNG_SEED` fixes the seed; `SYNC_MODEL_MAX_OPS` lengthens them.
//! See docs/development/testing.md.
use super::plugin_docs_sync::{set_synced_collections, SyncedChange, SyncedWrite};
use super::*;
use proptest::prelude::*;
use proptest::test_runner::{Config, FileFailurePersistence, TestCaseError, TestError, TestRunner};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

/// Scenarios per `cargo test` run when `PROPTEST_CASES` is unset.
const DEFAULT_CASES: u32 = 24;
/// Steps per scenario when `SYNC_MODEL_MAX_OPS` is unset.
const DEFAULT_MAX_OPS: usize = 70;
const DRIFT: i64 = dormant::MAX_CLOCK_DRIFT_MS;
/// 2026-01-01T00:00:00Z: the world clock's origin.
const START: i64 = 1_767_225_600_000;

const TITLES: &[&str] = &["Dune", "沙丘", "Solaris", "Kindred", "The Dispossessed"];
const AUTHORS: &[&str] = &["Herbert", "Lem", "Butler", "Le Guin"];
const TAGS: &[&str] = &[
    "sci-fi", "History", "history", "poetry", "to  read", "Classics",
];
const NAMES: &[&str] = &["Shelf", "科幻", "Later", "Favourites"];
const COLORS: &[&str] = &["yellow", "green", "blue", "pink"];
const PREF_KEYS: &[&str] = &[
    "read-aware-reader-typography",
    "read-aware-highlight-palette",
];
const PLUGIN: &str = "dictionary";
const DOCUMENTS: &[&str] = &["ember", "rosebud", "余烬"];
const CONVERSATIONS: &[&str] = &["global-default", "thread-a"];
const TEXTS: &[&str] = &[
    "prefers hard sci-fi",
    "reads at night",
    "dislikes spoilers",
    "re-reading Dune",
];

/// Codes a command may legitimately answer with: the precondition the app
/// checks first no longer holds on this device (the row is gone, changed
/// since it was read, or a duplicate). Any other failure fails the scenario.
const REFUSALS: &[&str] = &[
    "annotations/not-found",
    "annotations/conflict",
    "memory/not-found",
    "memory/conflict",
    "memory/forgotten-suppressed",
    "library/book-not-found",
    "library/too-many-tags",
    "reader/stale-location",
    "reader/book-not-found",
    "library/restore-unavailable",
    "ui/superseded",
];

// ─── Scenario ────────────────────────────────────────────────────────────────

/// One generated run. `Debug` prints a literal the regression tests below
/// paste back in.
#[derive(Debug, Clone)]
struct Scenario {
    devices: usize,
    /// Each device's clock offset from world time, in minutes.
    skews: Vec<i16>,
    /// Drives the order-independence shuffles and gossip subsets.
    seed: u64,
    /// Books the first device imports and every device pulls before the
    /// steps: the shared library most edits start from.
    genesis: u8,
    ops: Vec<Op>,
}

#[derive(Debug, Clone)]
enum Op {
    /// World time moves on by this many seconds.
    Tick(u32),
    /// A device's clock is set to a new offset (minutes): it may step back.
    Skew(u8, i16),
    Offline(u8, bool),
    Cmd(u8, Cmd),
    /// Upload the files new imports wait for (`upload`), then push up to
    /// `limit` outbox events; `lose_ack` drops the relay's answer, so they
    /// stay owed and go again.
    Push {
        dev: u8,
        limit: u8,
        upload: bool,
        lose_ack: bool,
    },
    /// The engine's pull loop at `page` events per page; `crash` dies after
    /// applying the last page, before its cursor is committed, and reboots.
    Pull {
        dev: u8,
        page: u8,
        pages: u8,
        crash: bool,
    },
    /// An order-free transport: a random subset of `from`'s log reaches `to`
    /// shuffled, without relay positions, `dup` doubling some of it.
    Gossip {
        from: u8,
        to: u8,
        pick: u64,
        dup: bool,
    },
    Rebuild(u8),
    Checkpoint(u8),
    Publish(u8),
    Backup(u8),
    /// The device is wiped and set up again: optionally restored from a full
    /// backup, optionally bootstrapped from the published checkpoint.
    Reinstall {
        dev: u8,
        backup: Option<u8>,
        bootstrap: bool,
    },
    Backfill(u8, u8),
}

#[derive(Debug, Clone)]
enum Cmd {
    Import(Option<u8>),
    Edit {
        book: u8,
        title: u8,
        authors: bool,
        top: bool,
    },
    Star(u8, bool),
    Finish(u8, bool),
    Rate(u8, u8),
    Open(u8),
    Tags {
        book: u8,
        add: u8,
        remove: u8,
    },
    /// Forty tags at once from a numbered series: two devices tagging one
    /// book this way together pass the per-book limit.
    TagBurst {
        book: u8,
        series: u8,
    },
    RenameTag(u8, u8),
    RemoveTag(u8),
    RemoveBook(u8),
    /// The reader that still shows a book removed elsewhere keeps it.
    RestoreBook(u8),
    Merge(u8),
    CreateCollection(u8),
    RenameCollection(u8, u8),
    RemoveCollection(u8),
    AddToCollection(u8, u8),
    RemoveFromCollection(u8),
    Read {
        book: u8,
        at: u8,
        ms: u16,
        flush: bool,
    },
    FlushSessions,
    Highlight {
        book: u8,
        ranged: bool,
        color: u8,
    },
    Recolor(u8, u8),
    RemoveHighlight(u8),
    Note {
        book: u8,
        ranged: bool,
        body: u8,
    },
    EditNote(u8, u8),
    RemoveNote(u8),
    Bookmark(u8, u8),
    RenameBookmark(u8, u8),
    RemoveBookmark(u8),
    Preference(u8, u8),
    /// A plugin writes a document of a synced collection.
    Document(u8, u8),
    RemoveDocument(u8),
    /// An older version of the plugin runs, writes a document of this device
    /// some days ago, and the version that syncs the collection comes back.
    LocalDocument {
        document: u8,
        text: u8,
        days: u8,
    },
    Remember {
        book: Option<u8>,
        text: u8,
    },
    Revise(u8, u8),
    Forget(u8),
    Pin(u8, bool),
    Chat(u8, u8),
    ClearChat(u8),
    TitleChat(u8, u8),
}

// ─── Strategies ──────────────────────────────────────────────────────────────

fn cmd_strategy() -> impl Strategy<Value = Cmd> {
    let library = prop_oneof![
        8 => proptest::option::of(any::<u8>()).prop_map(Cmd::Import),
        2 => (any::<u8>(), any::<u8>(), any::<bool>(), any::<bool>())
            .prop_map(|(book, title, authors, top)| Cmd::Edit { book, title, authors, top }),
        1 => (any::<u8>(), any::<bool>()).prop_map(|(b, on)| Cmd::Star(b, on)),
        1 => (any::<u8>(), any::<bool>()).prop_map(|(b, on)| Cmd::Finish(b, on)),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(b, s)| Cmd::Rate(b, s)),
        1 => any::<u8>().prop_map(Cmd::Open),
        2 => (any::<u8>(), any::<u8>(), any::<u8>())
            .prop_map(|(book, add, remove)| Cmd::Tags { book, add, remove }),
        2 => (0u8..2, 0u8..4).prop_map(|(book, series)| Cmd::TagBurst { book, series }),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(f, t)| Cmd::RenameTag(f, t)),
        1 => any::<u8>().prop_map(Cmd::RemoveTag),
        2 => any::<u8>().prop_map(Cmd::RemoveBook),
        3 => any::<u8>().prop_map(Cmd::RestoreBook),
    ];
    let shelf = prop_oneof![
        2 => any::<u8>().prop_map(Cmd::Merge),
        2 => any::<u8>().prop_map(Cmd::CreateCollection),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(c, n)| Cmd::RenameCollection(c, n)),
        1 => any::<u8>().prop_map(Cmd::RemoveCollection),
        2 => (any::<u8>(), any::<u8>()).prop_map(|(b, c)| Cmd::AddToCollection(b, c)),
        1 => any::<u8>().prop_map(Cmd::RemoveFromCollection),
        4 => (any::<u8>(), any::<u8>(), 1u16..5000, any::<bool>())
            .prop_map(|(book, at, ms, flush)| Cmd::Read { book, at, ms, flush }),
        1 => Just(Cmd::FlushSessions),
    ];
    let notes = prop_oneof![
        3 => (any::<u8>(), any::<bool>(), any::<u8>())
            .prop_map(|(book, ranged, color)| Cmd::Highlight { book, ranged, color }),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(a, c)| Cmd::Recolor(a, c)),
        1 => any::<u8>().prop_map(Cmd::RemoveHighlight),
        2 => (any::<u8>(), any::<bool>(), any::<u8>())
            .prop_map(|(book, ranged, body)| Cmd::Note { book, ranged, body }),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(a, b)| Cmd::EditNote(a, b)),
        1 => any::<u8>().prop_map(Cmd::RemoveNote),
        2 => (any::<u8>(), any::<u8>()).prop_map(|(b, n)| Cmd::Bookmark(b, n)),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(b, n)| Cmd::RenameBookmark(b, n)),
        1 => any::<u8>().prop_map(Cmd::RemoveBookmark),
    ];
    let agent = prop_oneof![
        2 => (any::<u8>(), any::<u8>()).prop_map(|(k, v)| Cmd::Preference(k, v)),
        3 => (any::<u8>(), any::<u8>()).prop_map(|(d, t)| Cmd::Document(d, t)),
        1 => any::<u8>().prop_map(Cmd::RemoveDocument),
        1 => (any::<u8>(), any::<u8>(), 0u8..4)
            .prop_map(|(document, text, days)| Cmd::LocalDocument { document, text, days }),
        2 => (proptest::option::of(any::<u8>()), any::<u8>())
            .prop_map(|(book, text)| Cmd::Remember { book, text }),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(m, t)| Cmd::Revise(m, t)),
        1 => any::<u8>().prop_map(Cmd::Forget),
        1 => (any::<u8>(), any::<bool>()).prop_map(|(m, on)| Cmd::Pin(m, on)),
        2 => (any::<u8>(), any::<u8>()).prop_map(|(c, t)| Cmd::Chat(c, t)),
        1 => any::<u8>().prop_map(Cmd::ClearChat),
        1 => (any::<u8>(), any::<u8>()).prop_map(|(c, t)| Cmd::TitleChat(c, t)),
    ];
    prop_oneof![5 => library, 4 => shelf, 4 => notes, 2 => agent]
}

fn op_strategy() -> impl Strategy<Value = Op> {
    let sync = prop_oneof![
        6 => (any::<u8>(), 1u8..12, any::<bool>(), proptest::bool::weighted(0.1))
            .prop_map(|(dev, limit, upload, lose_ack)| Op::Push { dev, limit, upload, lose_ack }),
        6 => (any::<u8>(), 1u8..8, 1u8..6, proptest::bool::weighted(0.1))
            .prop_map(|(dev, page, pages, crash)| Op::Pull { dev, page, pages, crash }),
        2 => (any::<u8>(), any::<u8>(), any::<u64>(), any::<bool>())
            .prop_map(|(from, to, pick, dup)| Op::Gossip { from, to, pick, dup }),
        1 => (any::<u8>(), 1u8..4).prop_map(|(d, p)| Op::Backfill(d, p)),
    ];
    let device = prop_oneof![
        3 => (1u32..7200).prop_map(Op::Tick),
        1 => (any::<u8>(), -360i16..=360).prop_map(|(d, s)| Op::Skew(d, s)),
        1 => (any::<u8>(), any::<bool>()).prop_map(|(d, off)| Op::Offline(d, off)),
        1 => any::<u8>().prop_map(Op::Rebuild),
        1 => any::<u8>().prop_map(Op::Checkpoint),
        1 => any::<u8>().prop_map(Op::Publish),
        1 => any::<u8>().prop_map(Op::Backup),
        1 => (any::<u8>(), proptest::option::of(any::<u8>()), any::<bool>())
            .prop_map(|(dev, backup, bootstrap)| Op::Reinstall { dev, backup, bootstrap }),
    ];
    prop_oneof![
        12 => (any::<u8>(), cmd_strategy()).prop_map(|(d, c)| Op::Cmd(d, c)),
        8 => sync,
        3 => device,
    ]
}

fn scenario_strategy(max_ops: usize) -> impl Strategy<Value = Scenario> {
    (2usize..=4)
        .prop_flat_map(move |devices| {
            (
                Just(devices),
                proptest::collection::vec(-360i16..=360, devices),
                any::<u64>(),
                0u8..=3,
                proptest::collection::vec(op_strategy(), 1..=max_ops),
            )
        })
        .prop_map(|(devices, skews, seed, genesis, ops)| Scenario {
            devices,
            skews,
            seed,
            genesis,
            ops,
        })
}

// ─── Small helpers ───────────────────────────────────────────────────────────

/// xorshift64: deterministic shuffles from the scenario's seed.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng(seed ^ 0x9E37_79B9_7F4A_7C15 | 1)
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
    fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = self.below(i + 1);
            items.swap(i, j);
        }
    }
}

fn fail(message: impl Into<String>) -> TestCaseError {
    TestCaseError::fail(message.into())
}

/// A store failure where none is acceptable.
fn ok<T>(result: Result<T, CommandError>, what: &str) -> Result<T, TestCaseError> {
    result.map_err(|e| fail(format!("{what}: {} ({})", e.message, e.code)))
}

/// A command's answer: a refusal the app expects (None), or a failure.
fn refusable<T>(result: Result<T, CommandError>, what: &str) -> Result<Option<T>, TestCaseError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(e) if REFUSALS.contains(&e.code.as_str()) => Ok(None),
        Err(e) => Err(fail(format!("{what}: {} ({})", e.message, e.code))),
    }
}

fn sql<T>(result: rusqlite::Result<T>) -> Result<T, TestCaseError> {
    result.map_err(|e| fail(format!("sql: {e}")))
}

fn ids(conn: &Connection, query: &str) -> Result<Vec<String>, TestCaseError> {
    let mut stmt = sql(conn.prepare(query))?;
    let rows = sql(stmt.query_map([], |row| row.get::<_, String>(0)))?;
    sql(rows.collect())
}

fn choose<T: Clone>(items: &[T], k: u8) -> Option<T> {
    (!items.is_empty()).then(|| items[k as usize % items.len()].clone())
}

fn log_of(conn: &Connection) -> Result<Vec<EventRow>, TestCaseError> {
    let mut stmt = sql(conn.prepare("SELECT * FROM domain_events ORDER BY rowid"))?;
    let rows = sql(stmt.query_map([], events::row_to_event))?;
    sql(rows.collect())
}

fn hlc_key(ev: &EventRow) -> (i64, i64, String) {
    (ev.hlc.wall_ms, ev.hlc.counter, ev.hlc.device_id.clone())
}

type Snapshot = BTreeMap<&'static str, BTreeMap<String, i64>>;

const DORMANT_SPEC: apply::DiffSpec = apply::DiffSpec::derived("dormant_events");

fn snapshot_in(tx: &Transaction<'_>) -> Result<Snapshot, TestCaseError> {
    let mut out = BTreeMap::new();
    for spec in apply::DIFF_SPECS.iter().chain([&DORMANT_SPEC]) {
        out.insert(spec.table, ok(snapshot_table(tx, spec), "snapshot")?);
    }
    Ok(out)
}

/// Every compared table as it stands.
fn snapshot(conn: &Connection) -> Result<Snapshot, TestCaseError> {
    let tx = sql(conn.unchecked_transaction())?;
    let out = snapshot_in(&tx)?;
    sql(tx.rollback())?;
    Ok(out)
}

/// What a replay of this log from empty produces, without keeping it.
fn replayed(conn: &Connection) -> Result<Snapshot, TestCaseError> {
    let tx = sql(conn.unchecked_transaction())?;
    ok(events::replay_into(&tx), "replay")?;
    let out = snapshot_in(&tx)?;
    sql(tx.rollback())?;
    Ok(out)
}

/// The first table where two snapshots part, with the rows on each side.
fn difference(left: &Snapshot, right: &Snapshot) -> Option<String> {
    for (table, rows) in left {
        let other = &right[table];
        if rows != other {
            let only_left: Vec<_> = rows.keys().filter(|r| !other.contains_key(*r)).collect();
            let only_right: Vec<_> = other.keys().filter(|r| !rows.contains_key(*r)).collect();
            return Some(format!(
                "{table}:\n  only left:  {only_left:#?}\n  only right: {only_right:#?}"
            ));
        }
    }
    None
}

// ─── Devices and the world ───────────────────────────────────────────────────

/// The web clock (apps/web/src/platform/hlc.ts): seeded from the store's
/// frontier, observing pulled stamps within the drift bound.
#[derive(Default)]
struct Clock {
    wall: i64,
    counter: i64,
}

impl Clock {
    fn advance(&mut self, wall: i64, counter: i64) {
        if wall > self.wall {
            self.wall = wall;
            self.counter = counter;
        } else if wall == self.wall {
            self.counter = self.counter.max(counter);
        }
    }
    fn observe(&mut self, stamp: &Hlc, now: i64) {
        if stamp.wall_ms > self.wall + DRIFT && stamp.wall_ms > now + DRIFT {
            return;
        }
        self.advance(stamp.wall_ms, stamp.counter);
    }
    fn next(&mut self, now: i64) -> (i64, i64) {
        if now > self.wall {
            self.wall = now;
            self.counter = 0;
        } else {
            self.counter += 1;
        }
        (self.wall, self.counter)
    }
}

struct Device {
    id: String,
    generation: u32,
    conn: Connection,
    dir: tempfile::TempDir,
    skew: i64,
    clock: Clock,
    online: bool,
    minted: u64,
    /// The parts this device saved per message (its own local layer).
    presented: BTreeMap<String, String>,
    /// The failed turns this device saved.
    stubs: BTreeSet<String>,
}

impl Device {
    fn new(index: usize, generation: u32, skew: i64) -> Result<Device, TestCaseError> {
        let id = match generation {
            0 => format!("dev{index}"),
            g => format!("dev{index}.{g}"),
        };
        let mut conn = migrated_conn();
        sql(conn.execute(
            "INSERT OR REPLACE INTO local_device (id, device_id, created_at, last_opened_at)
             VALUES (1, ?1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [&id],
        ))?;
        // Every device connects to the same account (the adoption a fresh
        // connection runs; a no-op on an empty log).
        ok(sync_adopt_account_inner(&mut conn, "account"), "adopt")?;
        Ok(Device {
            id,
            generation,
            conn,
            dir: tempfile::tempdir().map_err(|e| fail(e.to_string()))?,
            skew,
            clock: Clock::default(),
            online: true,
            minted: 0,
            presented: BTreeMap::new(),
            stubs: BTreeSet::new(),
        })
    }
}

struct Draft {
    event_type: &'static str,
    aggregate: (&'static str, String),
    origin: &'static str,
    payload: Value,
}

fn draft(event_type: &'static str, aggregate: &'static str, id: &str, payload: Value) -> Draft {
    Draft {
        event_type,
        aggregate: (aggregate, id.to_string()),
        origin: "user",
        payload,
    }
}

struct World {
    now: i64,
    devices: Vec<Device>,
    /// The relay mailbox in arrival order: seq = index + 1.
    relay: Vec<EventRow>,
    relay_seq: BTreeMap<String, i64>,
    /// The published checkpoint: its blob key and file bytes.
    published: Option<(String, Vec<u8>)>,
    backups: Vec<Vec<EventRow>>,
    /// Book contents (sha256) imported anywhere, for independent imports of
    /// the same file.
    contents: Vec<String>,
    next_entity: u64,
    rng: Rng,
}

impl World {
    fn new(scenario: &Scenario) -> Result<World, TestCaseError> {
        let devices = (0..scenario.devices)
            .map(|i| {
                let skew = scenario.skews.get(i).copied().unwrap_or(0) as i64 * 60_000;
                Device::new(i, 0, skew)
            })
            .collect::<Result<_, _>>()?;
        Ok(World {
            now: START,
            devices,
            relay: Vec::new(),
            relay_seq: BTreeMap::new(),
            published: None,
            backups: Vec::new(),
            contents: Vec::new(),
            next_entity: 0,
            rng: Rng::new(scenario.seed),
        })
    }

    fn dev(&self, raw: u8) -> usize {
        raw as usize % self.devices.len()
    }

    fn entity(&mut self, prefix: &str) -> String {
        self.next_entity += 1;
        format!("{prefix}{}", self.next_entity)
    }

    /// Point the store's wall clock at device `d`'s and return it.
    fn wall(&self, d: usize) -> i64 {
        let wall = (self.now + self.devices[d].skew).max(0);
        dormant::set_wall_now_for_test(Some(wall));
        wall
    }

    /// Stamp drafts as the web clock would: after the store's frontier and
    /// any position the events report (`floor`), never behind the wall.
    fn mint(
        &mut self,
        d: usize,
        drafts: Vec<Draft>,
        floor: Option<(i64, i64)>,
    ) -> Result<Vec<EventRow>, TestCaseError> {
        let wall = self.wall(d);
        let dev = &mut self.devices[d];
        if let Some((w, c)) = ok(log_frontier(&dev.conn), "frontier")? {
            dev.clock.advance(w, c);
        }
        if let Some((w, c)) = floor {
            dev.clock.advance(w, c);
        }
        Ok(drafts
            .into_iter()
            .map(|draft| {
                let (wall_ms, counter) = dev.clock.next(wall);
                dev.minted += 1;
                EventRow {
                    id: format!("{}#{}", dev.id, dev.minted),
                    event_type: draft.event_type.to_string(),
                    hlc: Hlc {
                        wall_ms,
                        counter,
                        device_id: dev.id.clone(),
                    },
                    schema_version: Some(1),
                    aggregate_type: Some(draft.aggregate.0.to_string()),
                    aggregate_id: Some(draft.aggregate.1),
                    actor_id: None,
                    origin: Some(draft.origin.to_string()),
                    created_at: None,
                    payload: draft.payload,
                }
            })
            .collect())
    }

    /// The generic `commit_events` write.
    fn commit(&mut self, d: usize, drafts: Vec<Draft>, what: &str) -> Result<(), TestCaseError> {
        let events = self.mint(d, drafts, None)?;
        refusable(
            commit_events_inner(&mut self.devices[d].conn, &events),
            what,
        )?;
        Ok(())
    }

    fn pick(&self, d: usize, query: &str, k: u8) -> Result<Option<String>, TestCaseError> {
        Ok(choose(&ids(&self.devices[d].conn, query)?, k))
    }

    fn observe(&mut self, d: usize, events: &[EventRow]) {
        let now = self.wall(d);
        for ev in events {
            self.devices[d].clock.observe(&ev.hlc, now);
        }
    }

    fn cursor(&self, d: usize, feed: &str) -> Result<i64, TestCaseError> {
        Ok(
            ok(sync_cursor_get_inner(&self.devices[d].conn, feed), "cursor")?
                .and_then(|c| c.remote_cursor)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
        )
    }

    // ── Commands ────────────────────────────────────────────────────────────

    fn command(&mut self, d: usize, cmd: &Cmd) -> Result<(), TestCaseError> {
        const BOOKS: &str = "SELECT id FROM books ORDER BY id";
        const COLLECTIONS: &str = "SELECT id FROM collections ORDER BY id";
        const HIGHLIGHTS: &str = "SELECT id FROM annotations WHERE type = 'highlight' ORDER BY id";
        const NOTES: &str = "SELECT id FROM annotations WHERE type = 'note' ORDER BY id";
        const BOOKMARKS: &str = "SELECT id FROM bookmarks ORDER BY id";
        const MEMORIES: &str = "SELECT id FROM memories WHERE status = 'active' ORDER BY id";
        self.wall(d);
        match cmd {
            Cmd::Import(dup) => self.import(d, *dup),
            Cmd::Edit {
                book,
                title,
                authors,
                top,
            } => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let title = TITLES[*title as usize % TITLES.len()];
                let mut payload = json!({ "bookId": id, "fields": { "title": title } });
                if *top {
                    payload["title"] = json!(title);
                }
                if *authors {
                    let author = AUTHORS[*book as usize % AUTHORS.len()];
                    payload["fields"]["authors"] = json!([author]);
                    payload["author"] = json!(author);
                }
                self.commit(
                    d,
                    vec![draft("book.metadataEdited", "book", &id, payload)],
                    "edit",
                )
            }
            Cmd::Star(book, on) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let payload = json!({ "bookId": id, "starred": on });
                self.commit(d, vec![draft("book.starred", "book", &id, payload)], "star")
            }
            Cmd::Finish(book, on) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let payload = json!({ "bookId": id, "finished": on });
                self.commit(
                    d,
                    vec![draft("book.finished", "book", &id, payload)],
                    "finish",
                )
            }
            Cmd::Rate(book, stars) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let rating = match stars % 11 {
                    0 => Value::Null,
                    half => json!(half as f64 / 2.0),
                };
                let payload = json!({ "bookId": id, "rating": rating });
                self.commit(d, vec![draft("book.rated", "book", &id, payload)], "rate")
            }
            Cmd::Open(book) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let payload = json!({ "bookId": id });
                self.commit(d, vec![draft("book.opened", "book", &id, payload)], "open")
            }
            Cmd::Tags { book, add, remove } => self.tags(d, *book, *add, *remove),
            Cmd::TagBurst { book, series } => {
                let Some(id) = self.pick(d, "SELECT id FROM books ORDER BY id", *book)? else {
                    return Ok(());
                };
                let add: Vec<String> = (0..40).map(|n| format!("series {series} no {n}")).collect();
                let payload = json!({ "bookId": id, "add": add });
                self.commit(
                    d,
                    vec![draft("book.tagsChanged", "book", &id, payload)],
                    "tag burst",
                )
            }
            Cmd::RenameTag(from, to) => {
                let (from, to) = (
                    TAGS[*from as usize % TAGS.len()],
                    TAGS[*to as usize % TAGS.len()],
                );
                let payload = json!({ "from": from, "to": to });
                self.commit(
                    d,
                    vec![draft("tag.renamed", "tag", from, payload)],
                    "rename tag",
                )
            }
            Cmd::RemoveTag(tag) => {
                let name = TAGS[*tag as usize % TAGS.len()];
                let payload = json!({ "name": name });
                self.commit(
                    d,
                    vec![draft("tag.removed", "tag", name, payload)],
                    "remove tag",
                )
            }
            Cmd::RemoveBook(book) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let payload = json!({ "bookId": id });
                self.commit(
                    d,
                    vec![draft("book.removed", "book", &id, payload)],
                    "remove book",
                )
            }
            Cmd::RestoreBook(book) => self.restore(d, *book),
            Cmd::Merge(book) => self.merge(d, *book),
            Cmd::CreateCollection(name) => {
                let id = self.entity("co");
                let payload =
                    json!({ "collectionId": id, "name": NAMES[*name as usize % NAMES.len()] });
                self.commit(
                    d,
                    vec![draft("collection.created", "collection", &id, payload)],
                    "collection",
                )
            }
            Cmd::RenameCollection(coll, name) => {
                let Some(id) = self.pick(d, COLLECTIONS, *coll)? else {
                    return Ok(());
                };
                let payload =
                    json!({ "collectionId": id, "name": NAMES[*name as usize % NAMES.len()] });
                self.commit(
                    d,
                    vec![draft("collection.renamed", "collection", &id, payload)],
                    "rename collection",
                )
            }
            Cmd::RemoveCollection(coll) => {
                let Some(id) = self.pick(d, COLLECTIONS, *coll)? else {
                    return Ok(());
                };
                let payload = json!({ "collectionId": id });
                self.commit(
                    d,
                    vec![draft("collection.removed", "collection", &id, payload)],
                    "remove collection",
                )
            }
            Cmd::AddToCollection(book, coll) => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let Some(collection) = self.pick(d, COLLECTIONS, *coll)? else {
                    return Ok(());
                };
                let payload = json!({ "bookId": id, "collectionId": collection });
                self.commit(
                    d,
                    vec![draft("book.addedToCollection", "book", &id, payload)],
                    "add to collection",
                )
            }
            Cmd::RemoveFromCollection(book) => {
                let filed = ids(
                    &self.devices[d].conn,
                    "SELECT id FROM books WHERE collection_id IS NOT NULL ORDER BY id",
                )?;
                let Some(id) = choose(&filed, *book) else {
                    return Ok(());
                };
                let collection: String = sql(self.devices[d].conn.query_row(
                    "SELECT collection_id FROM books WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                ))?;
                let payload = json!({ "bookId": id, "collectionId": collection });
                self.commit(
                    d,
                    vec![draft("book.removedFromCollection", "book", &id, payload)],
                    "unfile",
                )
            }
            Cmd::Read {
                book,
                at,
                ms,
                flush,
            } => {
                let Some(id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let wall = self.wall(d);
                let iso = apply::iso_from_millis(wall);
                let (day, hour) = (&iso[..10], iso[11..13].parse::<i64>().unwrap_or(0));
                let location = *at as i64 % 101;
                let progress = json!({
                    "locator": format!("epubcfi(/6/{}!/4/2/1:0)", 2 + 2 * (location / 10)),
                    "chapterHref": format!("ch{}.xhtml", location / 10),
                    "currentLocation": location,
                    "totalLocations": 100,
                    "progressPercent": location,
                });
                let conn = &self.devices[d].conn;
                ok(
                    reading_session_accrue_inner(conn, &id, day, hour, *ms as i64, wall),
                    "accrue",
                )?;
                ok(
                    reading_session_position_inner(conn, &id, day, hour, wall, &progress),
                    "position",
                )?;
                if *flush {
                    self.flush_sessions(d)?;
                }
                Ok(())
            }
            Cmd::FlushSessions => self.flush_sessions(d),
            Cmd::Highlight {
                book,
                ranged,
                color,
            } => {
                let Some(book_id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let id = self.entity("hl");
                let mut payload = json!({
                    "highlightId": id, "bookId": book_id, "text": "the spice must flow",
                    "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:19)", "chapterHref": "ch1.xhtml",
                    "color": COLORS[*color as usize % COLORS.len()], "style": "highlight",
                });
                if *ranged {
                    payload["range"] = self.range_of(d, &book_id)?;
                }
                self.commit(
                    d,
                    vec![draft("highlight.created", "highlight", &id, payload)],
                    "highlight",
                )
            }
            Cmd::Recolor(ann, color) => {
                let Some(id) = self.pick(d, HIGHLIGHTS, *ann)? else {
                    return Ok(());
                };
                let payload =
                    json!({ "highlightId": id, "color": COLORS[*color as usize % COLORS.len()] });
                self.annotation_change(d, draft("highlight.recolored", "highlight", &id, payload))
            }
            Cmd::RemoveHighlight(ann) => {
                let Some(id) = self.pick(d, HIGHLIGHTS, *ann)? else {
                    return Ok(());
                };
                let payload = json!({ "highlightId": id });
                self.annotation_change(d, draft("highlight.removed", "highlight", &id, payload))
            }
            Cmd::Note { book, ranged, body } => {
                let Some(book_id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let id = self.entity("nt");
                let mut payload = json!({
                    "noteId": id, "bookId": book_id, "quotedText": "the spice must flow",
                    "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:19)", "chapterHref": "ch1.xhtml",
                    "body": TEXTS[*body as usize % TEXTS.len()],
                });
                if *ranged {
                    payload["range"] = self.range_of(d, &book_id)?;
                }
                self.commit(d, vec![draft("note.created", "note", &id, payload)], "note")
            }
            Cmd::EditNote(ann, body) => {
                let Some(id) = self.pick(d, NOTES, *ann)? else {
                    return Ok(());
                };
                let payload = json!({ "noteId": id, "body": TEXTS[*body as usize % TEXTS.len()] });
                self.annotation_change(d, draft("note.updated", "note", &id, payload))
            }
            Cmd::RemoveNote(ann) => {
                let Some(id) = self.pick(d, NOTES, *ann)? else {
                    return Ok(());
                };
                let payload = json!({ "noteId": id });
                self.annotation_change(d, draft("note.removed", "note", &id, payload))
            }
            Cmd::Bookmark(book, name) => {
                let Some(book_id) = self.pick(d, BOOKS, *book)? else {
                    return Ok(());
                };
                let id = self.entity("bm");
                let payload = json!({
                    "bookmarkId": id, "bookId": book_id, "name": NAMES[*name as usize % NAMES.len()],
                    "kind": "location",
                    "target": { "contentVersion": "sha256:any", "fraction": (*name % 5) as f64 / 4.0 },
                });
                self.commit(
                    d,
                    vec![draft("bookmark.created", "bookmark", &id, payload)],
                    "bookmark",
                )
            }
            Cmd::RenameBookmark(bm, name) => {
                let Some(id) = self.pick(d, BOOKMARKS, *bm)? else {
                    return Ok(());
                };
                let book_id = self.bookmark_book(d, &id)?;
                let payload = json!({ "bookmarkId": id, "bookId": book_id, "name": NAMES[*name as usize % NAMES.len()] });
                self.commit(
                    d,
                    vec![draft("bookmark.renamed", "bookmark", &id, payload)],
                    "rename bookmark",
                )
            }
            Cmd::RemoveBookmark(bm) => {
                let Some(id) = self.pick(d, BOOKMARKS, *bm)? else {
                    return Ok(());
                };
                let book_id = self.bookmark_book(d, &id)?;
                let payload = json!({ "bookmarkId": id, "bookId": book_id });
                self.commit(
                    d,
                    vec![draft("bookmark.removed", "bookmark", &id, payload)],
                    "remove bookmark",
                )
            }
            Cmd::Preference(key, value) => {
                let key = PREF_KEYS[*key as usize % PREF_KEYS.len()];
                let value = json!({ "size": 12 + (*value % 8), "by": self.devices[d].id });
                let events = self.mint(
                    d,
                    vec![draft(
                        "preference.changed",
                        "preference",
                        key,
                        json!({ "key": key, "value": value }),
                    )],
                    None,
                )?;
                ok(
                    set_kv_batch_with_preferences_inner(
                        &mut self.devices[d].conn,
                        vec![(key.to_string(), Some(value.to_string()))],
                        &events,
                    ),
                    "preference",
                )
            }
            Cmd::Document(document, text) => {
                self.sync_documents(d, true)?;
                self.write_document(
                    d,
                    *document,
                    SyncedWrite::Put {
                        json: json!(TEXTS[*text as usize % TEXTS.len()]).to_string(),
                        book_id: self.pick(d, BOOKS, *text)?,
                        anchor: None,
                        at: None,
                    },
                )
            }
            Cmd::RemoveDocument(document) => {
                self.sync_documents(d, true)?;
                self.write_document(d, *document, SyncedWrite::Remove)
            }
            Cmd::LocalDocument {
                document,
                text,
                days,
            } => {
                self.sync_documents(d, false)?;
                let at = apply::iso_from_millis(self.now - *days as i64 * DRIFT);
                sql(self.devices[d].conn.execute(
                    "INSERT OR REPLACE INTO plugin_documents (plugin_id, collection, id, json, updated_at)
                     VALUES (?1, 'words', ?2, ?3, ?4)",
                    params![
                        PLUGIN,
                        DOCUMENTS[*document as usize % DOCUMENTS.len()],
                        json!(TEXTS[*text as usize % TEXTS.len()]).to_string(),
                        at
                    ],
                ))?;
                self.sync_documents(d, true)
            }
            Cmd::Remember { book, text } => {
                let id = self.entity("mem");
                let content = TEXTS[*text as usize % TEXTS.len()];
                let mut payload =
                    json!({ "memoryId": id, "kind": "fact", "scope": "user", "content": content });
                if let Some(book) = book {
                    let Some(book_id) = self.pick(d, BOOKS, *book)? else {
                        return Ok(());
                    };
                    payload["scope"] = json!("book");
                    payload["bookId"] = json!(book_id);
                }
                let mut promoted = draft("memory.promoted", "memory", &id, payload);
                promoted.origin = "agent";
                let events = self.mint(d, vec![promoted], None)?;
                refusable(
                    memory_create_inner(&mut self.devices[d].conn, &events[0], false),
                    "remember",
                )?;
                Ok(())
            }
            Cmd::Revise(mem, text) => {
                let Some(id) = self.pick(d, MEMORIES, *mem)? else {
                    return Ok(());
                };
                let payload = json!({ "memoryId": id, "content": format!("{} (revised)", TEXTS[*text as usize % TEXTS.len()]) });
                self.memory_change(d, draft("memory.revised", "memory", &id, payload))
            }
            Cmd::Forget(mem) => {
                let Some(id) = self.pick(d, MEMORIES, *mem)? else {
                    return Ok(());
                };
                let payload = json!({ "memoryId": id, "reason": "user" });
                self.memory_change(d, draft("memory.forgotten", "memory", &id, payload))
            }
            Cmd::Pin(mem, on) => {
                let Some(id) = self.pick(d, MEMORIES, *mem)? else {
                    return Ok(());
                };
                let payload =
                    json!({ "memoryId": id, "signal": if *on { "pin" } else { "unpin" } });
                self.memory_change(d, draft("memory.feedback", "memory", &id, payload))
            }
            Cmd::Chat(conv, text) => self.chat(d, *conv, *text),
            Cmd::ClearChat(conv) => {
                let id = CONVERSATIONS[*conv as usize % CONVERSATIONS.len()];
                let known: bool = sql(self.devices[d].conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM ai_conversations WHERE id = ?1)",
                    [id],
                    |row| row.get(0),
                ))?;
                if !known {
                    return Ok(());
                }
                let payload = json!({ "conversationId": id });
                self.commit(
                    d,
                    vec![draft(
                        "aiConversation.cleared",
                        "aiConversation",
                        id,
                        payload,
                    )],
                    "clear chat",
                )
            }
            Cmd::TitleChat(conv, title) => {
                let id = CONVERSATIONS[*conv as usize % CONVERSATIONS.len()];
                let first = ids(
                    &self.devices[d].conn,
                    &format!(
                        "SELECT id FROM ai_messages WHERE conversation_id = '{id}' AND role = 'user'
                         ORDER BY created_at, id LIMIT 1"
                    ),
                )?;
                let Some(message) = first.first() else {
                    return Ok(());
                };
                let payload = json!({ "conversationId": id, "title": TITLES[*title as usize % TITLES.len()], "messageId": message });
                self.commit(
                    d,
                    vec![draft(
                        "aiConversation.titled",
                        "aiConversation",
                        id,
                        payload,
                    )],
                    "title chat",
                )
            }
        }
    }

    /// `import_book`'s commit: the import, its cover verdict and the
    /// extracted fields, stamped together. The file's bytes are not modelled;
    /// its registry row is the manifest the import leaves (sha known).
    fn import(&mut self, d: usize, dup: Option<u8>) -> Result<(), TestCaseError> {
        let sha = match dup.and_then(|k| choose(&self.contents, k)) {
            Some(sha) => sha,
            None => {
                let sha = format!("{:064x}", 0xC0FFEE_u64 + self.next_entity);
                self.contents.push(sha.clone());
                sha
            }
        };
        // The pipeline finds a book already holding this content and reports
        // it as a duplicate instead of importing.
        let held: bool = sql(self.devices[d].conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM books b JOIN blob_objects bo ON bo.key = 'bookfile:' || b.id
              WHERE bo.sha256 = ?1 AND bo.deleted_at IS NULL)",
            [&sha],
            |row| row.get(0),
        ))?;
        if held {
            return Ok(());
        }
        let id = self.entity("bk");
        let title = TITLES[self.next_entity as usize % TITLES.len()];
        let author = AUTHORS[self.next_entity as usize % AUTHORS.len()];
        let drafts = vec![
            draft(
                "book.imported",
                "book",
                &id,
                json!({
                    "bookId": id, "title": title, "author": author, "format": "epub",
                    "fileName": format!("{title}.epub"), "fileSize": 4096,
                    "mimeType": "application/epub+zip", "sourceBlobKey": format!("bookfile:{id}"),
                    "sourceSha256": sha, "metadataStatus": "settled",
                }),
            ),
            draft(
                "book.coverExtracted",
                "book",
                &id,
                json!({ "bookId": id, "status": "none" }),
            ),
            draft(
                "book.metadataExtracted",
                "book",
                &id,
                json!({
                    "bookId": id, "fields": { "authors": [author] },
                    "version": book_metadata::METADATA_EXTRACTOR_VERSION,
                }),
            ),
        ];
        self.commit(d, drafts, "import")
    }

    /// `changeBookTags`: only the names that change the book's tags.
    fn tags(&mut self, d: usize, book: u8, add: u8, remove: u8) -> Result<(), TestCaseError> {
        let Some(id) = self.pick(d, "SELECT id FROM books ORDER BY id", book)? else {
            return Ok(());
        };
        let before: BTreeSet<String> = ok(
            book_metadata::book_tags_inner(&self.devices[d].conn, &id),
            "tags",
        )?
        .iter()
        .map(|name| book_metadata::tag_key(name))
        .collect();
        let masked = |mask: u8| -> Vec<&str> {
            TAGS.iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, t)| *t)
                .collect()
        };
        let mut seen = BTreeSet::new();
        let added: Vec<&str> = masked(add)
            .into_iter()
            .filter(|t| {
                seen.insert(book_metadata::tag_key(t))
                    && !before.contains(&book_metadata::tag_key(t))
            })
            .collect();
        let added_keys: BTreeSet<String> = masked(add)
            .iter()
            .map(|t| book_metadata::tag_key(t))
            .collect();
        let mut seen = BTreeSet::new();
        let removed: Vec<&str> = masked(remove)
            .into_iter()
            .filter(|t| {
                let key = book_metadata::tag_key(t);
                !added_keys.contains(&key) && before.contains(&key) && seen.insert(key)
            })
            .collect();
        if added.is_empty() && removed.is_empty() {
            return Ok(());
        }
        let mut payload = json!({ "bookId": id });
        if !added.is_empty() {
            payload["add"] = json!(added);
        }
        if !removed.is_empty() {
            payload["remove"] = json!(removed);
        }
        self.commit(
            d,
            vec![draft("book.tagsChanged", "book", &id, payload)],
            "tags",
        )
    }

    /// The duplicate merge: preview, then commit against its revision.
    /// Keep a book this device's log says was removed, as the reader that
    /// still shows it does (`book_removal`, then `restore_book`).
    fn restore(&mut self, d: usize, book: u8) -> Result<(), TestCaseError> {
        let Some(id) = self.pick(
            d,
            "SELECT DISTINCT json_extract(payload_json, '$.bookId') AS id FROM domain_events
              WHERE type = 'book.removed' AND id NOT IN (SELECT id FROM books) ORDER BY 1",
            book,
        )?
        else {
            return Ok(());
        };
        let removal = refusable(book_removal(&self.devices[d].conn, &id), "book removal")?;
        if removal.flatten().is_none() {
            return Ok(());
        }
        let mut events = self.mint(
            d,
            vec![draft("book.restored", "book", &id, json!({ "bookId": id }))],
            None,
        )?;
        let event = events.remove(0);
        let dev = &mut self.devices[d];
        refusable(
            restore_book(&mut dev.conn, dev.dir.path(), &id, &event),
            "restore",
        )?;
        Ok(())
    }

    fn merge(&mut self, d: usize, book: u8) -> Result<(), TestCaseError> {
        let Some(id) = self.pick(d, "SELECT id FROM books ORDER BY id", book)? else {
            return Ok(());
        };
        let Some(Some(preview)) =
            refusable(merge_preview(&self.devices[d].conn, &id), "merge preview")?
        else {
            return Ok(());
        };
        let drafts = preview
            .merged
            .iter()
            .map(|m| {
                draft(
                    "book.merged",
                    "book",
                    &preview.keep.id,
                    json!({ "keepId": preview.keep.id, "mergedId": m.id }),
                )
            })
            .collect();
        let events = self.mint(d, drafts, None)?;
        let dev = &mut self.devices[d];
        refusable(
            merge_commit(
                &mut dev.conn,
                dev.dir.path(),
                &id,
                &preview.revision,
                &events,
            ),
            "merge",
        )?;
        Ok(())
    }

    /// The source range a reader selection carries: the book's content hash.
    fn range_of(&self, d: usize, book_id: &str) -> Result<Value, TestCaseError> {
        let sha: Option<String> = sql(self.devices[d].conn.query_row(
            "SELECT sha256 FROM blob_objects WHERE key = 'bookfile:' || ?1",
            [book_id],
            |row| row.get(0),
        ))?;
        Ok(json!({
            "bookId": book_id,
            "contentVersion": format!("sha256:{}", sha.unwrap_or_default()),
            "cfi": "epubcfi(/6/4!/4/2,/1:0,/1:19)",
            "textQuote": { "exact": "the spice must flow" },
        }))
    }

    /// The plugin's version on this device syncs its words, or does not.
    fn sync_documents(&mut self, d: usize, synced: bool) -> Result<(), TestCaseError> {
        let collections: &[String] = if synced { &["words".into()] } else { &[] };
        let report = ok(
            set_synced_collections(&mut self.devices[d].conn, PLUGIN, collections),
            "synced collections",
        )?;
        self.follow(d, report.stamp);
        let left: i64 = sql(self.devices[d].conn.query_row(
            "SELECT count(*) FROM plugin_documents",
            [],
            |row| row.get(0),
        ))?;
        if synced && left > 0 {
            return Err(fail(format!("{left} documents stayed local")));
        }
        Ok(())
    }

    fn write_document(
        &mut self,
        d: usize,
        document: u8,
        write: SyncedWrite,
    ) -> Result<(), TestCaseError> {
        let change = SyncedChange {
            collection: "words".into(),
            id: DOCUMENTS[document as usize % DOCUMENTS.len()].into(),
            write,
        };
        let stamp = ok(
            plugin_docs_write(&mut self.devices[d].conn, PLUGIN, change),
            "document",
        )?;
        self.follow(d, stamp);
        Ok(())
    }

    /// The web clock moves past a stamp the store minted.
    fn follow(&mut self, d: usize, stamp: Option<Hlc>) {
        let now = self.wall(d);
        if let Some(stamp) = stamp {
            self.devices[d].clock.observe(&stamp, now);
        }
    }

    fn bookmark_book(&self, d: usize, id: &str) -> Result<String, TestCaseError> {
        sql(self.devices[d].conn.query_row(
            "SELECT book_id FROM bookmarks WHERE id = ?1",
            [id],
            |row| row.get(0),
        ))
    }

    /// The conditional annotation write: inspect, then commit on its revision.
    fn annotation_change(&mut self, d: usize, change: Draft) -> Result<(), TestCaseError> {
        let id = change.aggregate.1.clone();
        let Some(snapshot) = ok(
            annotation_inspect_inner(&mut self.devices[d].conn, &id),
            "inspect",
        )?
        else {
            return Ok(());
        };
        let events = self.mint(d, vec![change], None)?;
        let conditions = [AnnotationCondition {
            annotation_id: id,
            expected_revision: snapshot.revision,
        }];
        refusable(
            annotations_commit_inner(&mut self.devices[d].conn, &events, &conditions),
            "annotation change",
        )?;
        Ok(())
    }

    fn memory_change(&mut self, d: usize, change: Draft) -> Result<(), TestCaseError> {
        let id = change.aggregate.1.clone();
        let Some(snapshot) = ok(
            memory_inspect_inner(&mut self.devices[d].conn, &id),
            "inspect memory",
        )?
        else {
            return Ok(());
        };
        let events = self.mint(d, vec![change], None)?;
        refusable(
            memory_commit_inner(&mut self.devices[d].conn, &events[0], &snapshot.revision),
            "memory change",
        )?;
        Ok(())
    }

    /// A conversation save: the thread's first message also starts it.
    fn chat(&mut self, d: usize, conv: u8, text: u8) -> Result<(), TestCaseError> {
        let conversation = CONVERSATIONS[conv as usize % CONVERSATIONS.len()];
        let conn = &self.devices[d].conn;
        let known: bool = sql(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_conversations WHERE id = ?1)",
            [conversation],
            |row| row.get(0),
        ))?;
        let seq: i64 = sql(conn.query_row(
            "SELECT COUNT(*) FROM ai_messages WHERE conversation_id = ?1",
            [conversation],
            |row| row.get(0),
        ))?;
        let message = self.entity("msg");
        let mut drafts = Vec::new();
        if !known {
            drafts.push(draft(
                "aiConversation.started",
                "aiConversation",
                conversation,
                json!({ "conversationId": conversation }),
            ));
        }
        drafts.push(draft(
            "aiMessage.appended",
            "aiConversation",
            conversation,
            json!({
                "messageId": message, "conversationId": conversation,
                "role": if text.is_multiple_of(2) { "user" } else { "assistant" },
                "seq": seq, "content": TEXTS[text as usize % TEXTS.len()],
            }),
        ));
        let events = self.mint(d, drafts, None)?;
        let parts = format!(r#"[{{"type":"text","text":"{message}"}}]"#);
        let presentation = [AiMessagePresentation {
            id: message.clone(),
            seq,
            parts_json: Some(parts.clone()),
        }];
        // Every third turn is followed by a failed one.
        let stubs: Vec<AiMessage> = if text.is_multiple_of(3) {
            let at = events.last().expect("an appended message").hlc.wall_ms;
            vec![AiMessage {
                id: format!("failed-{message}"),
                conversation_id: conversation.into(),
                role: "assistant".into(),
                seq: seq + 1,
                content: String::new(),
                created_at: apply::iso_from_millis(at),
                attachments_json: None,
                parts_json: None,
                error: Some("timed out".into()),
                error_code: Some("ai/timeout".into()),
                chapter_href: None,
                question_id: None,
            }]
        } else {
            Vec::new()
        };
        ok(
            ai_chat_commit_inner(
                &mut self.devices[d].conn,
                conversation,
                &events,
                &presentation,
                &stubs,
            ),
            "chat",
        )?;
        let dev = &mut self.devices[d];
        dev.presented.insert(message, parts);
        dev.stubs.extend(stubs.into_iter().map(|stub| stub.id));
        Ok(())
    }

    /// `flushReadingSessions`: one `book.sessionRecorded` per open bucket,
    /// stamped after the positions it reports.
    fn flush_sessions(&mut self, d: usize) -> Result<(), TestCaseError> {
        self.wall(d);
        let buckets = ok(
            reading_sessions_pending_inner(&self.devices[d].conn),
            "pending sessions",
        )?;
        let worth: Vec<_> = buckets
            .into_iter()
            .filter(|b| b.ms > 0 || !b.progress.is_null())
            .collect();
        if worth.is_empty() {
            return Ok(());
        }
        let floor = worth
            .iter()
            .filter_map(|b| {
                b.position_at
                    .map(|at| (at, b.position_counter.unwrap_or(0)))
            })
            .max();
        let drafts = worth
            .iter()
            .map(|b| {
                let mut payload = json!({
                    "bookId": b.book_id, "ms": b.ms, "startedAt": b.started_at, "endedAt": b.last_at,
                    "localDay": b.local_day, "localHour": b.local_hour,
                });
                if b.progress.is_object() {
                    let mut progress = b.progress.clone();
                    match (b.position_at, b.position_counter) {
                        (None, _) => progress["observedAt"] = json!(b.last_at),
                        (Some(at), None) => progress["observedAt"] = json!(at),
                        (Some(at), Some(counter)) => {
                            progress["observedAt"] = json!(at);
                            progress["observedCounter"] = json!(counter);
                        }
                    }
                    payload["progress"] = progress;
                }
                draft("book.sessionRecorded", "book", &b.book_id, payload)
            })
            .collect();
        let events = self.mint(d, drafts, floor)?;
        ok(
            reading_session_flush_inner(&mut self.devices[d].conn, &events),
            "flush",
        )?;
        Ok(())
    }

    // ── Transport ───────────────────────────────────────────────────────────

    /// The relay keeps one copy per id and answers a repeat with its seq.
    fn relay_add(&mut self, ev: &EventRow) -> Result<i64, TestCaseError> {
        if let Some(seq) = self.relay_seq.get(&ev.id) {
            let held = &self.relay[*seq as usize - 1];
            if held.payload != ev.payload
                || hlc_key(held) != hlc_key(ev)
                || held.event_type != ev.event_type
            {
                return Err(fail(format!(
                    "event {} pushed twice with different content",
                    ev.id
                )));
            }
            return Ok(*seq);
        }
        self.relay.push(ev.clone());
        let seq = self.relay.len() as i64;
        self.relay_seq.insert(ev.id.clone(), seq);
        Ok(seq)
    }

    /// The verify phase: ask the relay about every `unverified` event.
    fn verify(&mut self, d: usize) -> Result<(), TestCaseError> {
        let unverified = ok(
            sync_unverified_events_inner(&self.devices[d].conn, 100_000),
            "unverified",
        )?;
        if unverified.is_empty() {
            return Ok(());
        }
        let (mut known, mut missing) = (Vec::new(), Vec::new());
        for id in unverified {
            match self.relay_seq.get(&id) {
                Some(seq) => known.push((id, *seq)),
                None => missing.push(id),
            }
        }
        ok(
            sync_resolve_events_inner(&mut self.devices[d].conn, &known, &missing),
            "resolve",
        )
    }

    fn push(
        &mut self,
        d: usize,
        limit: i64,
        upload: bool,
        lose_ack: bool,
    ) -> Result<usize, TestCaseError> {
        if !self.devices[d].online {
            return Ok(0);
        }
        self.wall(d);
        self.verify(d)?;
        if upload {
            // The files the new imports wait for reach the relay first.
            let keys = ids(
                &self.devices[d].conn,
                "SELECT DISTINCT 'bookfile:' || json_extract(de.payload_json, '$.bookId')
                   FROM domain_events de JOIN event_sync_state es ON es.event_id = de.id
                  WHERE de.type = 'book.imported' AND es.push_state <> 'synced'",
            )?;
            ok(
                sync_mark_blobs_inner(&mut self.devices[d].conn, &keys, "synced", None),
                "upload",
            )?;
        }
        let page = ok(
            sync_outbox_events_inner(&self.devices[d].conn, limit, None),
            "outbox",
        )?;
        let mut assigned = Vec::with_capacity(page.len());
        for ev in &page {
            assigned.push((ev.id.clone(), self.relay_add(ev)?));
        }
        if !lose_ack {
            ok(
                sync_mark_events_pushed_inner(&mut self.devices[d].conn, &assigned),
                "ack",
            )?;
        }
        Ok(page.len())
    }

    /// `pullOnce`: finalize leftovers, page from the cursor, apply (or stage
    /// once a full page fell behind the frontier), commit each cursor.
    fn pull(
        &mut self,
        d: usize,
        batch: usize,
        pages: usize,
        crash: bool,
    ) -> Result<usize, TestCaseError> {
        if !self.devices[d].online {
            return Ok(0);
        }
        self.wall(d);
        {
            let dev = &mut self.devices[d];
            ok(
                events::finalize_staged_events_inner(&mut dev.conn, dev.dir.path()),
                "finalize",
            )?;
        }
        let mut after = self.cursor(d, "events")? as usize;
        let mut staging = false;
        let mut merged = 0;
        for page in 0..pages.max(1) {
            let end = (after + batch).min(self.relay.len());
            if after >= end {
                break;
            }
            let events: Vec<EventRow> = self.relay[after..end].to_vec();
            let seqs: Vec<i64> = (after as i64 + 1..=end as i64).collect();
            self.observe(d, &events);
            let dev = &mut self.devices[d];
            if staging {
                ok(
                    events::stage_remote_events_inner(
                        &mut dev.conn,
                        dev.dir.path(),
                        &events,
                        Some(&seqs),
                    ),
                    "stage",
                )?;
            } else {
                let report = ok(
                    events::apply_remote_events_inner(
                        &mut dev.conn,
                        dev.dir.path(),
                        &events,
                        Some(&seqs),
                    ),
                    "apply",
                )?;
                if report.replayed && events.len() == batch {
                    staging = true;
                }
            }
            if crash && page + 1 == pages.max(1) {
                // The process dies before the cursor commits; the next boot
                // finalizes whatever was staged and the page comes again.
                ok(
                    events::finalize_staged_events_inner(&mut dev.conn, dev.dir.path()),
                    "boot",
                )?;
                dev.clock = Clock::default();
                return Ok(merged);
            }
            let newest = events
                .iter()
                .max_by_key(|ev| hlc_key(ev))
                .map(|ev| ev.hlc.clone());
            ok(
                sync_cursor_set_inner(
                    &dev.conn,
                    &SyncCursor {
                        feed_name: "events".into(),
                        remote_cursor: Some(end.to_string()),
                        hlc: newest,
                    },
                ),
                "set cursor",
            )?;
            merged += events.len();
            after = end;
            if events.len() < batch {
                break;
            }
        }
        if staging {
            let dev = &mut self.devices[d];
            ok(
                events::finalize_staged_events_inner(&mut dev.conn, dev.dir.path()),
                "finalize",
            )?;
        }
        Ok(merged)
    }

    /// `backfillOnce`: pre-frontier pages behind a bootstrap checkpoint.
    fn backfill(&mut self, d: usize, pages: usize) -> Result<(), TestCaseError> {
        if !self.devices[d].online {
            return Ok(());
        }
        self.wall(d);
        let Some(mut status) = ok(backfill_status(&self.devices[d].conn), "backfill status")?
        else {
            return Ok(());
        };
        let batch = 4usize;
        for _ in 0..pages {
            if status.complete {
                break;
            }
            let start = status.cursor as usize;
            let end = (start + batch).min(self.relay.len());
            let pulled = end.saturating_sub(start);
            let kept_end = end.min(status.frontier_seq as usize);
            let events: Vec<EventRow> = self
                .relay
                .get(start..kept_end.max(start))
                .unwrap_or(&[])
                .to_vec();
            let dev = &mut self.devices[d];
            if events.is_empty() {
                ok(settle_backfill(&mut dev.conn, dev.dir.path()), "settle")?;
                break;
            }
            let seqs: Vec<i64> = (start as i64 + 1..=kept_end as i64).collect();
            self.observe(d, &events);
            let dev = &mut self.devices[d];
            let report = ok(
                backfill_remote_events(&mut dev.conn, dev.dir.path(), &events, &seqs),
                "backfill",
            )?;
            status.cursor = report.cursor;
            status.complete = report.complete;
            if pulled < batch {
                ok(settle_backfill(&mut dev.conn, dev.dir.path()), "settle")?;
                break;
            }
        }
        Ok(())
    }

    /// A transport without positions, in any order, with repeats.
    fn gossip(
        &mut self,
        from: usize,
        to: usize,
        pick: u64,
        dup: bool,
    ) -> Result<(), TestCaseError> {
        if from == to || !self.devices[from].online || !self.devices[to].online {
            return Ok(());
        }
        let mut rng = Rng::new(pick);
        let mut events: Vec<EventRow> = log_of(&self.devices[from].conn)?
            .into_iter()
            .filter(|_| rng.next().is_multiple_of(2))
            .collect();
        rng.shuffle(&mut events);
        if dup {
            let again: Vec<EventRow> = events.iter().take(3).cloned().collect();
            events.extend(again);
        }
        if events.is_empty() {
            return Ok(());
        }
        self.deliver(to, &events)
    }

    fn deliver(&mut self, d: usize, events: &[EventRow]) -> Result<(), TestCaseError> {
        self.wall(d);
        self.observe(d, events);
        let dev = &mut self.devices[d];
        ok(
            events::apply_remote_events_inner(&mut dev.conn, dev.dir.path(), events, None),
            "deliver",
        )?;
        Ok(())
    }

    // ── Device lifecycle ────────────────────────────────────────────────────

    fn rebuild(&mut self, d: usize) -> Result<(), TestCaseError> {
        self.wall(d);
        if ok(
            checkpoints::log_complete(&self.devices[d].conn),
            "log complete",
        )? {
            ok(
                rebuild_projections_inner(&mut self.devices[d].conn),
                "rebuild",
            )?;
        }
        Ok(())
    }

    fn checkpoint(&mut self, d: usize) -> Result<(), TestCaseError> {
        self.wall(d);
        let cursor = self.cursor(d, "events")?;
        let dev = &mut self.devices[d];
        if ok(events::projections_stale_conn(&dev.conn), "stale")? || log_of(&dev.conn)?.is_empty()
        {
            return Ok(());
        }
        let cursor = (cursor > 0).then_some(cursor);
        ok(
            create_checkpoint(&mut dev.conn, dev.dir.path(), "local", cursor),
            "checkpoint",
        )?;
        Ok(())
    }

    /// `publishIfDue`'s cut and upload. A device holding events the relay
    /// lacks beyond its own unpushed ones (received over the order-free
    /// transport) is not mailbox-exact; one transport per account means the
    /// engine never sees that, so neither does this model.
    fn publish(&mut self, d: usize) -> Result<(), TestCaseError> {
        if !self.devices[d].online {
            return Ok(());
        }
        self.wall(d);
        let held = log_of(&self.devices[d].conn)?;
        if held.iter().any(|ev| !self.relay_seq.contains_key(&ev.id)) {
            return Ok(());
        }
        let dev = &mut self.devices[d];
        let info = match create_publish_checkpoint(&mut dev.conn, dev.dir.path()) {
            Ok(info) => info,
            Err(e) if e.code == checkpoints::CODE_SYNC_CHECKPOINT_PRECONDITION => return Ok(()),
            Err(e) => return Err(fail(format!("publish: {} ({})", e.message, e.code))),
        };
        let file = dev
            .dir
            .path()
            .join("blobs")
            .join(blob_file_name(&info.blob_key));
        let bytes = std::fs::read(&file).map_err(|e| fail(format!("checkpoint file: {e}")))?;
        ok(
            mark_checkpoint_published(&dev.conn, info.id),
            "mark published",
        )?;
        self.published = Some((info.blob_key, bytes));
        Ok(())
    }

    fn backup(&mut self, d: usize) -> Result<(), TestCaseError> {
        let log = log_of(&self.devices[d].conn)?;
        self.backups.push(log);
        Ok(())
    }

    /// A wiped device set up again: a full restore of a backup (its events
    /// join the empty log as never-sent local events, then one replay — the
    /// desktop's `restore_rows`), the account adoption and verify phase of
    /// a fresh connection, then the bootstrap from the published checkpoint.
    fn reinstall(
        &mut self,
        d: usize,
        backup: Option<u8>,
        bootstrap: bool,
    ) -> Result<(), TestCaseError> {
        let generation = self.devices[d].generation + 1;
        let skew = self.devices[d].skew;
        let online = self.devices[d].online;
        self.devices[d] = Device::new(d, generation, skew)?;
        self.devices[d].online = online;
        self.wall(d);
        if let Some(archive) = backup.and_then(|k| choose(&self.backups, k)) {
            let dev = &mut self.devices[d];
            let tx = sql(dev.conn.transaction())?;
            let mut archive = archive;
            archive.sort_by(|a, b| a.id.cmp(&b.id));
            for ev in &archive {
                ok(
                    events::insert_event_row(&tx, ev, events::EventSource::Local),
                    "restore event",
                )?;
            }
            ok(events::replay_into(&tx), "restore replay")?;
            sql(tx.execute("DELETE FROM projection_checkpoints", []))?;
            sql(tx.commit())?;
        }
        if !online {
            return Ok(());
        }
        self.verify(d)?;
        if let (true, Some((key, bytes))) = (bootstrap, self.published.clone()) {
            let dev = &mut self.devices[d];
            let blobs = dev.dir.path().join("blobs");
            std::fs::create_dir_all(&blobs).map_err(|e| fail(e.to_string()))?;
            let name = blob_file_name(&key);
            std::fs::write(blobs.join(&name), &bytes).map_err(|e| fail(e.to_string()))?;
            let sha = format!("{:x}", Sha256::digest(&bytes));
            ok(
                register_blob_inner(
                    &dev.conn,
                    &key,
                    Some("application/vnd.sqlite3"),
                    bytes.len() as i64,
                    sha,
                    &BlobPlace::Library,
                ),
                "register snapshot",
            )?;
            match restore_bootstrap_checkpoint(&mut dev.conn, dev.dir.path(), &key) {
                Ok(info) => {
                    let now = self.wall(d);
                    self.devices[d].clock.observe(&info.hlc, now);
                }
                Err(e)
                    if e.code == checkpoints::CODE_SYNC_CHECKPOINT_PRECONDITION
                        || e.code == checkpoints::CODE_SYNC_CHECKPOINT_MISMATCH => {}
                Err(e) => return Err(fail(format!("bootstrap: {} ({})", e.message, e.code))),
            }
        }
        Ok(())
    }

    // ── Steps and checks ────────────────────────────────────────────────────

    fn step(&mut self, op: &Op) -> Result<Vec<usize>, TestCaseError> {
        Ok(match op {
            Op::Tick(seconds) => {
                self.now += *seconds as i64 * 1000;
                vec![]
            }
            Op::Skew(dev, minutes) => {
                let d = self.dev(*dev);
                self.devices[d].skew = *minutes as i64 * 60_000;
                vec![]
            }
            Op::Offline(dev, offline) => {
                let d = self.dev(*dev);
                self.devices[d].online = !offline;
                vec![]
            }
            Op::Cmd(dev, cmd) => {
                let d = self.dev(*dev);
                self.command(d, cmd)?;
                vec![d]
            }
            Op::Push {
                dev,
                limit,
                upload,
                lose_ack,
            } => {
                let d = self.dev(*dev);
                self.push(d, *limit as i64, *upload, *lose_ack)?;
                vec![d]
            }
            Op::Pull {
                dev,
                page,
                pages,
                crash,
            } => {
                let d = self.dev(*dev);
                self.pull(d, *page as usize, *pages as usize, *crash)?;
                vec![d]
            }
            Op::Gossip {
                from,
                to,
                pick,
                dup,
            } => {
                let (from, to) = (self.dev(*from), self.dev(*to));
                self.gossip(from, to, *pick, *dup)?;
                vec![to]
            }
            Op::Rebuild(dev) => {
                let d = self.dev(*dev);
                self.rebuild(d)?;
                vec![d]
            }
            Op::Checkpoint(dev) => {
                let d = self.dev(*dev);
                self.checkpoint(d)?;
                vec![d]
            }
            Op::Publish(dev) => {
                let d = self.dev(*dev);
                self.publish(d)?;
                vec![d]
            }
            Op::Backup(dev) => {
                let d = self.dev(*dev);
                self.backup(d)?;
                vec![]
            }
            Op::Reinstall {
                dev,
                backup,
                bootstrap,
            } => {
                let d = self.dev(*dev);
                self.reinstall(d, *backup, *bootstrap)?;
                vec![d]
            }
            Op::Backfill(dev, pages) => {
                let d = self.dev(*dev);
                self.backfill(d, *pages as usize)?;
                vec![d]
            }
        })
    }

    /// (d) Rebuild equivalence: the live projections are what a replay of
    /// the device's own log produces — unless the store knows they are not
    /// (stale after a deferred merge, or a log still backfilling).
    fn check_rebuild(&self, d: usize, context: &str) -> Result<(), TestCaseError> {
        self.wall(d);
        let conn = &self.devices[d].conn;
        if !ok(checkpoints::log_complete(conn), "log complete")?
            || ok(events::projections_stale_conn(conn), "stale")?
        {
            return Ok(());
        }
        let live = snapshot(conn)?;
        let replay = replayed(conn)?;
        match difference(&live, &replay) {
            None => Ok(()),
            Some(diff) => Err(fail(format!(
                "{context}: device {} live projections differ from a replay of its log (left = live)\n{diff}",
                self.devices[d].id
            ))),
        }
    }

    /// (e) The device's own local layer survived whatever replaced its
    /// projections, and only its own.
    fn check_local_layer(&self, d: usize, context: &str) -> Result<(), TestCaseError> {
        let dev = &self.devices[d];
        let rows: Vec<(String, Option<String>, Option<String>)> = sql(dev
            .conn
            .prepare("SELECT id, parts_json, error FROM ai_messages ORDER BY id")
            .and_then(|mut stmt| {
                stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                    .collect()
            }))?;
        for (id, parts, error) in rows {
            if error.is_some() {
                if !dev.stubs.contains(&id) {
                    return Err(fail(format!(
                        "{context}: device {} shows a failed turn it never saved: {id}",
                        dev.id
                    )));
                }
            } else if let Some(saved) = dev.presented.get(&id) {
                if parts.as_deref() != Some(saved.as_str()) {
                    return Err(fail(format!(
                        "{context}: device {} lost the parts it saved for {id}: {parts:?}",
                        dev.id
                    )));
                }
            }
        }
        if !ok(events::projections_stale_conn(&dev.conn), "stale")? {
            let held: i64 = sql(dev.conn.query_row(
                "SELECT COUNT(*) FROM projection_local_layer",
                [],
                |row| row.get(0),
            ))?;
            if held != 0 {
                return Err(fail(format!(
                    "{context}: device {} still holds {held} local values with settled projections",
                    dev.id
                )));
            }
        }
        Ok(())
    }

    /// Everything everyone holds reaches everyone: devices come online, close
    /// their reading sessions, finish backfills, push and pull until the
    /// relay is quiet; then the order-free transport delivers what never
    /// reached the relay (events only a wiped device had pushed sideways).
    fn quiesce(&mut self) -> Result<(), TestCaseError> {
        for d in 0..self.devices.len() {
            self.devices[d].online = true;
            self.flush_sessions(d)?;
        }
        for _round in 0..20 {
            let mut moved = 0;
            for d in 0..self.devices.len() {
                self.backfill(d, 1000)?;
                while self.push(d, 50, true, false)? > 0 {
                    moved += 1;
                }
            }
            for d in 0..self.devices.len() {
                moved += self.pull(d, 50, 1000, false)?;
            }
            if moved == 0 {
                break;
            }
        }
        let mut union: BTreeMap<String, EventRow> = BTreeMap::new();
        for dev in &self.devices {
            for ev in log_of(&dev.conn)? {
                union.entry(ev.id.clone()).or_insert(ev);
            }
        }
        for d in 0..self.devices.len() {
            let held: BTreeSet<String> = log_of(&self.devices[d].conn)?
                .into_iter()
                .map(|e| e.id)
                .collect();
            let mut missing: Vec<EventRow> = union
                .values()
                .filter(|e| !held.contains(&e.id))
                .cloned()
                .collect();
            if !missing.is_empty() {
                self.rng.shuffle(&mut missing);
                self.deliver(d, &missing)?;
            }
            self.wall(d);
            let dev = &mut self.devices[d];
            ok(
                events::finalize_staged_events_inner(&mut dev.conn, dev.dir.path()),
                "finalize",
            )?;
            if let Some(status) = ok(backfill_status(&dev.conn), "backfill status")? {
                return Err(fail(format!(
                    "device {} still backfilling after quiesce: {status:?}",
                    dev.id
                )));
            }
        }
        Ok(())
    }

    /// A store that only ever received `events`, in `batches` random runs.
    fn fresh_store(
        &mut self,
        events: &[EventRow],
        staged: bool,
    ) -> Result<(Connection, tempfile::TempDir), TestCaseError> {
        dormant::set_wall_now_for_test(Some(self.now));
        let mut conn = migrated_conn();
        let dir = tempfile::tempdir().map_err(|e| fail(e.to_string()))?;
        let mut shuffled = events.to_vec();
        self.rng.shuffle(&mut shuffled);
        let mut rest = &shuffled[..];
        while !rest.is_empty() {
            let take = 1 + self.rng.below(rest.len().min(12));
            let (batch, tail) = rest.split_at(take);
            if staged {
                ok(
                    events::stage_remote_events_inner(&mut conn, dir.path(), batch, None),
                    "stage",
                )?;
            } else {
                ok(
                    events::apply_remote_events_inner(&mut conn, dir.path(), batch, None),
                    "apply",
                )?;
            }
            rest = tail;
        }
        ok(
            events::finalize_staged_events_inner(&mut conn, dir.path()),
            "finalize",
        )?;
        Ok((conn, dir))
    }
}

// ─── The documented semantics, as an oracle ──────────────────────────────────

/// (e) Nothing lost, nothing resurrected: what the merged log, read in HLC
/// order under the documented rules, says must and must not exist.
fn check_semantics(conn: &Connection, log: &[EventRow]) -> Result<(), TestCaseError> {
    let mut sorted: Vec<&EventRow> = log.iter().collect();
    sorted.sort_by_key(|ev| hlc_key(ev));
    let s = |ev: &EventRow, key: &str| {
        ev.payload
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };

    // A removal is void when a later restore of its book is in the log.
    let restores: Vec<(String, (i64, i64, String))> = sorted
        .iter()
        .filter(|ev| ev.event_type == "book.restored")
        .map(|ev| (s(ev, "bookId"), hlc_key(ev)))
        .collect();
    let voided = |ev: &EventRow| {
        let book = s(ev, "bookId");
        let at = hlc_key(ev);
        restores
            .iter()
            .any(|(kept, when)| *kept == book && *when > at)
    };
    let mut alias: BTreeMap<String, String> = BTreeMap::new();
    let resolve = |alias: &BTreeMap<String, String>, id: &str| {
        alias.get(id).cloned().unwrap_or_else(|| id.to_string())
    };
    let mut books = BTreeSet::new();
    let mut merged_books = BTreeSet::new();
    let mut collections = BTreeSet::new();
    // Each live annotation and bookmark, with the book it is on now: it lands
    // only on a book that exists at its place in the log, then follows that
    // book through merges and goes with it.
    let mut children: BTreeMap<String, (&str, String)> = BTreeMap::new();
    let mut preferences: BTreeMap<String, Value> = BTreeMap::new();
    // Each plugin document: its text and the day it was written.
    let mut documents: BTreeMap<String, (String, String)> = BTreeMap::new();
    // Per book: every observation (wall, counter or -1) a session reported.
    let mut observations: BTreeMap<String, Vec<(i64, i64)>> = BTreeMap::new();
    for ev in &sorted {
        match ev.event_type.as_str() {
            "book.imported" => {
                books.insert(s(ev, "bookId"));
            }
            "book.removed" => {
                if voided(ev) {
                    continue;
                }
                // It removes the record it names; a merged-away one is gone
                // already, and its keeper stays.
                let book = s(ev, "bookId");
                children.retain(|_, (_, on)| *on != book);
                books.remove(&book);
            }
            "book.merged" => {
                let keep = resolve(&alias, &s(ev, "keepId"));
                let merged = s(ev, "mergedId");
                merged_books.insert(keep.clone());
                merged_books.insert(merged.clone());
                // A merge joins two live records; otherwise it changes nothing.
                if keep != merged && books.contains(&keep) && books.contains(&merged) {
                    for (_, on) in children.values_mut() {
                        if *on == merged {
                            *on = keep.clone();
                        }
                    }
                    for target in alias.values_mut() {
                        if *target == merged {
                            *target = keep.clone();
                        }
                    }
                    alias.insert(merged.clone(), keep);
                    books.remove(&merged);
                }
            }
            "collection.created" => {
                collections.insert(s(ev, "collectionId"));
            }
            "collection.removed" => {
                collections.remove(&s(ev, "collectionId"));
            }
            "highlight.created" | "note.created" | "bookmark.created" => {
                let (key, table) = match ev.event_type.as_str() {
                    "highlight.created" => ("highlightId", "annotations"),
                    "note.created" => ("noteId", "annotations"),
                    _ => ("bookmarkId", "bookmarks"),
                };
                let book = resolve(&alias, &s(ev, "bookId"));
                if books.contains(&book) {
                    children.insert(s(ev, key), (table, book));
                }
            }
            "highlight.removed" => {
                children.remove(&s(ev, "highlightId"));
            }
            "note.removed" => {
                children.remove(&s(ev, "noteId"));
            }
            "bookmark.removed" => {
                children.remove(&s(ev, "bookmarkId"));
            }
            "preference.changed" => {
                preferences.insert(s(ev, "key"), ev.payload["value"].clone());
            }
            "pluginDocument.put" => {
                let at = ev.created_at.clone().unwrap_or_default();
                let written = documents.get(&s(ev, "id")).map(|(_, at)| at.clone());
                if written.is_none_or(|before| at >= before) {
                    documents.insert(s(ev, "id"), (s(ev, "json"), at));
                }
            }
            "pluginDocument.removed" => {
                documents.remove(&s(ev, "id"));
            }
            "book.sessionRecorded" => {
                if let Some(progress) = ev.payload.get("progress").filter(|p| p.is_object()) {
                    let at = progress["observedAt"].as_i64().unwrap_or_default();
                    let counter = progress["observedCounter"].as_i64().unwrap_or(-1);
                    observations
                        .entry(resolve(&alias, &s(ev, "bookId")))
                        .or_default()
                        .push((at, counter));
                }
            }
            _ => {}
        }
    }

    let held = |query: &str| -> Result<BTreeSet<String>, TestCaseError> {
        Ok(ids(conn, query)?.into_iter().collect())
    };
    let compare = |what: &str,
                   expected: &BTreeSet<String>,
                   actual: &BTreeSet<String>|
     -> Result<(), TestCaseError> {
        if expected == actual {
            return Ok(());
        }
        Err(fail(format!(
            "{what}: the log says {:?} should exist, the projection holds {:?}",
            expected.difference(actual).collect::<Vec<_>>(),
            actual.difference(expected).collect::<Vec<_>>(),
        )))
    };
    compare("books", &books, &held("SELECT id FROM books")?)?;
    compare(
        "collections",
        &collections,
        &held("SELECT id FROM collections")?,
    )?;
    compare(
        "plugin documents",
        &documents
            .iter()
            .map(|(id, (text, at))| format!("{id} {text} {at}"))
            .collect(),
        &held("SELECT id || ' ' || json || ' ' || updated_at FROM synced_plugin_documents")?,
    )?;
    for table in ["annotations", "bookmarks"] {
        let expected: BTreeSet<String> = children
            .iter()
            .filter(|(_, (t, _))| *t == table)
            .map(|(id, _)| id.clone())
            .collect();
        compare(table, &expected, &held(&format!("SELECT id FROM {table}"))?)?;
    }
    for table in [
        "annotations",
        "bookmarks",
        "book_tags",
        "book_metadata",
        "book_covers",
        "chapter_digests",
    ] {
        let orphans = held(&format!(
            "SELECT DISTINCT book_id FROM {table} WHERE book_id NOT IN (SELECT id FROM books)"
        ))?;
        if !orphans.is_empty() {
            return Err(fail(format!(
                "{table} rows hang off removed books {orphans:?}"
            )));
        }
    }
    let lost = held("SELECT id FROM books WHERE collection_id IS NOT NULL AND collection_id NOT IN (SELECT id FROM collections)")?;
    if !lost.is_empty() {
        return Err(fail(format!(
            "books {lost:?} are filed in a removed collection"
        )));
    }
    for (key, value) in &preferences {
        let stored: String = sql(conn.query_row(
            "SELECT value_json FROM synced_preferences WHERE key = ?1",
            [key],
            |row| row.get(0),
        ))?;
        if serde_json::from_str::<Value>(&stored).ok().as_ref() != Some(value) {
            return Err(fail(format!(
                "preference {key}: last written {value}, projected {stored}"
            )));
        }
    }
    for (book, seen) in &observations {
        if !books.contains(book) || merged_books.contains(book) {
            continue;
        }
        let newest = seen.iter().max().copied().unwrap_or_default();
        if seen.iter().filter(|o| **o == newest).count() > 1 {
            continue; // a tie the position comparison decides
        }
        let (at, counter): (Option<i64>, Option<i64>) = sql(conn.query_row(
            "SELECT progress_observed_at, progress_observed_counter FROM books WHERE id = ?1",
            [book],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ))?;
        if (at, counter.unwrap_or(-1)) != (Some(newest.0), newest.1) {
            return Err(fail(format!(
                "book {book}: the last observed position is {newest:?}, the projection keeps {at:?}/{counter:?}"
            )));
        }
    }
    let dormant = held("SELECT event_id || ' ' || reason || ' ' || detail FROM dormant_events")?;
    if !dormant.is_empty() {
        return Err(fail(format!("valid events left dormant: {dormant:?}")));
    }
    Ok(())
}

// ─── Running a scenario ──────────────────────────────────────────────────────

fn run_scenario(scenario: &Scenario) -> Result<(), TestCaseError> {
    let result = run_scenario_inner(scenario);
    dormant::set_wall_now_for_test(None);
    result
}

fn run_scenario_inner(scenario: &Scenario) -> Result<(), TestCaseError> {
    let mut world = World::new(scenario)?;
    if scenario.genesis > 0 {
        for _ in 0..scenario.genesis {
            world.import(0, None)?;
        }
        world.command(0, &Cmd::CreateCollection(0))?;
        world.push(0, 100, true, false)?;
        for d in 1..world.devices.len() {
            world.pull(d, 50, 100, false)?;
        }
    }
    for (index, op) in scenario.ops.iter().enumerate() {
        let touched = world
            .step(op)
            .map_err(|e| fail(format!("step {index} {op:?}: {e}")))?;
        for d in touched {
            world.check_rebuild(d, &format!("after step {index} {op:?}"))?;
            world.check_local_layer(d, &format!("after step {index} {op:?}"))?;
        }
    }
    world.quiesce()?;

    // (a) Convergence: one log, one set of projections.
    let logs: Vec<BTreeSet<String>> = world
        .devices
        .iter()
        .map(|dev| log_of(&dev.conn).map(|log| log.into_iter().map(|e| e.id).collect()))
        .collect::<Result<_, _>>()?;
    for (d, log) in logs.iter().enumerate().skip(1) {
        if log != &logs[0] {
            return Err(fail(format!(
                "device {d} holds a different log after a full exchange"
            )));
        }
    }
    let reference = snapshot(&world.devices[0].conn)?;
    for d in 0..world.devices.len() {
        world.check_rebuild(d, "after the full exchange")?;
        world.check_local_layer(d, "after the full exchange")?;
        let other = snapshot(&world.devices[d].conn)?;
        if let Some(diff) = difference(&reference, &other) {
            return Err(fail(format!(
                "devices {} and {} diverge after a full exchange (left = {})\n{diff}",
                world.devices[0].id, world.devices[d].id, world.devices[0].id
            )));
        }
    }

    // (b) Order independence: the same events, shuffled and batched at
    // random, applied incrementally or staged, from an empty store.
    let log = log_of(&world.devices[0].conn)?;
    for staged in [false, true] {
        let (fresh, _dir) = world.fresh_store(&log, staged)?;
        if let Some(diff) = difference(&reference, &snapshot(&fresh)?) {
            return Err(fail(format!(
                "the same events in another order (staged: {staged}) give other projections (left = device)\n{diff}"
            )));
        }
    }

    // (c) Idempotence: everything delivered again changes nothing.
    world.wall(0);
    let mut again = log.clone();
    world.rng.shuffle(&mut again);
    let dev = &mut world.devices[0];
    let report = ok(
        events::apply_remote_events_inner(&mut dev.conn, dev.dir.path(), &again, None),
        "redeliver",
    )?;
    if report.appended != 0 {
        return Err(fail(format!(
            "redelivery appended {} events",
            report.appended
        )));
    }
    if let Some(diff) = difference(&reference, &snapshot(&dev.conn)?) {
        return Err(fail(format!("redelivery changed the projections\n{diff}")));
    }

    // (e) The documented rules, from the log alone.
    check_semantics(&world.devices[0].conn, &log)
}

fn max_ops() -> usize {
    std::env::var("SYNC_MODEL_MAX_OPS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MAX_OPS)
}

#[test]
fn random_devices_and_schedules_converge_on_the_documented_state() {
    let mut config = Config::default();
    if std::env::var_os("PROPTEST_CASES").is_none() {
        config.cases = DEFAULT_CASES;
    }
    // Shrunk failures become the explicit regressions below, not a file.
    config.failure_persistence = Some(Box::new(FileFailurePersistence::Off));
    // Scenarios are long; give shrinking room to reach a minimal one.
    config.max_shrink_iters = config.max_shrink_iters.max(8192);
    let mut runner = TestRunner::new(config);
    match runner.run(&scenario_strategy(max_ops()), |scenario| {
        run_scenario(&scenario)
    }) {
        Ok(()) => {}
        Err(TestError::Fail(reason, scenario)) => {
            panic!("{reason}\n\nminimal scenario:\n{scenario:#?}")
        }
        Err(other) => panic!("{other}"),
    }
}
