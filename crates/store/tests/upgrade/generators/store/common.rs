// The part of the store-era generators every release since v0.6.12 shares.
//
// Not compiled in this repository: `generate.sh` copies this directory into a
// checkout of the release tag as `crates/store/tests/upgrade_fixture_gen/`, and
// the era's entry file (`generators/store_v*.rs`) as
// `crates/store/tests/upgrade_fixture_gen.rs`, an integration test of that
// release's store crate. The entry file `include!`s this file.
//
// The books are already in the library: `generate.sh` imported them with the
// release's own `ra import`. Everything else goes in the way the desktop app
// writes it, through the store functions its IPC commands wrap: domain events
// through `commit_events`, chat saves through `ai_chat_commit` (events plus
// presentation in one transaction), reading through session buckets and their
// flush, roaming settings with their `preference.changed` events, and profile
// and onboarding through their guarded commits. The few steps whose code lives
// in the desktop crate (font staging) are followed step by step with the
// store functions they call. The manifest is read back through the release's
// own read functions.
use read_aware_store::storage::*;
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

struct Gen {
    conn: Connection,
    data_dir: PathBuf,
    books_dir: PathBuf,
    seq: i64,
    /// This install's device id, the HLC tiebreaker.
    device: String,
    /// The last HLC handed out: events are stamped from the real clock, as the
    /// frontend's HLC does.
    last_hlc: (i64, i64),
    message_times: BTreeMap<String, String>,
    /// `sha256:<hex>` of each book file: a range's contentVersion.
    versions: BTreeMap<String, String>,
    _lock: StoreLock,
}

/// The books `generate.sh` imported, by role.
struct Shelf {
    garden: String,
    notes: String,
    tales: String,
    river: String,
    night: String,
    tales_copy: String,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn hex_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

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
        // Profile decisions carry no aggregate (local_event_guard).
        _ => return None,
    })
}

impl Gen {
    fn open(data_dir: &Path, books_dir: PathBuf) -> Self {
        let lock = StoreLock::acquire(data_dir, Wait::Fail).expect("store lock");
        let conn = init_db(data_dir, &lock, Wait::Fail).expect("init_db");
        let device = ensure_local_device(&conn).unwrap();
        // Continue after the clock the import's events used.
        let last: (i64, i64) = conn
            .query_row(
                "SELECT COALESCE(MAX(hlc_wall_ms), 0), COALESCE(MAX(hlc_counter), 0) FROM domain_events
                  WHERE hlc_wall_ms = (SELECT MAX(hlc_wall_ms) FROM domain_events)",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        Gen {
            conn,
            data_dir: data_dir.to_path_buf(),
            books_dir,
            seq: 0,
            device,
            last_hlc: last,
            message_times: BTreeMap::new(),
            versions: BTreeMap::new(),
            _lock: lock,
        }
    }

    fn event(
        &mut self,
        event_type: &str,
        origin: &str,
        payload: Value,
        created_at: Option<String>,
    ) -> EventRow {
        self.seq += 1;
        let now = now_ms();
        self.last_hlc = if now > self.last_hlc.0 {
            (now, 0)
        } else {
            (self.last_hlc.0, self.last_hlc.1 + 1)
        };
        let aggregate = aggregate_of(event_type);
        EventRow {
            id: format!("fixture-store-event-{:04}", self.seq),
            event_type: event_type.to_string(),
            hlc: Hlc {
                wall_ms: self.last_hlc.0,
                counter: self.last_hlc.1,
                device_id: self.device.clone(),
            },
            schema_version: Some(1),
            aggregate_type: aggregate.map(|(kind, _)| kind.to_string()),
            aggregate_id: aggregate
                .and_then(|(_, key)| payload.get(key).and_then(Value::as_str).map(str::to_string)),
            actor_id: Some("local".to_string()),
            origin: Some(origin.to_string()),
            created_at,
            payload,
        }
    }

    fn commit(&mut self, drafts: Vec<(&str, &str, Value)>) {
        let events: Vec<EventRow> = drafts
            .into_iter()
            .map(|(t, o, p)| self.event(t, o, p, None))
            .collect();
        commit_events_inner(&mut self.conn, &events).expect("commit_events");
    }

    fn book_by_file(&mut self, file: &str) -> String {
        let id: String = self
            .conn
            .query_row(
                "SELECT id FROM books WHERE file_name = ?1",
                params![file],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| panic!("ra import left no book for {file}"));
        let (path, _) =
            get_blob_record_inner(&self.conn, &self.data_dir, &format!("bookfile:{id}"))
                .unwrap()
                .expect("book file blob");
        self.versions.insert(
            id.clone(),
            format!("sha256:{}", hex_sha256(&std::fs::read(path).unwrap())),
        );
        id
    }

    fn range(&self, book_id: &str, cfi: &str) -> Value {
        json!({"bookId": book_id, "contentVersion": self.versions[book_id], "cfi": cfi})
    }

    /// A roaming setting: the KV write and its `preference.changed` event in
    /// one transaction (`set_kv_batch_with_preferences`).
    fn save_roaming(&mut self, key: &str, value: Value) {
        let event = self.event(
            "preference.changed",
            "user",
            json!({"key": key, "value": value}),
            None,
        );
        set_kv_batch_with_preferences_inner(
            &mut self.conn,
            vec![(key.into(), Some(value.to_string()))],
            &[event],
        )
        .unwrap();
    }

    /// The reader tracker: ticks add time to the (book, day, hour) bucket, a
    /// page turn overwrites its position.
    fn read(&mut self, book_id: &str, at: i64, ms: i64, position: Option<Value>) {
        let stamp = apply::iso_from_millis(at);
        let (day, hour) = (
            stamp[..10].to_string(),
            stamp[11..13].parse::<i64>().unwrap(),
        );
        reading_session_accrue_inner(&self.conn, book_id, &day, hour, ms, at).unwrap();
        if let Some(position) = position {
            reading_session_position_inner(&self.conn, book_id, &day, hour, at, &position).unwrap();
        }
    }

    /// `flushReadingSessions`: one `book.sessionRecorded` per open bucket,
    /// committed with the bucket retired in one transaction.
    fn flush_sessions(&mut self) {
        let payloads: Vec<Value> = reading_sessions_pending_inner(&self.conn)
            .unwrap()
            .iter()
            .filter(|b| b.ms > 0 || !b.progress.is_null())
            .map(|b| {
                let mut payload = json!({
                    "bookId": b.book_id, "ms": b.ms, "startedAt": b.started_at, "endedAt": b.last_at,
                    "localDay": b.local_day, "localHour": b.local_hour,
                });
                if !b.progress.is_null() {
                    let mut progress = b.progress.clone();
                    progress["observedAt"] = json!(b.position_at.unwrap_or(b.last_at));
                    payload["progress"] = progress;
                }
                payload
            })
            .collect();
        let events: Vec<EventRow> = payloads
            .into_iter()
            .map(|p| self.event("book.sessionRecorded", "user", p, None))
            .collect();
        reading_session_flush_inner(&mut self.conn, &events).unwrap();
    }
}

const FAVORITES: &str = "c0110000-0000-4000-8000-000000000001";
const LATER: &str = "c0110000-0000-4000-8000-000000000002";
const TEMP: &str = "c0110000-0000-4000-8000-000000000003";
const GLOBAL_THREAD: &str = "thread-7a7a0000-0000-4000-8000-000000000001";
const CLEARED_THREAD: &str = "thread-7a7a0000-0000-4000-8000-000000000002";
const VIRTUAL_FEED: &str = "6f1d2a4e-0000-4000-8000-00000000a006";

/// Write the dataset every store-era release shares, then the era's own
/// (`extras`), and return the manifest, to which `read_extras` adds the era's
/// own sections.
fn generate(
    extras: impl FnOnce(&mut Gen, &Shelf),
    read_extras: impl FnOnce(&mut Gen, &Shelf, &mut Map<String, Value>),
) {
    let out =
        PathBuf::from(std::env::var("RA_UPGRADE_FIXTURE_OUT").expect("RA_UPGRADE_FIXTURE_OUT"));
    let books_dir = PathBuf::from(std::env::var("RA_UPGRADE_BOOKS").expect("RA_UPGRADE_BOOKS"));
    let data_dir = out.join("library");
    let mut g = Gen::open(&data_dir, books_dir);
    let shelf = Shelf {
        garden: g.book_by_file("garden.epub"),
        notes: g.book_by_file("notes.pdf"),
        tales: g.book_by_file("tales.txt"),
        river: g.book_by_file("river.fb2"),
        night: g.book_by_file("night.cbz"),
        tales_copy: g.book_by_file("tales-second.txt"),
    };
    let s = &shelf;
    let (garden, notes, tales, river, night, tales_copy) = (
        s.garden.as_str(),
        s.notes.as_str(),
        s.tales.as_str(),
        s.river.as_str(),
        s.night.as_str(),
        s.tales_copy.as_str(),
    );

    // ── Shelf ──────────────────────────────────────────────────────────────
    // `virtual_book_create`: the book's two events and its provider binding in
    // the registry the reader resolves it through, in one transaction.
    {
        let events = vec![
            g.event("book.imported", "plugin:rss-reader", json!({"bookId": VIRTUAL_FEED, "title": "Feed: Morning Digest",
                "author": "", "format": "virtual", "fileName": "", "fileSize": 0, "sourceBlobKey": ""}), None),
            g.event("book.coverExtracted", "plugin:rss-reader", json!({"bookId": VIRTUAL_FEED, "status": "none"}), None),
        ];
        let binding = json!({"pluginId": "rss-reader", "providerId": "feed", "key": "https://example.org/morning.xml"});
        let registry = json!({VIRTUAL_FEED: binding}).to_string();
        let binding: virtual_books::VirtualBinding = serde_json::from_value(binding).unwrap();
        virtual_books::create_inner(
            &mut g.conn,
            &events,
            VIRTUAL_FEED,
            &binding,
            None,
            &registry,
        )
        .expect("virtual_book_create");
    }
    g.commit(vec![
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": notes, "title": "Field Notes", "author": "Jonah Reed"}),
        ),
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": tales, "author": "Anonymous"}),
        ),
        (
            "collection.created",
            "user",
            json!({"collectionId": FAVORITES, "name": "Favorites"}),
        ),
        (
            "collection.created",
            "user",
            json!({"collectionId": LATER, "name": "Later"}),
        ),
        (
            "collection.renamed",
            "user",
            json!({"collectionId": LATER, "name": "To Read"}),
        ),
        (
            "collection.created",
            "user",
            json!({"collectionId": TEMP, "name": "Scratch"}),
        ),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": garden, "collectionId": FAVORITES}),
        ),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": river, "collectionId": LATER}),
        ),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": night, "collectionId": TEMP}),
        ),
        ("collection.removed", "user", json!({"collectionId": TEMP})),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": tales, "collectionId": LATER}),
        ),
        (
            "book.removedFromCollection",
            "user",
            json!({"bookId": tales, "collectionId": LATER}),
        ),
        ("collection.opened", "user", json!({"collectionId": LATER})),
        (
            "book.starred",
            "user",
            json!({"bookId": garden, "starred": true}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": notes, "starred": true}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": notes, "starred": false}),
        ),
    ]);

    // ── Reading: session buckets, closed by the flush ──────────────────────
    let start = now_ms() - 3 * 86_400_000;
    g.commit(vec![("book.opened", "user", json!({"bookId": garden}))]);
    g.read(
        garden,
        start,
        300_000,
        Some(
            json!({"locator": "epubcfi(/6/4!/4/2/1:0)", "chapterHref": "chapter1.xhtml",
        "currentLocation": 3, "totalLocations": 12, "progressPercent": 0.25, "status": "reading"}),
        ),
    );
    g.read(garden, start + 720 * 60_000, 180_000, Some(json!({"locator": "epubcfi(/6/6!/4/2/1:12)",
        "chapterHref": "chapter2.xhtml", "currentLocation": 7, "totalLocations": 12, "progressPercent": 0.58,
        "status": "reading"})));
    g.read(garden, start + 1320 * 60_000, 240_000, None);
    g.commit(vec![("book.opened", "user", json!({"bookId": notes}))]);
    g.read(
        notes,
        start + 2100 * 60_000,
        600_000,
        Some(json!({"locator": "page:1", "currentLocation": 1,
        "totalLocations": 1, "progressPercent": 1, "status": "finished"})),
    );
    g.read(
        tales_copy,
        start + 2400 * 60_000,
        45_000,
        Some(json!({"locator": "txt:3:4", "currentLocation": 3,
        "totalLocations": 4, "progressPercent": 0.75, "status": "reading"})),
    );
    g.flush_sessions();
    g.commit(vec![
        (
            "book.finished",
            "user",
            json!({"bookId": notes, "finished": true}),
        ),
        ("book.opened", "user", json!({"bookId": river})),
    ]);
    g.read(
        river,
        start + 3060 * 60_000,
        90_000,
        Some(json!({"locator": "epubcfi(/6/2!/4/2/1:5)",
        "currentLocation": 1, "totalLocations": 4, "progressPercent": 0.25, "status": "reading"})),
    );
    g.flush_sessions();
    g.commit(vec![
        (
            "book.finished",
            "user",
            json!({"bookId": river, "finished": true}),
        ),
        (
            "book.finished",
            "user",
            json!({"bookId": river, "finished": false}),
        ),
    ]);
    // The app quit mid-session: this bucket is still open in the device-local
    // scratch table. The next boot closes it (`flushPendingReadingSessions`).
    g.read(
        river,
        now_ms() - 600_000,
        120_000,
        Some(json!({"locator": "epubcfi(/6/2!/4/4/1:0)",
        "currentLocation": 2, "totalLocations": 4, "progressPercent": 0.5, "status": "reading"})),
    );

    // ── Annotations and bookmarks ──────────────────────────────────────────
    let hl1 = g.range(garden, "epubcfi(/6/4!/4/2,/1:4,/1:40)");
    let hl2 = g.range(garden, "epubcfi(/6/6!/4/2,/1:0,/1:6)");
    let hl3 = g.range(garden, "epubcfi(/6/4!/4/4,/1:0,/1:8)");
    let garden_version = g.versions[garden].clone();
    let river_version = g.versions[river].clone();
    g.commit(vec![
        ("highlight.created", "user", json!({"highlightId": "hl-0001", "bookId": garden, "range": hl1.clone(),
            "anchor": "epubcfi(/6/4!/4/2,/1:4,/1:40)", "chapterHref": "chapter1.xhtml",
            "text": "gardener kept the lavender beds in perfect", "color": "yellow"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0002", "bookId": garden, "range": hl2,
            "anchor": "epubcfi(/6/6!/4/2,/1:0,/1:6)", "chapterHref": "chapter2.xhtml",
            "text": "养成好习惯", "color": "green", "style": "underline"})),
        ("highlight.recolored", "user", json!({"highlightId": "hl-0001", "color": "blue"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0003", "bookId": garden, "range": hl3,
            "anchor": "epubcfi(/6/4!/4/4,/1:0,/1:8)", "chapterHref": "chapter1.xhtml",
            "text": "Patience", "color": "pink"})),
        ("highlight.removed", "user", json!({"highlightId": "hl-0003"})),
        ("note.created", "user", json!({"noteId": "nt-0001", "bookId": garden, "highlightId": "hl-0001", "range": hl1,
            "anchor": "epubcfi(/6/4!/4/2,/1:4,/1:40)", "chapterHref": "chapter1.xhtml",
            "quotedText": "gardener kept the lavender beds in perfect", "body": "First draft of a thought."})),
        ("note.updated", "user", json!({"noteId": "nt-0001", "body": "Silence as a gardening tool — compare with chapter two."})),
        ("note.created", "user", json!({"noteId": "nt-0002", "bookId": tales, "body": "A note with no quote."})),
        ("note.created", "user", json!({"noteId": "nt-0003", "bookId": tales, "body": "Removed later."})),
        ("note.removed", "user", json!({"noteId": "nt-0003"})),
        ("ask.recorded", "user", json!({"askId": "ask-0001", "bookId": notes, "anchor": "page:1",
            "text": "Field notes on migrating birds."})),
        ("highlight.created", "user", json!({"highlightId": "hl-0004", "bookId": night,
            "anchor": "page:2", "text": "p2", "color": "yellow"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0005", "bookId": tales_copy,
            "anchor": "txt:3:4", "text": "clockmaker", "color": "yellow"})),
        ("bookmark.created", "user", json!({"bookmarkId": "bm-0001", "bookId": garden, "name": "Gate scene",
            "kind": "location", "chapterHref": "chapter1.xhtml",
            "target": {"contentVersion": garden_version, "cfi": "epubcfi(/6/4!/4/2/1:0)"}})),
        ("bookmark.created", "user", json!({"bookmarkId": "bm-0002", "bookId": garden, "name": "养成好习惯",
            "kind": "selection",
            "target": {"contentVersion": garden_version, "cfi": "epubcfi(/6/6!/4/2,/1:0,/1:6)",
                "textQuote": {"exact": "养成好习惯", "suffix": "。"}}})),
        ("bookmark.renamed", "user", json!({"bookmarkId": "bm-0001", "name": "The gate"})),
        ("bookmark.created", "user", json!({"bookmarkId": "bm-0003", "bookId": river, "name": "Halfway",
            "kind": "location", "target": {"contentVersion": river_version, "fraction": 0.5}})),
        ("bookmark.created", "user", json!({"bookmarkId": "bm-0004", "bookId": river, "name": "Removed later",
            "kind": "location", "target": {"contentVersion": river_version, "fraction": 0.9}})),
        ("bookmark.removed", "user", json!({"bookmarkId": "bm-0004"})),
    ]);
    g.commit(vec![(
        "book.merged",
        "system",
        json!({"keepId": tales, "mergedId": tales_copy}),
    )]);
    g.commit(vec![
        ("book.chapterDigested", "agent", json!({"bookId": garden, "chapterIndex": 0, "chapterHref": "chapter1.xhtml",
            "summary": "The gardener opens the gate each morning; patience is her method.",
            "characters": [{"name": "The gardener", "role": "protagonist"}], "relations": [],
            "digestVersion": 2, "flavor": "narrative"})),
        ("book.chapterDigested", "agent", json!({"bookId": garden, "chapterIndex": 1, "chapterHref": "chapter2.xhtml",
            "summary": "庭园里的树安静生长。", "characters": [], "relations": [], "digestVersion": 2, "flavor": "narrative"})),
        ("book.narrativityClassified", "agent", json!({"bookId": garden, "narrativity": "narrative"})),
        ("book.narrativityClassified", "agent", json!({"bookId": notes, "narrativity": "expository"})),
    ]);
    // `removeBooks`: the event, then `library_release_book_files`.
    g.commit(vec![("book.removed", "user", json!({"bookId": night}))]);
    release_book_files_inner(&mut g.conn, &g.data_dir, &[night.to_string()]).unwrap();

    // ── Conversations (`saveConversation` → `ai_chat_commit`) ──────────────
    let garden_turns: Vec<Turn<'_>> = vec![
        (
            "msg-0001",
            "user",
            "What does the gate stand for?",
            Some(
                json!([{"text": "the gate opened onto a path", "cfiRange": "epubcfi(/6/4!/4/2,/1:80,/1:108)", "chapterHref": "chapter1.xhtml"}]),
            ),
            None,
        ),
        (
            "msg-0002",
            "assistant",
            "It marks the threshold between the noisy world and the garden's patience.",
            None,
            Some(
                json!([{"type": "text", "text": "It marks the threshold between the noisy world and the garden's patience."}]),
            ),
        ),
        ("msg-0003", "user", "And the lavender?", None, None),
        (
            "msg-0004",
            "assistant",
            "Lavender recurs as a sign of the gardener's care.",
            None,
            None,
        ),
    ];
    save_conversation(&mut g, garden, &garden_turns, None);
    save_conversation(
        &mut g,
        garden,
        &garden_turns[..3],
        Some(("msg-0005", "The model provider timed out.")),
    );
    let global_turns: Vec<Turn<'_>> = vec![
        (
            "msg-0101",
            "user",
            "Recommend something calm to read tonight.",
            None,
            None,
        ),
        (
            "msg-0102",
            "assistant",
            "The Quiet Garden suits a slow evening.",
            None,
            None,
        ),
    ];
    save_conversation(&mut g, GLOBAL_THREAD, &global_turns, None);
    // `titleConversation`, after the thread's first exchange.
    g.commit(vec![("aiConversation.titled", "agent",
        json!({"conversationId": GLOBAL_THREAD, "title": "A calm read for tonight", "messageId": "msg-0101"}))]);
    let cleared_turns: Vec<Turn<'_>> = vec![("msg-0201", "user", "Scratch question.", None, None)];
    save_conversation(&mut g, CLEARED_THREAD, &cleared_turns, None);
    g.commit(vec![(
        "aiConversation.cleared",
        "user",
        json!({"conversationId": CLEARED_THREAD}),
    )]);

    // ── Memory, entities, profile ──────────────────────────────────────────
    g.commit(vec![
        ("memory.promoted", "agent", json!({"memoryId": "mem-0001", "kind": "preference", "scope": "user",
            "content": "Prefers quiet, contemplative fiction in the evening.", "importance": 0.7,
            "evidence": [{"sourceKind": "message", "sourceId": "msg-0101"}]})),
        ("memory.promoted", "agent", json!({"memoryId": "mem-0002", "kind": "fact", "scope": "book", "bookId": garden,
            "content": "Reader connects the gate with thresholds.", "importance": 0.5,
            "evidence": [{"sourceKind": "message", "sourceId": "msg-0001"}, {"sourceKind": "highlight", "sourceId": "hl-0001"}]})),
        ("memory.revised", "agent", json!({"memoryId": "mem-0002", "content": "Reader reads the gate as a threshold between noise and patience.", "evidenceCount": 3})),
        ("memory.feedback", "user", json!({"memoryId": "mem-0001", "signal": "pin"})),
        ("memory.promoted", "agent", json!({"memoryId": "mem-0003", "kind": "fact", "scope": "user",
            "content": "Reads on the train.", "importance": 0.3})),
        ("memory.forgotten", "user", json!({"memoryId": "mem-0003", "reason": "user"})),
        ("memory.promoted", "agent", json!({"memoryId": "mem-0004", "kind": "fact", "scope": "global",
            "content": "Owns a paper copy of River Songs.", "importance": 0.4})),
        ("memory.superseded", "agent", json!({"memoryId": "mem-0004", "bySupersedingId": "mem-0001"})),
        ("entity.resolved", "agent", json!({"entityId": "ent-gardener", "kind": "character", "canonicalName": "The gardener", "aliases": ["she"]})),
        ("entity.resolved", "agent", json!({"entityId": "ent-keeper", "kind": "character", "canonicalName": "Garden keeper"})),
        ("entity.merged", "agent", json!({"keepId": "ent-gardener", "mergedId": "ent-keeper"})),
    ]);
    let init = g.event("profile.updated", "system", json!({}), None);
    let initialized = profile_initialize_inner(&mut g.conn, &init).unwrap();
    let onboarding = g.event("profile.onboarded", "user", json!({
        "submissionId": "onboarding-1",
        "expectedRevision": initialized.snapshot.revision,
        "summary": "Reads literary fiction slowly; wants short explanations.",
        "seeds": [{"kind": "preference", "content": "Likes short explanations."}, {"kind": "fact", "content": "Studies botany."}],
    }), None);
    let onboarding = EventRow {
        aggregate_type: None,
        aggregate_id: None,
        ..onboarding
    };
    let receipt = onboarding_commit_inner(&mut g.conn, &onboarding).unwrap();
    let revision = serde_json::to_value(&receipt).unwrap()["revision"]
        .as_str()
        .unwrap()
        .to_string();
    let edit = g.event(
        "profile.updated",
        "user",
        json!({"summary": "Reads literary fiction slowly; prefers short, concrete explanations."}),
        None,
    );
    profile_commit_inner(&mut g.conn, &edit, &revision).unwrap();

    // ── User fonts ─────────────────────────────────────────────────────────
    // `font_import_stage` (desktop crate): the picked file into the blob store
    // under its content hash; the webview then commits `userFont.imported`
    // with what the stage parsed from the file's name table.
    let font = std::fs::read(g.books_dir.join("garamond.woff2")).unwrap();
    let font_id = hex_sha256(&font);
    let font_key = format!("userfont:{font_id}");
    put_blob_inner(&g.conn, &g.data_dir, &font_key, Some("font/woff2"), &font).unwrap();
    g.commit(vec![("userFont.imported", "user", json!({
        "fontId": font_id, "name": "EB Garamond", "format": "woff2", "fileName": "garamond.woff2",
        "mimeType": "font/woff2", "byteSize": font.len(), "sha256": font_id, "blobKey": font_key,
        "weight": 400, "weightMax": null, "italic": false,
    }))]);

    // ── Settings and plugin documents ──────────────────────────────────────
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "dark", "language": "en"}),
    );
    g.save_roaming(
        "read-aware-ai-config",
        json!({"provider": "openai", "model": "gpt-4.1-mini"}),
    );
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "light", "language": "en"}),
    );
    set_kv_batch_inner(
        &mut g.conn,
        vec![
            (
                "read-aware-reader-settings".into(),
                Some(json!({"fontSize": 19, "lineHeight": 1.6, "fontFamily": "serif"}).to_string()),
            ),
            (
                "read-aware-library-view".into(),
                Some(json!({"sort": "recent", "layout": "grid"}).to_string()),
            ),
            ("read-aware-transient".into(), Some("1".into())),
        ],
    )
    .unwrap();
    set_kv_batch_inner(&mut g.conn, vec![("read-aware-transient".into(), None)]).unwrap();
    plugin_docs_put_inner(&g.conn, "dictionary", "vocabulary", "word-lavender",
        &json!({"word": "lavender", "definition": "a fragrant plant", "addedAt": "2026-11-30T10:00:00.000Z"}).to_string(),
        Some(garden.into()), Some("epubcfi(/6/4!/4/2,/1:22,/1:30)".into())).unwrap();
    plugin_docs_put_inner(
        &g.conn,
        "dictionary",
        "vocabulary",
        "word-willow",
        &json!({"word": "willow", "definition": "a tree near water"}).to_string(),
        Some(river.into()),
        None,
    )
    .unwrap();

    extras(&mut g, &shelf);

    let mut manifest = read_manifest(
        &mut g,
        &[night, tales_copy],
        &[TEMP],
        &["hl-0003", "nt-0003", "hl-0004"],
        &["msg-0004", "msg-0201"],
    );
    read_extras(&mut g, &shelf, manifest.as_object_mut().unwrap());
    g.conn
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .unwrap();
    g.conn
        .query_row("PRAGMA journal_mode = DELETE", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap();
    std::fs::write(
        out.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap() + "\n",
    )
    .unwrap();
}

type Turn<'a> = (&'a str, &'a str, &'a str, Option<Value>, Option<Value>);

/// `saveConversation`: diff against what was persisted, then `ai_chat_commit`
/// the events with the presentation rows and error stubs.
fn save_conversation(
    g: &mut Gen,
    conversation_id: &str,
    turns: &[Turn<'_>],
    error: Option<(&str, &str)>,
) {
    let previous: Vec<String> = g
        .conn
        .prepare("SELECT id FROM ai_messages WHERE conversation_id = ?1 AND error IS NULL")
        .unwrap()
        .query_map(params![conversation_id], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for (id, ..) in turns {
        g.message_times
            .entry(id.to_string())
            .or_insert_with(|| apply::iso_from_millis(now_ms()));
    }
    if let Some((id, _)) = error {
        g.message_times
            .entry(id.to_string())
            .or_insert_with(|| apply::iso_from_millis(now_ms()));
    }
    let times = g.message_times.clone();
    let mut events = Vec::new();
    if previous.is_empty() && !turns.is_empty() {
        let book_id = (!conversation_id.starts_with("thread-")).then_some(conversation_id);
        events.push(g.event(
            "aiConversation.started",
            "user",
            json!({"conversationId": conversation_id, "bookId": book_id}),
            Some(times[turns[0].0].clone()),
        ));
    }
    for (seq, (id, role, content, attachments, _)) in turns.iter().enumerate() {
        if previous.iter().any(|known| known == id) {
            continue;
        }
        let attachments =
            attachments.as_ref().map(|list| {
                list.as_array().unwrap().iter().enumerate().map(|(i, a)| json!({
                "attachmentId": format!("{id}-att-{i}"), "kind": "selection",
                "text": a["text"], "anchor": a["cfiRange"], "chapterHref": a["chapterHref"],
            })).collect::<Vec<_>>()
            });
        events.push(g.event(
            "aiMessage.appended",
            if *role == "assistant" {
                "agent"
            } else {
                "user"
            },
            json!({
                "messageId": id, "conversationId": conversation_id, "role": role, "seq": seq,
                "content": content, "attachments": attachments,
            }),
            Some(times[*id].clone()),
        ));
    }
    for id in &previous {
        if !turns.iter().any(|(turn_id, ..)| turn_id == id) {
            events.push(g.event(
                "aiMessage.removed",
                "user",
                json!({"messageId": id, "conversationId": conversation_id}),
                None,
            ));
        }
    }
    let presentation: Vec<AiMessagePresentation> = turns
        .iter()
        .enumerate()
        .map(|(seq, (id, _, _, _, parts))| AiMessagePresentation {
            id: id.to_string(),
            seq: seq as i64,
            parts_json: parts.as_ref().map(Value::to_string),
        })
        .collect();
    let stubs: Vec<AiMessage> = error
        .map(|(id, message)| {
            // From its wire form, as the frontend sends it: releases differ in
            // the optional fields the struct has.
            serde_json::from_value(json!({
                "id": id, "conversationId": conversation_id, "role": "assistant",
                "seq": turns.len(), "content": "", "createdAt": times[id], "error": message,
            }))
            .unwrap()
        })
        .into_iter()
        .collect();
    ai_chat_commit_inner(&mut g.conn, conversation_id, &events, &presentation, &stubs).unwrap();
}

fn read_manifest(
    g: &mut Gen,
    removed_books: &[&str],
    removed_collections: &[&str],
    removed_annotations: &[&str],
    removed_messages: &[&str],
) -> Value {
    let conn = &g.conn;
    let mut books = Map::new();
    let mut blobs = Map::new();
    for book in list_books_inner(conn).unwrap() {
        let progress = &book.progress;
        books.insert(
            book.id.clone(),
            json!({
                "title": book.title, "author": book.author, "format": book.format,
                "fileName": book.file_name, "mimeType": book.mime_type, "fileSize": book.file_size,
                "createdAt": book.created_at, "lastOpenedAt": book.last_opened_at,
                "readingStatus": book.reading_status, "progressPercent": book.progress_percent,
                "cfi": progress.get("cfi").cloned().unwrap_or(Value::Null),
                "href": progress.get("href").cloned().unwrap_or(Value::Null),
                "starred": book.starred.unwrap_or(false), "collectionId": book.collection_id,
                "hasCover": book.cover_status == "ready", "narrativity": book.narrativity,
            }),
        );
        for key in [
            format!("bookfile:{}", book.id),
            format!("cover:{}", book.id),
        ] {
            if let Some((path, info)) = get_blob_record_inner(conn, &g.data_dir, &key).unwrap() {
                let bytes = std::fs::read(path).unwrap();
                blobs.insert(
                    key,
                    json!({"sha256": hex_sha256(&bytes), "size": info.byte_size}),
                );
            }
        }
    }
    let collections: Map<String, Value> = conn
        .prepare("SELECT id, name FROM collections")
        .unwrap()
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let annotations: Map<String, Value> = annotations_list_inner(conn, None)
        .unwrap()
        .into_iter()
        .map(|a| {
            (
                a.id.clone(),
                json!({
                    "bookId": a.book_id, "type": a.kind, "text": a.text, "content": a.content,
                    "color": a.color, "style": a.style, "cfiRange": a.cfi_range, "range": a.range,
                    "chapterHref": a.chapter_href, "createdAt": a.created_at,
                }),
            )
        })
        .collect();
    let bookmarks: Map<String, Value> = bookmarks_list_inner(conn, None)
        .unwrap()
        .into_iter()
        .map(|b| {
            (
                b.id.clone(),
                json!({
                    "bookId": b.book_id, "name": b.name, "kind": b.kind, "target": b.target,
                    "chapterHref": b.chapter_href, "createdAt": b.created_at,
                }),
            )
        })
        .collect();
    let mut conversations: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut error_stubs = Vec::new();
    let messages: Vec<AiMessage> = conn
        .prepare("SELECT * FROM ai_messages ORDER BY conversation_id, seq, created_at, id")
        .unwrap()
        .query_map([], row_to_ai_message)
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for m in messages {
        if m.error.is_some() {
            error_stubs
                .push(json!({"id": m.id, "conversationId": m.conversation_id, "error": m.error}));
            continue;
        }
        conversations.entry(m.conversation_id.clone()).or_default().push(json!({
            "id": m.id, "role": m.role, "content": m.content,
            "attachments": m.attachments_json.as_deref().map(|s| serde_json::from_str::<Value>(s).unwrap()),
        }));
    }
    let conversation_titles: Map<String, Value> = conn
        .prepare("SELECT id, title FROM ai_conversations WHERE title IS NOT NULL")
        .unwrap()
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let memories: Map<String, Value> = conn.prepare("SELECT * FROM memories").unwrap()
        .query_map([], row_to_memory).unwrap()
        .map(|m| {
            let m = m.unwrap();
            (m.id.clone(), json!({
                "scope": m.scope, "kind": m.kind, "content": m.content, "importance": m.importance,
                "evidenceCount": m.evidence_count, "pinned": m.pinned, "status": m.status,
            }))
        })
        .collect();
    let wire = reading_time_scope_inner(&mut g.conn, None).unwrap();
    let conn = &g.conn;
    let mut reading_time = Map::new();
    for total in &wire.totals {
        let daily: Map<String, Value> = wire
            .daily
            .iter()
            .filter(|d| d.book_id == total.book_id)
            .map(|d| (d.local_day.clone(), json!(d.ms)))
            .collect();
        let hourly: Map<String, Value> = wire
            .hourly
            .iter()
            .filter(|h| h.book_id == total.book_id)
            .map(|h| (h.local_hour.to_string(), json!(h.ms)))
            .collect();
        reading_time.insert(
            total.book_id.clone(),
            json!({"totalMs": total.total_ms, "daily": daily, "hourly": hourly}),
        );
    }
    let pending_sessions: Vec<Value> = reading_sessions_pending_inner(conn).unwrap().into_iter()
        .map(|b| json!({"bookId": b.book_id, "localDay": b.local_day, "localHour": b.local_hour, "ms": b.ms,
            "progress": b.progress}))
        .collect();
    let kv: Map<String, Value> = conn
        .prepare("SELECT key, value_json FROM app_kv")
        .unwrap()
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut plugin_documents = Vec::new();
    for doc in
        plugin_docs_list_inner(conn, "dictionary", "vocabulary", None, None, Some(true)).unwrap()
    {
        plugin_documents.push(json!({"pluginId": "dictionary", "collection": "vocabulary",
            "id": doc.id, "json": doc.json, "bookId": doc.book_id, "anchor": doc.anchor}));
    }
    plugin_documents.sort_by_key(|d| d["id"].as_str().unwrap().to_string());
    let preferences: Map<String, Value> = preferences_load_all_inner(conn)
        .unwrap()
        .into_iter()
        .map(|p| (p.key, Value::String(p.value_json)))
        .collect();
    let chapter_digests: Map<String, Value> = conn
        .prepare("SELECT book_id, chapter_index, chapter_href, summary, digest_version, flavor FROM chapter_digests").unwrap()
        .query_map([], |r| Ok((format!("{}#{}", r.get::<_, String>(0)?, r.get::<_, i64>(1)?), json!({
            "chapterHref": r.get::<_, Option<String>>(2)?, "summary": r.get::<_, String>(3)?,
            "digestVersion": r.get::<_, i64>(4)?, "flavor": r.get::<_, Option<String>>(5)?,
        })))).unwrap().collect::<Result<_, _>>().unwrap();
    let book_aliases: Map<String, Value> = conn
        .prepare("SELECT merged_id, keep_id FROM book_aliases")
        .unwrap()
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let entities: Map<String, Value> = conn
        .prepare("SELECT id, kind, canonical_name FROM entities")
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                json!({"kind": r.get::<_, String>(1)?, "canonicalName": r.get::<_, String>(2)?}),
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    // `user_fonts_list` (desktop crate): the registry rows.
    let user_fonts: Map<String, Value> = conn
        .prepare("SELECT id, name, format, file_name, byte_size, sha256, blob_key, weight, italic FROM user_fonts").unwrap()
        .query_map([], |r| Ok((r.get::<_, String>(0)?, json!({
            "name": r.get::<_, String>(1)?, "format": r.get::<_, String>(2)?, "fileName": r.get::<_, String>(3)?,
            "byteSize": r.get::<_, i64>(4)?, "sha256": r.get::<_, String>(5)?, "blobKey": r.get::<_, String>(6)?,
            "weight": r.get::<_, i64>(7)?, "italic": r.get::<_, bool>(8)?,
        })))).unwrap().collect::<Result<_, _>>().unwrap();
    for font in user_fonts.values() {
        let key = font["blobKey"].as_str().unwrap();
        let (path, info) = get_blob_record_inner(conn, &g.data_dir, key)
            .unwrap()
            .expect("font blob");
        blobs.insert(
            key.to_string(),
            json!({"sha256": hex_sha256(&std::fs::read(path).unwrap()), "size": info.byte_size}),
        );
    }
    let collections_opened: Map<String, Value> = conn
        .prepare("SELECT id, last_opened_at FROM collections WHERE last_opened_at IS NOT NULL")
        .unwrap()
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let event_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM domain_events", [], |r| r.get(0))
        .unwrap();
    let schema_version: i64 = conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
            r.get(0)
        })
        .unwrap();
    let profile = profile_inspect_inner(&mut g.conn).unwrap();
    json!({
        "tag": std::env::var("RA_UPGRADE_TAG").expect("RA_UPGRADE_TAG"),
        "commit": std::env::var("RA_UPGRADE_COMMIT").expect("RA_UPGRADE_COMMIT"),
        "schemaVersion": schema_version,
        "eventCount": event_count,
        "books": books,
        "collections": collections,
        "collectionsOpened": collections_opened,
        "annotations": annotations,
        "bookmarks": bookmarks,
        "conversations": conversations,
        "conversationTitles": conversation_titles,
        "chatErrorStubs": error_stubs,
        "memories": memories,
        "readingTime": reading_time,
        "pendingReadingSessions": pending_sessions,
        "kv": kv,
        "pluginDocuments": plugin_documents,
        "preferences": preferences,
        "chapterDigests": chapter_digests,
        "bookAliases": book_aliases,
        "entities": entities,
        "userFonts": user_fonts,
        "profileSummary": profile.summary,
        "blobs": blobs,
        "absent": {
            "books": removed_books, "collections": removed_collections,
            "annotations": removed_annotations, "messages": removed_messages,
        },
    })
}
