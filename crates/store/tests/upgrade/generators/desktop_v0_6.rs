//! Upgrade-fixture generator for v0.6.0–v0.6.9 (schema v53–v56).
//!
//! Not compiled in this repository: `crates/store/tests/upgrade/generate.sh`
//! copies it into a checkout of the release tag as
//! `apps/desktop/src-tauri/src/storage/upgrade_fixture_gen.rs`, where it runs
//! as an ignored unit test of that release's own storage code. The IPC
//! commands of this era are async wrappers over `*_inner` functions; this
//! calls those functions with what the frontend sent: domain events through
//! `commit_events`, chat saves through `ai_chat_commit` (events plus
//! presentation in one transaction), reading through session buckets and
//! their flush, roaming settings with their `preference.changed` events, and
//! profile/onboarding through their guarded commits. The manifest is read
//! back through the release's own read functions.
use super::*;
use serde_json::{json, Map};
use std::collections::BTreeMap;

struct Gen {
    conn: Connection,
    data_dir: PathBuf,
    books_dir: PathBuf,
    seq: i64,
    /// This install's device id (`local_device_get`), the HLC tiebreaker.
    device: String,
    /// The last HLC handed out: events are stamped from the real clock, as the
    /// frontend's HLC does.
    last_hlc: (i64, i64),
    message_times: BTreeMap<String, String>,
    /// `sha256:<hex>` of each book file: an annotation range's contentVersion.
    versions: BTreeMap<String, String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn aggregate_of(event_type: &str) -> Option<(&'static str, &'static str)> {
    Some(match event_type.split('.').next().unwrap() {
        "book" => ("book", "bookId"),
        "collection" => ("collection", "collectionId"),
        "highlight" => ("highlight", "highlightId"),
        "note" => ("note", "noteId"),
        "ask" => ("ask", "askId"),
        "aiConversation" | "aiMessage" => ("conversation", "conversationId"),
        "memory" => ("memory", "memoryId"),
        "preference" => ("preference", "key"),
        "entity" => ("entity", "entityId"),
        // Profile decisions carry no aggregate (local_event_guard).
        _ => return None,
    })
}

impl Gen {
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
            id: format!("fixture-v0-6-event-{:04}", self.seq),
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

    /// `importBook` for an in-memory source: bytes into the blob store, then
    /// `library_stage_import`'s blob-source branch (it takes the Wry
    /// `AppHandle`, so its steps run here through the same functions), then the
    /// frontend's `book.imported` plus cover verdict.
    fn import(
        &mut self,
        book_id: &str,
        file: &str,
        format: &str,
        mime: &str,
        fallback_title: &str,
    ) {
        let bytes = std::fs::read(self.books_dir.join(file)).expect("read book input");
        let key = format!("bookfile:{book_id}");
        let put =
            put_blob_inner(&self.conn, &self.data_dir, &key, Some(mime), &bytes).expect("put_blob");
        assert!(
            find_book_by_sha_inner(&self.conn, &put.sha256, Some(book_id))
                .unwrap()
                .is_none()
        );
        let (path, _) = get_blob_record_inner(&self.conn, &self.data_dir, &key)
            .unwrap()
            .unwrap();
        self.versions
            .insert(book_id.to_string(), format!("sha256:{}", put.sha256));
        let extracted = match format {
            "epub" => Some(crate::book_metadata::extract_epub_metadata_from_path(&path)),
            "fb2" => Some(crate::fb2_metadata::extract_fb2_metadata_from_path(&path)),
            "cbz" => Some(crate::comic_metadata::extract_comic_metadata_from_path(
                &path,
            )),
            "pdf" => Some(crate::pdf_metadata::extract_pdf_metadata_from_path(&path)),
            _ => None,
        };
        let (title, author, cover) = match extracted {
            None => (None, None, Some("none")),
            Some(result) => {
                let metadata = result.expect("native metadata");
                let stored = metadata
                    .cover
                    .as_ref()
                    .and_then(crate::covers::normalize_cover)
                    .map(|normalized| {
                        crate::covers::store_cover(
                            &self.conn,
                            &self.data_dir,
                            book_id,
                            &normalized,
                        )
                        .unwrap();
                    });
                let cover = match (stored, format) {
                    (Some(()), _) => Some("ready"),
                    (None, "pdf") => None,
                    (None, _) => Some("none"),
                };
                (metadata.title, metadata.author, cover)
            }
        };
        let mut drafts = vec![(
            "book.imported",
            "user",
            json!({
                "bookId": book_id,
                "title": title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| fallback_title.to_string()),
                "author": author.unwrap_or_default(), "format": format,
                "fileName": file, "mimeType": mime, "fileSize": bytes.len(),
                "sourceBlobKey": key, "sourceSha256": put.sha256,
            }),
        )];
        match cover {
            Some("ready") => drafts.push(("book.coverExtracted", "user",
                json!({"bookId": book_id, "status": "ready", "coverBlobKey": format!("cover:{book_id}")}))),
            Some(_) => drafts.push(("book.coverExtracted", "user", json!({"bookId": book_id, "status": "none"}))),
            None => {}
        }
        self.commit(drafts);
    }

    fn range(&self, book_id: &str, cfi: &str) -> Value {
        json!({"bookId": book_id, "contentVersion": self.versions[book_id], "cfi": cfi})
    }

    /// A roaming setting: the KV write and its `preference.changed` event in
    /// one transaction (`set_kv_batch_with_preferences`).
    fn save_roaming(&mut self, key: &str, value: Value, published: Value) {
        let event = self.event(
            "preference.changed",
            "user",
            json!({"key": key, "value": published}),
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
    /// page turn overwrites its position (`reading_session_accrue` /
    /// `reading_session_position`).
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
        let buckets = reading_sessions_pending_inner(&self.conn).unwrap();
        let events: Vec<EventRow> = buckets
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
            .collect::<Vec<_>>()
            .into_iter()
            .map(|payload| self.event("book.sessionRecorded", "user", payload, None))
            .collect();
        reading_session_flush_inner(&mut self.conn, &events).unwrap();
    }
}

const GARDEN: &str = "6f1d2a4e-0000-4000-8000-00000000a001";
const NOTES: &str = "6f1d2a4e-0000-4000-8000-00000000a002";
const TALES: &str = "6f1d2a4e-0000-4000-8000-00000000a003";
const RIVER: &str = "6f1d2a4e-0000-4000-8000-00000000a004";
const NIGHT: &str = "6f1d2a4e-0000-4000-8000-00000000a005";
const VIRTUAL: &str = "6f1d2a4e-0000-4000-8000-00000000a006";
const TALES_COPY: &str = "6f1d2a4e-0000-4000-8000-00000000a007";
const FAVORITES: &str = "c0110000-0000-4000-8000-000000000001";
const LATER: &str = "c0110000-0000-4000-8000-000000000002";
const TEMP: &str = "c0110000-0000-4000-8000-000000000003";
const GLOBAL_THREAD: &str = "thread-7a7a0000-0000-4000-8000-000000000001";
const CLEARED_THREAD: &str = "thread-7a7a0000-0000-4000-8000-000000000002";

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    let out =
        PathBuf::from(std::env::var("RA_UPGRADE_FIXTURE_OUT").expect("RA_UPGRADE_FIXTURE_OUT"));
    let books_dir = PathBuf::from(std::env::var("RA_UPGRADE_BOOKS").expect("RA_UPGRADE_BOOKS"));
    let data_dir = out.join("library");
    assert!(!data_dir.exists(), "{} already exists", data_dir.display());
    std::fs::create_dir_all(&data_dir).unwrap();

    // `init_db` minus the AppHandle: the same steps in the same order.
    let mut conn = Connection::open(data_dir.join("read-aware.db")).unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    super::backup_restore_files::recover(&mut conn, &data_dir).unwrap();
    run_migrations_up_to(&mut conn, COVER_PROJECTION_VERSION).unwrap();
    materialize_legacy_covers(&conn, &data_dir).unwrap();
    run_migrations(&mut conn).unwrap();
    externalize_inline_blobs(&conn, &data_dir).unwrap();
    let device = ensure_local_device(&conn).unwrap();

    let mut g = Gen {
        conn,
        data_dir: data_dir.clone(),
        books_dir,
        seq: 0,
        device,
        last_hlc: (0, 0),
        message_times: BTreeMap::new(),
        versions: BTreeMap::new(),
    };

    // ── Shelf ──────────────────────────────────────────────────────────────
    g.import(
        GARDEN,
        "garden.epub",
        "epub",
        "application/epub+zip",
        "garden",
    );
    g.import(NOTES, "notes.pdf", "pdf", "application/pdf", "notes");
    g.commit(vec![(
        "book.metadataEdited",
        "system",
        json!({"bookId": NOTES, "title": "Field Notes", "author": "Jonah Reed"}),
    )]);
    g.import(TALES, "tales.txt", "txt", "text/plain", "Plain Tales");
    g.import(
        RIVER,
        "river.fb2",
        "fb2",
        "application/x-fictionbook+xml",
        "river",
    );
    g.import(
        NIGHT,
        "night.cbz",
        "cbz",
        "application/vnd.comicbook+zip",
        "night",
    );
    g.import(
        TALES_COPY,
        "tales-second.txt",
        "txt",
        "text/plain",
        "Plain Tales",
    );
    // `virtual_book_create`: the book's two events and its provider binding in
    // the registry, in one transaction. Its `create_inner` is private to
    // `virtual_books`, so its write runs here: the same commit and KV upsert.
    {
        let events = vec![
            g.event("book.imported", "plugin:rss-reader", json!({"bookId": VIRTUAL, "title": "Feed: Morning Digest",
                "author": "", "format": "virtual", "fileName": "", "fileSize": 0, "sourceBlobKey": ""}), None),
            g.event("book.coverExtracted", "plugin:rss-reader", json!({"bookId": VIRTUAL, "status": "none"}), None),
        ];
        let registry = json!({VIRTUAL: {"pluginId": "rss-reader", "providerId": "feed",
            "key": "https://example.org/morning.xml"}})
        .to_string();
        let tx = g
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        assert_eq!(
            super::events::commit_events_in_transaction(&tx, &events)
                .unwrap()
                .appended,
            2
        );
        tx.execute("INSERT INTO app_kv(key,value_json,updated_at) VALUES ('read-aware-virtual-books',?1,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at", [&registry]).unwrap();
        tx.commit().unwrap();
    }
    g.commit(vec![
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": TALES, "author": "Anonymous"}),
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
            json!({"bookId": GARDEN, "collectionId": FAVORITES}),
        ),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": RIVER, "collectionId": LATER}),
        ),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": NIGHT, "collectionId": TEMP}),
        ),
        ("collection.removed", "user", json!({"collectionId": TEMP})),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": TALES, "collectionId": LATER}),
        ),
        (
            "book.removedFromCollection",
            "user",
            json!({"bookId": TALES, "collectionId": LATER}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": GARDEN, "starred": true}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": NOTES, "starred": true}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": NOTES, "starred": false}),
        ),
    ]);

    // ── Reading: session buckets, closed by the flush ──────────────────────
    let start = now_ms() - 3 * 86_400_000;
    g.commit(vec![("book.opened", "user", json!({"bookId": GARDEN}))]);
    g.read(
        GARDEN,
        start,
        300_000,
        Some(
            json!({"locator": "epubcfi(/6/4!/4/2/1:0)", "chapterHref": "chapter1.xhtml",
        "currentLocation": 3, "totalLocations": 12, "progressPercent": 0.25, "status": "reading"}),
        ),
    );
    g.read(GARDEN, start + 720 * 60_000, 180_000, Some(json!({"locator": "epubcfi(/6/6!/4/2/1:12)",
        "chapterHref": "chapter2.xhtml", "currentLocation": 7, "totalLocations": 12, "progressPercent": 0.58,
        "status": "reading"})));
    g.read(GARDEN, start + 1320 * 60_000, 240_000, None);
    g.commit(vec![("book.opened", "user", json!({"bookId": NOTES}))]);
    g.read(
        NOTES,
        start + 2100 * 60_000,
        600_000,
        Some(json!({"locator": "page:1", "currentLocation": 1,
        "totalLocations": 1, "progressPercent": 1, "status": "finished"})),
    );
    g.read(
        TALES_COPY,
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
            json!({"bookId": NOTES, "finished": true}),
        ),
        ("book.opened", "user", json!({"bookId": RIVER})),
    ]);
    g.read(
        RIVER,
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
            json!({"bookId": RIVER, "finished": true}),
        ),
        (
            "book.finished",
            "user",
            json!({"bookId": RIVER, "finished": false}),
        ),
    ]);
    // The app quit mid-session: this bucket is still open in the device-local
    // scratch table. The next boot closes it (`flushPendingReadingSessions`).
    g.read(
        RIVER,
        now_ms() - 600_000,
        120_000,
        Some(json!({"locator": "epubcfi(/6/2!/4/4/1:0)",
        "currentLocation": 2, "totalLocations": 4, "progressPercent": 0.5, "status": "reading"})),
    );

    // ── Annotations (versioned ranges since v0.6) ──────────────────────────
    let hl1 = g.range(GARDEN, "epubcfi(/6/4!/4/2,/1:4,/1:40)");
    let hl2 = g.range(GARDEN, "epubcfi(/6/6!/4/2,/1:0,/1:6)");
    let hl3 = g.range(GARDEN, "epubcfi(/6/4!/4/4,/1:0,/1:8)");
    g.commit(vec![
        ("highlight.created", "user", json!({"highlightId": "hl-0001", "bookId": GARDEN, "range": hl1,
            "anchor": "epubcfi(/6/4!/4/2,/1:4,/1:40)", "chapterHref": "chapter1.xhtml",
            "text": "gardener kept the lavender beds in perfect", "color": "yellow"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0002", "bookId": GARDEN, "range": hl2,
            "anchor": "epubcfi(/6/6!/4/2,/1:0,/1:6)", "chapterHref": "chapter2.xhtml",
            "text": "养成好习惯", "color": "green", "style": "underline"})),
        ("highlight.recolored", "user", json!({"highlightId": "hl-0001", "color": "blue"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0003", "bookId": GARDEN, "range": hl3,
            "anchor": "epubcfi(/6/4!/4/4,/1:0,/1:8)", "chapterHref": "chapter1.xhtml",
            "text": "Patience", "color": "pink"})),
        ("highlight.removed", "user", json!({"highlightId": "hl-0003"})),
        ("note.created", "user", json!({"noteId": "nt-0001", "bookId": GARDEN, "highlightId": "hl-0001",
            "range": g.range(GARDEN, "epubcfi(/6/4!/4/2,/1:4,/1:40)"),
            "anchor": "epubcfi(/6/4!/4/2,/1:4,/1:40)", "chapterHref": "chapter1.xhtml",
            "quotedText": "gardener kept the lavender beds in perfect", "body": "First draft of a thought."})),
        ("note.updated", "user", json!({"noteId": "nt-0001", "body": "Silence as a gardening tool — compare with chapter two."})),
        ("note.created", "user", json!({"noteId": "nt-0002", "bookId": TALES, "body": "A note with no quote."})),
        ("note.created", "user", json!({"noteId": "nt-0003", "bookId": TALES, "body": "Removed later."})),
        ("note.removed", "user", json!({"noteId": "nt-0003"})),
        ("ask.recorded", "user", json!({"askId": "ask-0001", "bookId": NOTES, "anchor": "page:1",
            "text": "Field notes on migrating birds."})),
        ("highlight.created", "user", json!({"highlightId": "hl-0004", "bookId": NIGHT,
            "anchor": "page:2", "text": "p2", "color": "yellow"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0005", "bookId": TALES_COPY,
            "anchor": "txt:3:4", "text": "clockmaker", "color": "yellow"})),
    ]);
    g.commit(vec![(
        "book.merged",
        "system",
        json!({"keepId": TALES, "mergedId": TALES_COPY}),
    )]);
    g.commit(vec![
        ("book.chapterDigested", "agent", json!({"bookId": GARDEN, "chapterIndex": 0, "chapterHref": "chapter1.xhtml",
            "summary": "The gardener opens the gate each morning; patience is her method.",
            "characters": [{"name": "The gardener", "role": "protagonist"}], "relations": [],
            "digestVersion": 2, "flavor": "narrative"})),
        ("book.chapterDigested", "agent", json!({"bookId": GARDEN, "chapterIndex": 1, "chapterHref": "chapter2.xhtml",
            "summary": "庭园里的树安静生长。", "characters": [], "relations": [], "digestVersion": 2, "flavor": "narrative"})),
        ("book.narrativityClassified", "agent", json!({"bookId": GARDEN, "narrativity": "narrative"})),
        ("book.narrativityClassified", "agent", json!({"bookId": NOTES, "narrativity": "expository"})),
    ]);
    g.commit(vec![("book.removed", "user", json!({"bookId": NIGHT}))]);
    // `library_release_book_files`: the removed book's file and cover go.
    super::library_cleanup::release_book_files_inner(
        &mut g.conn,
        &g.data_dir,
        &[NIGHT.to_string()],
    )
    .unwrap();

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
    save_conversation(&mut g, GARDEN, &garden_turns, None);
    save_conversation(
        &mut g,
        GARDEN,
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
    let cleared_turns: Vec<Turn<'_>> = vec![("msg-0201", "user", "Scratch question.", None, None)];
    save_conversation(&mut g, CLEARED_THREAD, &cleared_turns, None);
    // `clearConversation`: the event alone deletes and tombstones.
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
        ("memory.promoted", "agent", json!({"memoryId": "mem-0002", "kind": "fact", "scope": "book", "bookId": GARDEN,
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

    // ── Settings and plugin documents ──────────────────────────────────────
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "dark", "language": "en"}),
        json!({"theme": "dark", "language": "en"}),
    );
    g.save_roaming(
        "read-aware-ai-config",
        json!({"provider": "openai", "model": "gpt-4.1-mini"}),
        json!({"provider": "openai", "model": "gpt-4.1-mini"}),
    );
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "light", "language": "en"}),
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
        &json!({"word": "lavender", "definition": "a fragrant plant", "addedAt": "2026-09-30T10:00:00.000Z"}).to_string(),
        Some(GARDEN.into()), Some("epubcfi(/6/4!/4/2,/1:22,/1:30)".into())).unwrap();
    plugin_docs_put_inner(
        &g.conn,
        "dictionary",
        "vocabulary",
        "word-willow",
        &json!({"word": "willow", "definition": "a tree near water"}).to_string(),
        Some(RIVER.into()),
        None,
    )
    .unwrap();

    // Jumper (a bundled plugin until v0.6.12) kept bookmarks as its own
    // documents; the desktop moves them into the library at boot.
    let garden_version = g.versions[GARDEN].clone();
    for (id, book, doc) in [
        (
            "jb-0001",
            GARDEN,
            json!({"version": 1, "name": "Gate scene", "bookTitle": "The Quiet Garden", "kind": "location",
            "target": {"bookId": GARDEN, "contentVersion": garden_version, "cfi": "epubcfi(/6/4!/4/2/1:0)"}}),
        ),
        (
            "jb-0002",
            GARDEN,
            json!({"version": 1, "name": "养成好习惯", "bookTitle": "The Quiet Garden", "kind": "selection",
            "target": {"bookId": GARDEN, "contentVersion": garden_version, "cfi": "epubcfi(/6/6!/4/2,/1:0,/1:6)",
                "textQuote": {"exact": "养成好习惯", "suffix": "。"}}}),
        ),
        (
            "jb-0003",
            RIVER,
            json!({"version": 1, "name": "Halfway", "bookTitle": "River Songs", "kind": "location",
            "target": {"bookId": RIVER, "contentVersion": g.versions[RIVER], "fraction": 0.5}}),
        ),
        (
            "jb-0004",
            NIGHT,
            json!({"version": 1, "name": "Removed book", "bookTitle": "Night Shift", "kind": "location",
            "target": {"bookId": NIGHT, "contentVersion": g.versions[NIGHT], "href": "p2.png"}}),
        ),
    ] {
        plugin_docs_put_inner(
            &g.conn,
            "jumper",
            "bookmarks",
            id,
            &doc.to_string(),
            Some(book.into()),
            None,
        )
        .unwrap();
    }

    let manifest = read_manifest(
        &mut g,
        &[NIGHT, TALES_COPY],
        &[TEMP],
        &["hl-0003", "nt-0003", "hl-0004"],
        &["msg-0004", "msg-0201"],
    );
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
        let book_id = (!conversation_id.starts_with("thread-") && conversation_id != "__global__")
            .then_some(conversation_id);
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
        .map(|(id, message)| AiMessage {
            id: id.to_string(),
            conversation_id: conversation_id.to_string(),
            role: "assistant".into(),
            seq: turns.len() as i64,
            content: String::new(),
            created_at: times[id].clone(),
            attachments_json: None,
            parts_json: None,
            error: Some(message.to_string()),
        })
        .into_iter()
        .collect();
    ai_chat_commit_inner(&mut g.conn, conversation_id, &events, &presentation, &stubs).unwrap();
}

/// `library_load`'s query (`library::BOOK_SELECT`, private to its module).
const BOOK_SELECT: &str = "SELECT b.id, b.title, b.author, b.format, b.file_name, b.mime_type,
        b.file_size, b.cover_status, b.cover_blob_key,
        (bo.storage_uri IS NOT NULL) AS cover_local, bo.sha256 AS cover_version,
        b.created_at, b.updated_at, b.last_opened_at, b.progress_percent,
        b.reading_status, b.progress_json, b.starred, b.collection_id, b.narrativity, b.spoiler_sensitive
   FROM books b
   LEFT JOIN blob_objects bo ON bo.key = b.cover_blob_key AND bo.deleted_at IS NULL";

fn hex_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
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
    let rows: Vec<LibraryBook> = conn
        .prepare(BOOK_SELECT)
        .unwrap()
        .query_map([], row_to_library_book)
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for book in rows {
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
    for (plugin, collection) in [("dictionary", "vocabulary"), ("jumper", "bookmarks")] {
        for doc in plugin_docs_list_inner(conn, plugin, collection, None, None, Some(true)).unwrap()
        {
            plugin_documents.push(json!({"pluginId": plugin, "collection": collection,
                "id": doc.id, "json": doc.json, "bookId": doc.book_id, "anchor": doc.anchor}));
        }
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
        "annotations": annotations,
        "conversations": conversations,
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
        "profileSummary": profile.summary,
        "blobs": blobs,
        "absent": {
            "books": removed_books, "collections": removed_collections,
            "annotations": removed_annotations, "messages": removed_messages,
        },
    })
}
