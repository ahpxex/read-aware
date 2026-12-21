// One device in a mixed-version sync run, and the relay between devices.
//
// Shared by both sides of `crates/store/tests/mixed_version/run.sh`: the
// current build's `mixed_version_sync.rs` includes it, and the run copies it
// into a checkout of a release tag next to that era's entry file
// (`old_v*.rs`), where it compiles against that release's store. So it uses
// only store APIs every release from v0.6.12 on has, and the one that
// changed shape (the outbox query, which gained a stamp cursor in v0.7.1) is
// the entry file's `outbox_page`.
//
// What crosses between devices is what crosses in the app: each event as the
// sending store's outbox serializes it (the JSON the web engine seals into
// the envelope and the receiver's engine opens and hands to the receiving
// store's `apply_remote_events`). The relay is a mailbox file of those events
// numbered in arrival order, deduplicated by id like the relay's mailbox. The
// pull mirrors the web engine's (`apps/web/src/platform/sync/sync-engine.ts`
// `pullOnce`): heal staged events first, pages of 200 applied with their
// seqs, staging after a replayed full page and one finalize at the end, and
// the cursor committed per page through the store. Book files are not moved:
// a push marks them uploaded, as the engine does once their bytes are on the
// relay, and a receiving device downloads them lazily, which no projection
// waits for.
use read_aware_store::error::CommandError;
use read_aware_store::storage::*;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// The engine's batch: pushes and pull pages.
const PAGE: usize = 200;
const EVENTS_FEED: &str = "events";

/// The shared mailbox: `relay.jsonl`, one `{"seq", "event"}` per line.
struct Relay {
    path: PathBuf,
}

impl Relay {
    fn at(work: &Path) -> Self {
        Relay {
            path: work.join("relay.jsonl"),
        }
    }

    fn records(&self) -> Vec<(i64, Value)> {
        let Ok(text) = std::fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        text.lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| {
                let record: Value = serde_json::from_str(line).expect("relay record");
                (record["seq"].as_i64().unwrap(), record["event"].clone())
            })
            .collect()
    }

    /// Append a batch; an id the mailbox already holds keeps its seq.
    fn append(&self, events: &[Value]) -> Vec<(String, i64)> {
        let held = self.records();
        let mut next = held.last().map(|(seq, _)| *seq).unwrap_or(0);
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .unwrap();
        let mut assigned = Vec::new();
        for event in events {
            let id = event["id"].as_str().unwrap().to_string();
            if let Some((seq, _)) = held.iter().find(|(_, e)| e["id"] == event["id"]) {
                assigned.push((id, *seq));
                continue;
            }
            next += 1;
            writeln!(file, "{}", json!({"seq": next, "event": event})).unwrap();
            assigned.push((id, next));
        }
        assigned
    }

    fn after(&self, seq: i64, limit: usize) -> Vec<(i64, Value)> {
        self.records()
            .into_iter()
            .filter(|(s, _)| *s > seq)
            .take(limit)
            .collect()
    }
}

/// What one pull did.
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PullOutcome {
    pages: usize,
    appended: usize,
    replayed: bool,
    /// The page the store refused, which stops the pull and keeps the cursor
    /// before it: an old build's merge failing on an event it cannot read.
    stalled: Option<Stall>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Stall {
    /// The first relay seq of the refused page.
    seq: i64,
    code: String,
    message: String,
}

struct Peer {
    dir: PathBuf,
    db: Db,
    device: String,
    /// Event ids are `<prefix>-<n>`.
    prefix: String,
    count: usize,
    /// The last stamp handed out, which a batch of drafts committed together
    /// must not repeat.
    last: (i64, i64),
    _lock: StoreLock,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// The aggregate a write names, as the web domain layer stamps it.
fn aggregate_of(event_type: &str) -> Option<(&'static str, &'static str)> {
    Some(match event_type.split('.').next().unwrap() {
        "book" => ("book", "bookId"),
        "collection" => ("collection", "collectionId"),
        "highlight" => ("highlight", "highlightId"),
        "note" => ("note", "noteId"),
        "ask" => ("ask", "askId"),
        "bookmark" => ("bookmark", "bookmarkId"),
        "aiConversation" | "aiMessage" => ("conversation", "conversationId"),
        "memory" => ("memory", "memoryId"),
        "preference" => ("preference", "key"),
        "entity" => ("entity", "entityId"),
        "userFont" => ("userFont", "fontId"),
        "reminder" => ("reminder", "reminderId"),
        "tag" => ("tag", "name"),
        _ => return None,
    })
}

impl Peer {
    /// Open (or create) the library in `dir` the way the app and `ra` do.
    fn open(dir: &Path, prefix: &str) -> Self {
        let lock = StoreLock::acquire(dir, Wait::Fail).expect("store lock");
        let conn = init_db(dir, &lock, Wait::Fail).expect("init_db");
        let device = ensure_local_device(&conn).unwrap();
        let count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM domain_events WHERE id LIKE ?1 || '-%'",
                params![prefix],
                |r| r.get::<_, i64>(0),
            )
            .unwrap() as usize;
        Peer {
            dir: dir.to_path_buf(),
            db: Db::new(conn),
            device,
            prefix: prefix.to_string(),
            count,
            last: (0, 0),
            _lock: lock,
        }
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, rusqlite::Connection> {
        self.db.0.lock().unwrap()
    }

    /// A local write's stamp: the wall clock, or just past every stamp the
    /// log holds and this device handed out, as the frontend's HLC observes
    /// what it pulled.
    fn stamp(&mut self) -> Hlc {
        let logged: (i64, i64) = self
            .conn()
            .query_row(
                "SELECT hlc_wall_ms, hlc_counter FROM domain_events
                  ORDER BY hlc_wall_ms DESC, hlc_counter DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .unwrap()
            .unwrap_or((0, 0));
        let (wall, counter) = logged.max(self.last);
        let now = now_ms();
        let (wall_ms, counter) = if now > wall {
            (now, 0)
        } else {
            (wall, counter + 1)
        };
        self.last = (wall_ms, counter);
        Hlc {
            wall_ms,
            counter,
            device_id: self.device.clone(),
        }
    }

    fn event(&mut self, event_type: &str, origin: &str, payload: Value) -> EventRow {
        self.count += 1;
        let aggregate = aggregate_of(event_type);
        EventRow {
            id: format!("{}-{:04}", self.prefix, self.count),
            event_type: event_type.to_string(),
            hlc: self.stamp(),
            schema_version: Some(1),
            aggregate_type: aggregate.map(|(kind, _)| kind.to_string()),
            aggregate_id: aggregate
                .and_then(|(_, key)| payload.get(key).and_then(Value::as_str).map(str::to_string)),
            actor_id: Some("local".to_string()),
            origin: Some(origin.to_string()),
            created_at: None,
            payload,
        }
    }

    /// `commit_events`, one write at a time so each gets its own stamp.
    fn commit(&mut self, drafts: Vec<(&str, &str, Value)>) {
        for (event_type, origin, payload) in drafts {
            let event = self.event(event_type, origin, payload);
            commit_events_inner(&mut self.conn(), &[event])
                .unwrap_or_else(|e| panic!("commit {event_type}: {} {}", e.code, e.message));
        }
    }

    /// A roaming setting: the KV write and its `preference.changed` event in
    /// one transaction (`set_kv_batch_with_preferences`).
    fn save_roaming(&mut self, key: &str, value: Value) {
        let event = self.event(
            "preference.changed",
            "user",
            json!({"key": key, "value": value}),
        );
        set_kv_batch_with_preferences_inner(
            &mut self.conn(),
            vec![(key.into(), Some(value.to_string()))],
            &[event],
        )
        .unwrap();
    }

    /// One push pass: the book files the outbox waits for are uploaded, then
    /// every pushable event goes up in batches and is acknowledged with its
    /// seq. `outbox_page` is the era's outbox query.
    fn push(
        &mut self,
        relay: &Relay,
        outbox_page: fn(&rusqlite::Connection, i64) -> Result<Vec<EventRow>, CommandError>,
    ) -> usize {
        let blobs: Vec<String> = sync_outbox_blobs_inner(&self.conn(), 100_000)
            .unwrap()
            .into_iter()
            .map(|task| task.key)
            .collect();
        sync_mark_blobs_inner(&mut self.conn(), &blobs, "synced", None).unwrap();
        let mut pushed = 0;
        loop {
            let batch = outbox_page(&self.conn(), PAGE as i64).unwrap();
            if batch.is_empty() {
                return pushed;
            }
            let wire: Vec<Value> = batch
                .iter()
                .map(|event| serde_json::to_value(event).unwrap())
                .collect();
            let assigned = relay.append(&wire);
            sync_mark_events_pushed_inner(&mut self.conn(), &assigned).unwrap();
            pushed += batch.len();
        }
    }

    fn cursor(&self) -> i64 {
        sync_cursor_get_inner(&self.conn(), EVENTS_FEED)
            .unwrap()
            .and_then(|cursor| cursor.remote_cursor)
            .map(|seq| seq.parse().unwrap())
            .unwrap_or(0)
    }

    /// One pull pass, as the web engine runs it.
    fn pull(&mut self, relay: &Relay) -> PullOutcome {
        let mut outcome = PullOutcome::default();
        finalize_staged_events_inner(&mut self.conn(), &self.dir).unwrap();
        let mut staging = false;
        loop {
            let page = relay.after(self.cursor(), PAGE);
            if page.is_empty() {
                break;
            }
            let seqs: Vec<i64> = page.iter().map(|(seq, _)| *seq).collect();
            let events: Vec<EventRow> = page
                .iter()
                .map(|(_, event)| serde_json::from_value(event.clone()).expect("an event row"))
                .collect();
            let merged = if staging {
                stage_remote_events_inner(&mut self.conn(), &self.dir, &events, Some(&seqs))
                    .map(|appended| (appended, false))
            } else {
                apply_remote_events_inner(&mut self.conn(), &self.dir, &events, Some(&seqs))
                    .map(|report| (report.appended, report.replayed))
            };
            match merged {
                Ok((appended, replayed)) => {
                    outcome.appended += appended;
                    outcome.replayed |= replayed;
                    if replayed && page.len() == PAGE {
                        staging = true;
                    }
                }
                Err(error) => {
                    outcome.stalled = Some(Stall {
                        seq: seqs[0],
                        code: error.code.clone(),
                        message: error.message.clone(),
                    });
                    break;
                }
            }
            outcome.pages += 1;
            let last = events
                .iter()
                .map(|e| &e.hlc)
                .max_by_key(|h| (h.wall_ms, h.counter, h.device_id.clone()));
            sync_cursor_set_inner(
                &self.conn(),
                &SyncCursor {
                    feed_name: EVENTS_FEED.to_string(),
                    remote_cursor: Some(seqs.last().unwrap().to_string()),
                    hlc: last.cloned(),
                },
            )
            .unwrap();
            if page.len() < PAGE {
                break;
            }
        }
        if staging {
            finalize_staged_events_inner(&mut self.conn(), &self.dir).unwrap();
        }
        outcome
    }

    /// Projections equal a replay of this device's own log.
    fn verify(&self) -> VerifyReport {
        verify_inner(&self.db).unwrap()
    }

    /// Events this device holds without their effect, by reason (a table
    /// that only exists from v0.7.1 on).
    fn dormant(&self) -> Vec<(String, String, String)> {
        let conn = self.conn();
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dormant_events')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        if !exists {
            return Vec::new();
        }
        let mut stmt = conn
            .prepare(
                "SELECT d.event_id, e.type, d.reason FROM dormant_events d
                   JOIN domain_events e ON e.id = d.event_id
                  ORDER BY e.hlc_wall_ms, e.hlc_counter, e.hlc_device",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    /// The events this device logged.
    fn log_ids(&self) -> std::collections::BTreeSet<String> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id FROM domain_events").unwrap();
        let ids = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        ids
    }
}

/// `sha256:<hex>` of a file: a range's contentVersion.
fn content_version(path: &Path) -> String {
    use sha2::Digest as _;
    let digest = sha2::Sha256::digest(std::fs::read(path).unwrap());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}

/// The run's working directory, books and the release under test.
struct Run {
    work: PathBuf,
    books: PathBuf,
    tag: String,
}

impl Run {
    fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is unset"));
        Run {
            work: PathBuf::from(var("RA_MIXED_WORK")),
            books: PathBuf::from(var("RA_MIXED_BOOKS")),
            tag: var("RA_MIXED_TAG"),
        }
    }

    fn relay(&self) -> Relay {
        Relay::at(&self.work)
    }

    fn old_dir(&self) -> PathBuf {
        self.work.join("old")
    }

    fn new_dir(&self) -> PathBuf {
        self.work.join("new")
    }

    /// Facts one side hands the other: ids it learned, outcomes it saw.
    fn record(&self, name: &str, value: &Value) {
        std::fs::write(
            self.work.join(format!("{name}.json")),
            serde_json::to_string_pretty(value).unwrap(),
        )
        .unwrap();
    }

    fn recorded(&self, name: &str) -> Value {
        serde_json::from_slice(&std::fs::read(self.work.join(format!("{name}.json"))).unwrap())
            .unwrap()
    }
}
