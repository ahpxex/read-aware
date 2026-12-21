//! Upgrade-fixture generator for v0.5.x (schema v25).
//!
//! Not compiled in this repository: `crates/store/tests/upgrade/generate.sh`
//! copies it into a checkout of the release tag as
//! `apps/desktop/src-tauri/src/storage/upgrade_fixture_gen.rs`, where it runs
//! as an ignored unit test of that release's own storage code. Every row is
//! written the way that release's frontend wrote it: domain events through
//! `commit_events`, book files through the blob store, and the few device-local
//! writes (covers cache, chat presentation, settings, plugin documents) through
//! the release's IPC commands. The manifest is then read back through the
//! release's read commands, so it records what that build itself reported.
use super::*;
use serde_json::{json, Map};
use std::collections::BTreeMap;
use tauri::Manager;

struct Gen {
    app: tauri::App<tauri::test::MockRuntime>,
    data_dir: PathBuf,
    books_dir: PathBuf,
    seq: i64,
    /// This install's device id (`local_device_get`), the HLC tiebreaker.
    device: String,
    /// The last HLC handed out: events are stamped from the real clock, as the
    /// frontend's HLC does, so they interleave with the `strftime('now')`
    /// stamps the release's own commands write.
    last_hlc: (i64, i64),
    /// When each chat message was first created (`ChatMessage.createdAt`).
    message_times: BTreeMap<String, String>,
}

impl Gen {
    fn db(&self) -> State<'_, Db> {
        self.app.state::<Db>()
    }

    fn event(
        &mut self,
        event_type: &str,
        origin: &str,
        payload: Value,
        created_at: Option<String>,
    ) -> EventRow {
        self.seq += 1;
        let (aggregate_type, aggregate_key) = aggregate_of(event_type);
        let now = now_ms();
        self.last_hlc = if now > self.last_hlc.0 {
            (now, 0)
        } else {
            (self.last_hlc.0, self.last_hlc.1 + 1)
        };
        EventRow {
            id: format!("fixture-v0-5-event-{:04}", self.seq),
            event_type: event_type.to_string(),
            hlc: Hlc {
                wall_ms: self.last_hlc.0,
                counter: self.last_hlc.1,
                device_id: self.device.clone(),
            },
            schema_version: Some(1),
            aggregate_type: Some(aggregate_type.to_string()),
            aggregate_id: payload
                .get(aggregate_key)
                .and_then(Value::as_str)
                .map(str::to_string),
            actor_id: Some("local".to_string()),
            origin: Some(origin.to_string()),
            created_at,
            payload,
        }
    }

    fn commit(&mut self, drafts: Vec<(&str, &str, Value)>) {
        self.commit_dated(
            drafts
                .into_iter()
                .map(|(t, o, p)| (t, o, p, None))
                .collect(),
        );
    }

    /// Drafts whose envelope carries the fact's own time (`createdAt`), as the
    /// conversation store stamps each message.
    fn commit_dated(&mut self, drafts: Vec<(&str, &str, Value, Option<String>)>) {
        let events: Vec<EventRow> = drafts
            .into_iter()
            .map(|(t, origin, payload, created_at)| self.event(t, origin, payload, created_at))
            .collect();
        commit_events(events, self.db()).expect("commit_events");
    }

    /// `importBook` (book-import.ts) for an in-memory source: the bytes go
    /// into the blob store, `library_stage_import` hashes them, extracts
    /// metadata and the cover natively, then the frontend commits
    /// `book.imported` plus the cover verdict. The command takes the Wry
    /// `AppHandle`, so this follows its blob-source branch step by step through
    /// the same functions.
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
        let (sha256, path) = {
            let db = self.db();
            let conn = db.0.lock().unwrap();
            let put =
                put_blob_inner(&conn, &self.data_dir, &key, Some(mime), &bytes).expect("put_blob");
            assert!(find_book_by_sha_inner(&conn, &put.sha256, Some(book_id))
                .unwrap()
                .is_none());
            let (path, _) = get_blob_record_inner(&conn, &self.data_dir, &key)
                .unwrap()
                .unwrap();
            (put.sha256, path)
        };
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
                        let db = self.db();
                        let conn = db.0.lock().unwrap();
                        crate::covers::store_cover(&conn, &self.data_dir, book_id, &normalized)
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
                "sourceBlobKey": key, "sourceSha256": sha256,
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

    /// A roaming setting (`roaming-preferences.ts`): the KV write, then its
    /// `preference.changed` event with device-local fields stripped.
    fn save_roaming(&mut self, key: &str, value: Value, published: Value) {
        set_kv(key.into(), value.to_string(), self.db()).unwrap();
        self.commit(vec![(
            "preference.changed",
            "user",
            json!({"key": key, "value": published}),
        )]);
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn aggregate_of(event_type: &str) -> (&'static str, &'static str) {
    match event_type.split('.').next().unwrap() {
        "book" => ("book", "bookId"),
        "collection" => ("collection", "collectionId"),
        "highlight" => ("highlight", "highlightId"),
        "note" => ("note", "noteId"),
        "ask" => ("ask", "askId"),
        "aiConversation" | "aiMessage" => ("conversation", "conversationId"),
        "memory" => ("memory", "memoryId"),
        "preference" => ("preference", "key"),
        other => panic!("no aggregate for {other}"),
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
    run_migrations(&mut conn).unwrap();
    externalize_inline_blobs(&conn, &data_dir).unwrap();
    let device = ensure_local_device(&conn).unwrap();

    let app = tauri::test::mock_app();
    app.manage(Db(Mutex::new(conn)));
    app.manage(DataDir(data_dir.clone()));
    let mut g = Gen {
        app,
        data_dir: data_dir.clone(),
        books_dir,
        seq: 0,
        device,
        last_hlc: (0, 0),
        message_times: BTreeMap::new(),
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
    // A PDF's title and author wait for the engine (pdf.js); its enrichment
    // pass commits them (`applyParsedBook`).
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
    // `addVirtualLibraryBook`.
    g.commit(vec![
        (
            "book.imported",
            "plugin",
            json!({"bookId": VIRTUAL, "title": "Feed: Morning Digest", "author": "",
            "format": "virtual", "fileName": "", "fileSize": 0, "sourceBlobKey": ""}),
        ),
        (
            "book.coverExtracted",
            "plugin",
            json!({"bookId": VIRTUAL, "status": "none"}),
        ),
    ]);
    // The plugin context then binds the book to its content provider
    // (`bindVirtualBook`): the registry the reader resolves the book through.
    set_kv(
        "read-aware-virtual-books".into(),
        json!({VIRTUAL: {"pluginId": "rss-reader", "providerId": "feed", "key": "https://example.org/morning.xml"}})
            .to_string(),
        g.db(),
    )
    .unwrap();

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

    // ── Reading ────────────────────────────────────────────────────────────
    g.commit(vec![
        ("book.opened", "user", json!({"bookId": GARDEN})),
        ("book.progressed", "user", json!({"bookId": GARDEN, "locator": "epubcfi(/6/4!/4/2/1:0)",
            "chapterHref": "chapter1.xhtml", "currentLocation": 3, "totalLocations": 12,
            "progressPercent": 0.25, "status": "reading"})),
        ("book.progressed", "user", json!({"bookId": GARDEN, "locator": "epubcfi(/6/6!/4/2/1:12)",
            "chapterHref": "chapter2.xhtml", "currentLocation": 7, "totalLocations": 12,
            "progressPercent": 0.58, "status": "reading"})),
        ("book.opened", "user", json!({"bookId": NOTES})),
        ("book.progressed", "user", json!({"bookId": NOTES, "locator": "page:1",
            "currentLocation": 1, "totalLocations": 1, "progressPercent": 1, "status": "finished"})),
        ("book.finished", "user", json!({"bookId": NOTES, "finished": true})),
        ("book.opened", "user", json!({"bookId": RIVER})),
        ("book.progressed", "user", json!({"bookId": RIVER, "locator": "epubcfi(/6/2!/4/2/1:5)",
            "currentLocation": 1, "totalLocations": 4, "progressPercent": 0.25, "status": "reading"})),
        ("book.finished", "user", json!({"bookId": RIVER, "finished": true})),
        ("book.finished", "user", json!({"bookId": RIVER, "finished": false})),
    ]);
    // Ticks from the last few days, bucketed the way the tracker stamps them
    // (UTC here; the tracker uses the device's zone).
    let start = now_ms() - 3 * 86_400_000;
    for (book, ms, offset_min) in [
        (GARDEN, 300_000, 0),
        (GARDEN, 180_000, 720),
        (GARDEN, 240_000, 1320),
        (NOTES, 600_000, 2100),
        (RIVER, 90_000, 3060),
    ] {
        let at = start + offset_min * 60_000;
        let stamp = iso_from_millis(at);
        let (day, hour) = (&stamp[..10], stamp[11..13].parse::<i64>().unwrap());
        g.commit(vec![(
            "book.timeRecorded",
            "user",
            json!({"bookId": book, "ms": ms, "atEpochMs": at, "localDay": day, "localHour": hour}),
        )]);
    }

    // ── Annotations ────────────────────────────────────────────────────────
    g.commit(vec![
        ("highlight.created", "user", json!({"highlightId": "hl-0001", "bookId": GARDEN,
            "anchor": "epubcfi(/6/4!/4/2,/1:4,/1:40)", "chapterHref": "chapter1.xhtml",
            "text": "gardener kept the lavender beds in perfect", "color": "yellow"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0002", "bookId": GARDEN,
            "anchor": "epubcfi(/6/6!/4/2,/1:0,/1:6)", "chapterHref": "chapter2.xhtml",
            "text": "养成好习惯", "color": "green", "style": "underline"})),
        ("highlight.recolored", "user", json!({"highlightId": "hl-0001", "color": "blue"})),
        ("highlight.created", "user", json!({"highlightId": "hl-0003", "bookId": GARDEN,
            "anchor": "epubcfi(/6/4!/4/4,/1:0,/1:8)", "chapterHref": "chapter1.xhtml",
            "text": "Patience", "color": "pink"})),
        ("highlight.removed", "user", json!({"highlightId": "hl-0003"})),
        ("note.created", "user", json!({"noteId": "nt-0001", "bookId": GARDEN, "highlightId": "hl-0001",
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
    ]);

    // A second record of the same tales, read a little on another occasion,
    // folds into the first (`reconcileDuplicateBooks`): its highlight and
    // reading time move to the keeper.
    g.commit(vec![
        (
            "highlight.created",
            "user",
            json!({"highlightId": "hl-0005", "bookId": TALES_COPY,
            "anchor": "txt:3:4", "text": "clockmaker", "color": "yellow"}),
        ),
        (
            "book.timeRecorded",
            "user",
            json!({"bookId": TALES_COPY, "ms": 45_000, "atEpochMs": now_ms() - 86_400_000,
            "localDay": iso_from_millis(now_ms() - 86_400_000)[..10].to_string(),
            "localHour": iso_from_millis(now_ms() - 86_400_000)[11..13].parse::<i64>().unwrap()}),
        ),
        (
            "book.merged",
            "system",
            json!({"keepId": TALES, "mergedId": TALES_COPY}),
        ),
    ]);

    // The agent's book-level judgements (`saveDigest`, `setBookNarrativity`).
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

    // A removed book takes its file and annotations with it (`deleteBookRecords`).
    g.commit(vec![("book.removed", "user", json!({"bookId": NIGHT}))]);
    library_release_book_files(vec![NIGHT.into()], g.db(), g.app.state::<DataDir>()).unwrap();

    // ── Conversations (`saveConversation`: events, then the presentation replace) ─
    let garden_turns = vec![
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
    // A retried turn: the last answer is truncated (`aiMessage.removed`) and a
    // failed retry leaves a local error stub no event describes.
    save_conversation(
        &mut g,
        GARDEN,
        &garden_turns[..3],
        Some(("msg-0005", "The model provider timed out.")),
    );
    let global_turns = vec![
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
    let cleared_turns = vec![("msg-0201", "user", "Scratch question.", None, None)];
    save_conversation(&mut g, CLEARED_THREAD, &cleared_turns, None);
    // `clearConversation`.
    g.commit(vec![(
        "aiConversation.cleared",
        "user",
        json!({"conversationId": CLEARED_THREAD}),
    )]);
    // The frontend's second IPC round trip: the command stamps its own clock.
    std::thread::sleep(std::time::Duration::from_millis(3));
    ai_chat_clear(CLEARED_THREAD.into(), g.db()).unwrap();

    // ── Memory ─────────────────────────────────────────────────────────────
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
    ]);

    // ── Device-local settings and plugin documents ─────────────────────────
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "dark", "language": "en"}),
        json!({"theme": "dark", "language": "en"}),
    );
    g.save_roaming(
        "read-aware-ai-config",
        json!({"provider": "openai", "model": "gpt-4.1-mini", "apiKey": "sk-local-only"}),
        json!({"provider": "openai", "model": "gpt-4.1-mini"}),
    );
    g.save_roaming(
        "read-aware-app-settings",
        json!({"theme": "light", "language": "en"}),
        json!({"theme": "light", "language": "en"}),
    );
    for (key, value) in [
        (
            "read-aware-reader-settings",
            json!({"fontSize": 19, "lineHeight": 1.6, "fontFamily": "serif"}),
        ),
        (
            "read-aware-library-view",
            json!({"sort": "recent", "layout": "grid"}),
        ),
    ] {
        set_kv(key.into(), value.to_string(), g.db()).unwrap();
    }
    // The agent's profile port (`putProfileSummary`) kept the summary as a raw
    // localKV string until profile.updated events replaced it.
    set_kv(
        "read-aware-agent-profile".into(),
        "Reads literary fiction slowly, mostly in the evening.".into(),
        g.db(),
    )
    .unwrap();
    set_kv("read-aware-transient".into(), "1".into(), g.db()).unwrap();
    delete_kv("read-aware-transient".into(), g.db()).unwrap();
    plugin_docs_put("dictionary".into(), "vocabulary".into(), "word-lavender".into(),
        json!({"word": "lavender", "definition": "a fragrant plant", "addedAt": "2026-08-12T10:00:00.000Z"}).to_string(),
        Some(GARDEN.into()), Some("epubcfi(/6/4!/4/2,/1:22,/1:30)".into()), g.db()).unwrap();
    plugin_docs_put(
        "dictionary".into(),
        "vocabulary".into(),
        "word-willow".into(),
        json!({"word": "willow", "definition": "a tree near water"}).to_string(),
        Some(RIVER.into()),
        None,
        g.db(),
    )
    .unwrap();

    // ── Manifest, read back through this release's own read commands ───────
    let manifest = read_manifest(
        &g,
        &[NIGHT, TALES_COPY],
        &[TEMP],
        &["hl-0003", "nt-0003", "hl-0004"],
        &["msg-0004", "msg-0201"],
    );
    finalize(g);
    std::fs::write(
        out.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap() + "\n",
    )
    .unwrap();
}

type Turn<'a> = (&'a str, &'a str, &'a str, Option<Value>, Option<Value>);

/// `saveConversation` (conversation-store.ts): diff against what was persisted,
/// commit the events, then `ai_chat_replace` the presentation transcript.
fn save_conversation(
    g: &mut Gen,
    conversation_id: &str,
    turns: &[Turn<'_>],
    error: Option<(&str, &str)>,
) {
    let previous: Vec<String> = ai_chat_load(conversation_id.into(), g.db())
        .unwrap()
        .into_iter()
        .filter(|row| row.error.is_none())
        .map(|row| row.id)
        .collect();
    for (id, ..) in turns {
        g.message_times
            .entry(id.to_string())
            .or_insert_with(|| iso_from_millis(now_ms()));
    }
    if let Some((id, _)) = error {
        g.message_times
            .entry(id.to_string())
            .or_insert_with(|| iso_from_millis(now_ms()));
    }
    let times = g.message_times.clone();
    let created = move |id: &str| times[id].clone();
    let mut drafts = Vec::new();
    if previous.is_empty() && !turns.is_empty() {
        let book_id = (!conversation_id.starts_with("thread-") && conversation_id != "__global__")
            .then_some(conversation_id);
        drafts.push((
            "aiConversation.started",
            "user",
            json!({"conversationId": conversation_id, "bookId": book_id}),
            Some(created(turns[0].0)),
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
        drafts.push((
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
            Some(created(id)),
        ));
    }
    for id in &previous {
        if !turns.iter().any(|(turn_id, ..)| turn_id == id) {
            drafts.push((
                "aiMessage.removed",
                "user",
                json!({"messageId": id, "conversationId": conversation_id}),
                None,
            ));
        }
    }
    g.commit_dated(drafts);
    let mut rows: Vec<AiMessage> = turns
        .iter()
        .enumerate()
        .map(|(seq, (id, role, content, attachments, parts))| AiMessage {
            id: id.to_string(),
            conversation_id: conversation_id.to_string(),
            role: role.to_string(),
            seq: seq as i64,
            content: content.to_string(),
            created_at: created(id),
            attachments_json: attachments.as_ref().map(js_attachments),
            parts_json: parts.as_ref().map(Value::to_string),
            error: None,
        })
        .collect();
    if let Some((id, message)) = error {
        rows.push(AiMessage {
            id: id.to_string(),
            conversation_id: conversation_id.to_string(),
            role: "assistant".into(),
            seq: rows.len() as i64,
            content: String::new(),
            created_at: created(id),
            attachments_json: None,
            parts_json: None,
            error: Some(message.to_string()),
        });
    }
    ai_chat_replace(conversation_id.into(), rows, g.db()).unwrap();
}

/// `JSON.stringify(message.attachments)`: the frontend's key order, which is
/// what the release stored in `attachments_json`.
fn js_attachments(list: &Value) -> String {
    let items: Vec<String> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            format!(
                r#"{{"kind":"selection","text":{},"cfiRange":{},"chapterHref":{}}}"#,
                a["text"], a["cfiRange"], a["chapterHref"]
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

fn iso_from_millis(ms: i64) -> String {
    apply::iso_from_millis(ms)
}

fn read_manifest(
    g: &Gen,
    removed_books: &[&str],
    removed_collections: &[&str],
    removed_annotations: &[&str],
    removed_messages: &[&str],
) -> Value {
    let db = g.db();
    let mut books = Map::new();
    let mut blobs = Map::new();
    for book in library_load(g.db()).unwrap() {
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
        let conn = db.0.lock().unwrap();
        let key = format!("bookfile:{}", book.id);
        if let Some((path, info)) = get_blob_record_inner(&conn, &g.data_dir, &key).unwrap() {
            let bytes = std::fs::read(path).unwrap();
            blobs.insert(
                key,
                json!({"sha256": hex_sha256(&bytes), "size": info.byte_size}),
            );
        }
    }
    let collections: Map<String, Value> = library_list_collections(g.db())
        .unwrap()
        .into_iter()
        .map(|c| (c.id, Value::String(c.name)))
        .collect();
    let annotations: Map<String, Value> = annotations_list(g.db())
        .unwrap()
        .into_iter()
        .map(|a| {
            (
                a.id.clone(),
                json!({
                    "bookId": a.book_id, "type": a.kind, "text": a.text, "content": a.content,
                    "color": a.color, "style": a.style, "cfiRange": a.cfi_range,
                    "chapterHref": a.chapter_href, "createdAt": a.created_at,
                }),
            )
        })
        .collect();
    let mut conversations: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut error_stubs = Vec::new();
    for m in ai_chat_load_all(g.db()).unwrap() {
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
    let memories: Map<String, Value> = memories_list_all(g.db())
        .unwrap()
        .into_iter()
        .map(|m| (m.id.clone(), json!({
            "scope": m.scope, "kind": m.kind, "content": m.content, "importance": m.importance,
            "evidenceCount": m.evidence_count, "pinned": m.pinned, "status": m.status,
        })))
        .collect();
    let wire = reading_time_load(g.db()).unwrap();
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
    let kv: BTreeMap<String, String> = load_kv_all(g.db()).unwrap().into_iter().collect();
    let mut plugin_documents = Vec::new();
    for doc in plugin_docs_list(
        "dictionary".into(),
        "vocabulary".into(),
        None,
        None,
        Some(true),
        g.db(),
    )
    .unwrap()
    {
        plugin_documents.push(json!({"pluginId": "dictionary", "collection": "vocabulary",
            "id": doc.id, "json": doc.json, "bookId": doc.book_id, "anchor": doc.anchor}));
    }
    plugin_documents.sort_by_key(|d| d["id"].as_str().unwrap().to_string());
    let preferences: Map<String, Value> = preferences_load_all(g.db())
        .unwrap()
        .into_iter()
        .map(|p| (p.key, Value::String(p.value_json)))
        .collect();
    let mut chapter_digests = Map::new();
    for book_id in books.keys() {
        for d in chapter_digests_list(g.db(), book_id.clone()).unwrap() {
            chapter_digests.insert(format!("{book_id}#{}", d.chapter_index), json!({
                "chapterHref": d.chapter_href, "summary": d.summary, "digestVersion": d.digest_version, "flavor": d.flavor,
            }));
        }
    }
    let conn = db.0.lock().unwrap();
    let book_aliases: Map<String, Value> = conn
        .prepare("SELECT merged_id, keep_id FROM book_aliases")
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
        "kv": kv,
        "pluginDocuments": plugin_documents,
        "preferences": preferences,
        "chapterDigests": chapter_digests,
        "bookAliases": book_aliases,
        "blobs": blobs,
        "absent": {
            "books": removed_books, "collections": removed_collections,
            "annotations": removed_annotations, "messages": removed_messages,
        },
    })
}

fn hex_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Fold the WAL into the main file so the fixture is one self-contained
/// database, as it is on disk after the app quits.
fn finalize(g: Gen) {
    let db = g.app.state::<Db>();
    let conn = db.0.lock().unwrap();
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .unwrap();
    conn.query_row("PRAGMA journal_mode = DELETE", [], |r| {
        r.get::<_, String>(0)
    })
    .unwrap();
}
