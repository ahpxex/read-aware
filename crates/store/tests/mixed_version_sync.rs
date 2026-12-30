//! Mixed-version sync: this build's store and a released build's store on one
//! account.
//!
//! Users update their devices one at a time, so a released build keeps
//! syncing with this one for a while. `tests/mixed_version/run.sh <tag>` plays
//! the scenario in `tests/mixed_version/scenario.rs` between a device running
//! the release's own store code (compiled from a checkout of the tag, starting
//! from that release's upgrade fixture library) and a device running this
//! build, exchanging events as the sync envelope carries them. The rounds
//! below are this build's half; they only run under `run.sh` (they read the
//! run's directory from `RA_MIXED_WORK`), so a plain `cargo test` skips them.
//! What they prove:
//!
//! - every event an older release wrote applies here, none dormant (R2, R8);
//! - after the old device updates (its library opened by this build), both
//!   logs hold the same events, nothing is left dormant, each device's
//!   projections are its log's replay, every domain projection
//!   (`apply::DIFF_SPECS`) is identical, and the documented outcomes of the
//!   concurrent edits hold (R8).
//!
//! The release's half checks itself while it is still old: its projections
//! stay its own log's replay, and a pull of this build's events either
//! applies, parks what it cannot apply (v0.7.1 on), or stops on a refusal its
//! entry file names as a known limit of that release.
include!("mixed_version/peer.rs");
include!("mixed_version/scenario.rs");

use read_aware_store::import::{
    import_book, ImportBookOutcome, ImportBookRequest, ImportIntent, StageFrom,
};
use std::collections::BTreeMap;

fn outbox_page(conn: &rusqlite::Connection, limit: i64) -> Result<Vec<EventRow>, CommandError> {
    sync_outbox_events_inner(conn, limit, None)
}

fn new_peer(run: &Run) -> Peer {
    Peer::open(&run.new_dir(), "new")
}

/// A pull that may only bring events this build applies in full.
fn assert_applies_everything(who: &str, peer: &Peer, outcome: &PullOutcome) {
    assert!(
        outcome.stalled.is_none(),
        "{who}: the pull stopped: {:?}",
        outcome.stalled
    );
    assert_eq!(peer.dormant(), Vec::new(), "{who}: events left dormant");
    let verify = peer.verify();
    assert!(
        verify.consistent,
        "{who}: projections drifted from the log: {:?}",
        verify
            .drift
            .iter()
            .map(|d| (&d.table, &d.samples))
            .collect::<Vec<_>>()
    );
}

fn id(recorded: &Value, file: &str) -> String {
    recorded[file].as_str().unwrap().to_string()
}

/// R2: a device with books of its own joins the account and pulls the old
/// device's history.
#[test]
#[ignore = "a round of tests/mixed_version/run.sh"]
fn r2_new_device_imports_then_joins() {
    let run = Run::from_env();
    let mut new = new_peer(&run);
    let session = ImportSession::claim(&new.dir).unwrap();
    let mut copies = serde_json::Map::new();
    for file in ["garden.epub", "river.fb2", "tales.txt", "night.cbz"] {
        let request = ImportBookRequest {
            book_id: uuid::Uuid::new_v4().to_string(),
            file_name: file.to_string(),
            mime_type: None,
            source_path: None,
            origin: Some("user".to_string()),
            dedupe_by_name: true,
        };
        let path = run.books.join(file);
        match import_book(
            &new.db,
            &new.dir,
            session.owner(),
            &request,
            StageFrom::File(&path),
            ImportIntent::Record,
        )
        .unwrap()
        {
            ImportBookOutcome::Imported { book, .. } => {
                copies.insert(file.to_string(), Value::String(book.id));
            }
            ImportBookOutcome::Duplicate { book } => panic!("{file} is a duplicate of {}", book.id),
        }
    }
    run.record("new-books", &Value::Object(copies));
    let pushed = new.push(&run.relay(), outbox_page);
    let pulled = new.pull(&run.relay());
    assert_applies_everything("the new device pulling the old history", &new, &pulled);
    let old_books = run.recorded("old-books");
    for file in ["garden.epub", "notes.pdf", "tales.txt", "river.fb2"] {
        let book = id(&old_books, file);
        let present: bool = new
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
                params![book],
                |r| r.get(0),
            )
            .unwrap();
        assert!(present, "the old device's {file} reached the new device");
    }
    println!(
        "[{}] r2: the new device pushed {pushed} events and applied {} old ones",
        run.tag, pulled.appended
    );
}

/// R4: the new device writes what the new release writes, on data nobody
/// else is changing (A1 in `scenario.rs`): every release must be able to read
/// it (R5).
#[test]
#[ignore = "a round of tests/mixed_version/run.sh"]
fn r4_new_device_writes_the_new_release() {
    let run = Run::from_env();
    let mut new = new_peer(&run);
    let old_books = run.recorded("old-books");
    let copies = run.recorded("new-books");
    let (garden, river) = (id(&old_books, "garden.epub"), id(&old_books, "river.fb2"));
    let night = id(&copies, "night.cbz");

    new.commit(vec![
        ("book.metadataEdited", "user", json!({"bookId": garden, "fields": {"series": "Seasons", "seriesIndex": 2}})),
        ("book.tagsChanged", "user", json!({"bookId": river, "add": ["Rivers", "Long reads"]})),
        ("book.rated", "user", json!({"bookId": river, "rating": 3.5})),
        ("book.spoilerProtectionSet", "user", json!({"bookId": river, "spoilerSensitive": true})),
        ("reminder.created", "user", json!({"reminderId": "mixed-rem-night", "title": "Night comics",
            "schedule": {"kind": "once", "at": "2027-03-01T21:00:00Z"}, "alarm": true, "bookId": night})),
    ]);
    read_a_page(&mut new, &garden);
    save_failed_chat(&mut new);
    new.save_roaming(
        MENU_CONFIG,
        json!({"primaryNav": {"visible": ["library", "agent"], "overflow": []},
            "readerToolbar": {"visible": ["toc", "search", "plugin:dictionary.lookup"], "overflow": ["bookmarks"]}}),
    );
    new.save_roaming(APP_SETTINGS, json!({"theme": "light", "language": "en"}));

    // `font_import_stage`, then `userFont.imported` with what it parsed: a
    // static font has no weight axis, so weightMax is null.
    let font = std::fs::read(run.books.join("garamond.woff2")).unwrap();
    let sha = content_version(&run.books.join("garamond.woff2"))["sha256:".len()..].to_string();
    let key = format!("userfont:{sha}");
    put_blob_inner(&new.conn(), &new.dir, &key, Some("font/woff2"), &font).unwrap();
    new.commit(vec![(
        "userFont.imported",
        "user",
        json!({
            "fontId": sha, "name": "EB Garamond", "format": "woff2", "fileName": "garamond.woff2",
            "mimeType": "font/woff2", "byteSize": font.len(), "sha256": sha, "blobKey": key,
            "weight": 400, "weightMax": null, "italic": false,
        }),
    )]);

    let pushed = new.push(&run.relay(), outbox_page);
    println!(
        "[{}] r4: the new device wrote and pushed {pushed} events",
        run.tag
    );
}

/// The reader tracker and `flushReadingSessions`: a page turn noted in this
/// hour's bucket (its position stamped by the store's clock, with the
/// counter v72 added), closed into one `book.sessionRecorded`.
fn read_a_page(peer: &mut Peer, book: &str) {
    let at = now_ms();
    let stamp = apply::iso_from_millis(at);
    let (day, hour) = (&stamp[..10], stamp[11..13].parse::<i64>().unwrap());
    reading_session_accrue_inner(&peer.conn(), book, day, hour, 90_000, at).unwrap();
    reading_session_position_inner(
        &peer.conn(),
        book,
        day,
        hour,
        at,
        &json!({
        "locator": "epubcfi(/6/6!/4/2/1:30)", "chapterHref": "chapter2.xhtml", "currentLocation": 8,
        "totalLocations": 12, "progressPercent": 0.66, "status": "reading"}),
    )
    .unwrap();
    let buckets = reading_sessions_pending_inner(&peer.conn()).unwrap();
    let mut events = Vec::new();
    for bucket in buckets {
        let mut progress = bucket.progress.clone();
        progress["observedAt"] = json!(bucket.position_at.unwrap_or(bucket.last_at));
        if let Some(counter) = bucket.position_counter {
            progress["observedCounter"] = json!(counter);
        }
        let payload = json!({
            "bookId": bucket.book_id, "ms": bucket.ms, "startedAt": bucket.started_at,
            "endedAt": bucket.last_at, "localDay": bucket.local_day, "localHour": bucket.local_hour,
            "progress": progress,
        });
        events.push(peer.event("book.sessionRecorded", "user", payload));
    }
    reading_session_flush_inner(&mut peer.conn(), &events).unwrap();
}

/// R6: the new device edits, without having pulled what the old device wrote
/// meanwhile, the books and shelves the old device changed (A2).
#[test]
#[ignore = "a round of tests/mixed_version/run.sh"]
fn r6_new_device_edits_while_apart() {
    let run = Run::from_env();
    let mut new = new_peer(&run);
    let old_books = run.recorded("old-books");
    let copies = run.recorded("new-books");
    let (garden, notes, tales, river) = (
        id(&old_books, "garden.epub"),
        id(&old_books, "notes.pdf"),
        id(&old_books, "tales.txt"),
        id(&old_books, "river.fb2"),
    );
    let (garden_copy, river_copy, tales_copy, night) = (
        id(&copies, "garden.epub"),
        id(&copies, "river.fb2"),
        id(&copies, "tales.txt"),
        id(&copies, "night.cbz"),
    );
    let garden_version = content_version(&run.books.join("garden.epub"));

    // Duplicates: the pairs `merge_commit` folds, as its events.
    new.commit(vec![(
        "book.merged",
        "user",
        json!({"keepId": tales, "mergedId": tales_copy}),
    )]);
    new.commit(vec![(
        "highlight.created",
        "user",
        json!({"highlightId": GARDEN_COPY_HIGHLIGHT, "bookId": garden_copy,
            "range": {"bookId": garden_copy, "contentVersion": garden_version, "cfi": "epubcfi(/6/4!/4/2,/1:0,/1:12)"},
            "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:12)", "text": "The gardener", "color": "yellow"}),
    )]);
    new.commit(vec![(
        "book.merged",
        "user",
        json!({"keepId": garden, "mergedId": garden_copy}),
    )]);
    new.commit(vec![(
        "book.merged",
        "user",
        json!({"keepId": river, "mergedId": river_copy}),
    )]);
    // Writes for a book and a shelf the old device removed meanwhile.
    new.commit(vec![
        (
            "note.created",
            "user",
            json!({"noteId": "mixed-note-notes", "bookId": notes, "body": "Written for a removed book."}),
        ),
        (
            "book.tagsChanged",
            "user",
            json!({"bookId": notes, "add": ["Field guides"]}),
        ),
        (
            "book.starred",
            "user",
            json!({"bookId": notes, "starred": true}),
        ),
        ("reminder.created", "user", json!({"reminderId": "mixed-rem-notes", "title": "Finish the field notes",
            "schedule": {"kind": "weekly", "time": "20:00", "weekdays": [6]}, "alarm": false, "bookId": notes})),
        (
            "book.addedToCollection",
            "user",
            json!({"bookId": night, "collectionId": LATER}),
        ),
    ]);
    // Within the limit here; past it together with the old device's tags.
    new.commit(vec![(
        "book.tagsChanged",
        "user",
        json!({"bookId": garden, "add": tag_names("new")}),
    )]);
    let pushed = new.push(&run.relay(), outbox_page);
    println!(
        "[{}] r6: the new device wrote and pushed {pushed} events",
        run.tag
    );
}

/// `saveConversation` of a turn that failed after two tool calls: the
/// assistant's parts record one call interrupted and one failed with a code,
/// and the failed turn's stub keeps its error code.
fn save_failed_chat(peer: &mut Peer) {
    let thread = "thread-mixed-0001";
    let asked = peer.event(
        "aiConversation.started",
        "user",
        json!({"conversationId": thread, "bookId": null}),
    );
    let created_at = apply::iso_from_millis(asked.hlc.wall_ms);
    let events = vec![
        asked,
        peer.event("aiMessage.appended", "user", json!({"messageId": "mixed-msg-1", "conversationId": thread,
            "role": "user", "seq": 0, "content": "Find the river chapter.", "attachments": null})),
        peer.event("aiMessage.appended", "agent", json!({"messageId": "mixed-msg-2", "conversationId": thread,
            "role": "assistant", "seq": 1, "content": "Searching your library.", "attachments": null,
            "questionId": "mixed-msg-1"})),
    ];
    let parts = json!([
        {"type": "text", "text": "Searching your library."},
        {"type": "tool", "id": "call-1", "tool": "search_library", "detail": "river", "state": "interrupted"},
        {"type": "tool", "id": "call-2", "tool": "read_book", "state": "error", "errorCode": "library/book-not-found"},
    ]);
    let presentation = vec![
        AiMessagePresentation {
            id: "mixed-msg-1".into(),
            seq: 0,
            parts_json: None,
        },
        AiMessagePresentation {
            id: "mixed-msg-2".into(),
            seq: 1,
            parts_json: Some(parts.to_string()),
        },
    ];
    let stub = AiMessage {
        id: "mixed-msg-3".into(),
        conversation_id: thread.into(),
        role: "assistant".into(),
        seq: 2,
        content: String::new(),
        created_at,
        attachments_json: None,
        parts_json: None,
        error: Some("The API key was rejected.".into()),
        error_code: Some("ai/invalid-key".into()),
        chapter_href: None,
        question_id: None,
    };
    ai_chat_commit_inner(&mut peer.conn(), thread, &events, &presentation, &[stub]).unwrap();
}

/// Every domain projection, as `verify_inner` compares them.
fn projections(peer: &Peer) -> BTreeMap<&'static str, BTreeMap<String, i64>> {
    let mut conn = peer.conn();
    let tx = conn.transaction().unwrap();
    let snapshot = apply::DIFF_SPECS
        .iter()
        .map(|spec| (spec.table, snapshot_table(&tx, spec).unwrap()))
        .collect();
    tx.rollback().unwrap();
    snapshot
}

fn library_schema(dir: &Path) -> i64 {
    let conn = rusqlite::Connection::open(dir.join("read-aware.db")).unwrap();
    conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

/// R8: the new device pulls the old device's concurrent writes; then the old
/// device updates to this build, and the two converge.
#[test]
#[ignore = "a round of tests/mixed_version/run.sh"]
fn r8_both_devices_converge_after_the_old_device_updates() {
    let run = Run::from_env();
    let relay = run.relay();
    let mut new = new_peer(&run);
    let pulled = new.pull(&relay);
    assert_applies_everything(
        "the new device pulling the old device's writes",
        &new,
        &pulled,
    );

    let old_schema = library_schema(&run.old_dir());
    let mut old = Peer::open(&run.old_dir(), &format!("old-{}", run.tag));
    // The update itself (migrations, then the boot's finalize) must settle
    // everything the old release logged without applying it, or applied
    // under its own rules, before any new event could force a replay.
    finalize_staged_events_inner(&mut old.conn(), &run.old_dir()).unwrap();
    let updated = old.verify();
    assert!(
        updated.consistent,
        "the update left projections the log does not give: {:?}",
        updated
            .drift
            .iter()
            .map(|d| (&d.table, &d.samples))
            .collect::<Vec<_>>()
    );
    let caught_up = old.pull(&relay);
    old.push(&relay, outbox_page);
    let last = new.pull(&relay);
    let settled = old.pull(&relay);
    for (who, peer, outcome) in [
        ("the updated old device", &old, &caught_up),
        ("the new device", &new, &last),
        ("the updated old device, settled", &old, &settled),
    ] {
        assert_applies_everything(who, peer, outcome);
    }
    println!(
        "[{}] r8: the old device updated from schema v{old_schema} and applied {} events it had not",
        run.tag, caught_up.appended
    );

    assert_eq!(
        old.log_ids(),
        new.log_ids(),
        "both devices hold every event"
    );
    let (old_state, new_state) = (projections(&old), projections(&new));
    let diverged: Vec<String> = new_state
        .iter()
        .filter(|(table, rows)| old_state.get(*table) != Some(*rows))
        .map(|(table, rows)| {
            let theirs = &old_state[table];
            let only_new: Vec<&String> = rows.keys().filter(|r| !theirs.contains_key(*r)).take(2).collect();
            let only_old: Vec<&String> = theirs.keys().filter(|r| !rows.contains_key(*r)).take(2).collect();
            format!("{table}: only on the new device {only_new:?}, only on the updated one {only_old:?}")
        })
        .collect();
    assert!(
        diverged.is_empty(),
        "projections diverged:\n{}",
        diverged.join("\n")
    );

    let old_books = run.recorded("old-books");
    let copies = run.recorded("new-books");
    let old_tagged = run.recorded("old-b1")["tags"].as_bool().unwrap();
    for peer in [&old, &new] {
        assert_documented_outcomes(peer, &old_books, &copies, old_tagged);
    }
    assert_presentation_stays_home(&old);
}

/// What `docs/architecture/sync-engine.md` says concurrent edits of one book
/// or shelf come to, on either device.
fn assert_documented_outcomes(peer: &Peer, old_books: &Value, copies: &Value, old_tagged: bool) {
    let conn = peer.conn();
    let exists = |sql: &str, arg: &str| -> bool {
        conn.query_row(&format!("SELECT EXISTS({sql})"), params![arg], |r| r.get(0))
            .unwrap()
    };
    let book = |id: &str| exists("SELECT 1 FROM books WHERE id = ?1", id);
    let (garden, notes, tales, river) = (
        id(old_books, "garden.epub"),
        id(old_books, "notes.pdf"),
        id(old_books, "tales.txt"),
        id(old_books, "river.fb2"),
    );
    let (garden_copy, river_copy, tales_copy, night) = (
        id(copies, "garden.epub"),
        id(copies, "river.fb2"),
        id(copies, "tales.txt"),
        id(copies, "night.cbz"),
    );
    // A merge into a keeper removed first leaves the copy as the one book.
    assert!(
        !book(&tales) && book(&tales_copy),
        "tales: the copy stays as the one book"
    );
    // A copy removed before the merge is not merged, and what was written for
    // it stays gone.
    assert!(
        !book(&garden_copy) && book(&garden),
        "garden: the removed copy stays removed"
    );
    assert!(
        !exists(
            "SELECT 1 FROM annotations WHERE id = ?1",
            GARDEN_COPY_HIGHLIGHT
        ),
        "a highlight on the removed garden copy stays gone"
    );
    // Removing the copy another device merged away leaves the keeper, and a
    // highlight written for that copy lands on the keeper with its range.
    assert!(
        book(&river) && !book(&river_copy),
        "river: the keeper stays"
    );
    let (on, range_book): (String, Option<String>) = conn
        .query_row(
            "SELECT book_id, json_extract(range_json, '$.bookId') FROM annotations WHERE id = ?1",
            params![RIVER_COPY_HIGHLIGHT],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("the highlight on the merged-away river copy");
    assert_eq!(
        (on.as_str(), range_book.as_deref()),
        (river.as_str(), Some(river.as_str()))
    );
    // Writes for a removed book do not bring it back.
    assert!(!book(&notes), "notes stays removed");
    assert!(!exists(
        "SELECT 1 FROM annotations WHERE book_id = ?1",
        &notes
    ));
    assert!(!exists(
        "SELECT 1 FROM book_tags WHERE book_id = ?1",
        &notes
    ));
    let reminder_book: Option<String> = conn
        .query_row(
            "SELECT book_id FROM reminders WHERE id = 'mixed-rem-notes'",
            [],
            |r| r.get(0),
        )
        .expect("a reminder outlives its book");
    assert_eq!(reminder_book, None);
    // A book filed into a removed collection stays on no collection.
    let collection: Option<String> = conn
        .query_row(
            "SELECT collection_id FROM books WHERE id = ?1",
            params![night],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        collection, None,
        "night was filed into a collection removed first"
    );
    // Two devices tagging one book past the limit keep every tag.
    let mut expected: Vec<String> = tag_names("new");
    if old_tagged {
        expected.extend(tag_names("old"));
    }
    for tag in &expected {
        assert!(
            exists(
                &format!("SELECT 1 FROM book_tags WHERE book_id = '{garden}' AND name = ?1"),
                tag
            ),
            "garden keeps the tag {tag}"
        );
    }
    // The setting written last wins.
    let settings: String = conn
        .query_row(
            "SELECT value_json FROM synced_preferences WHERE key = ?1",
            params![APP_SETTINGS],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&settings).unwrap(),
        last_app_settings()
    );
    assert!(exists(
        "SELECT 1 FROM synced_preferences WHERE key = ?1",
        MENU_CONFIG
    ));
}

/// Chat presentation is device-local (`ai_chat_commit` writes it beside the
/// events, which carry role, content and attachments only): the failed turn's
/// stub with its error code and the tool calls' outcomes in `parts_json` never
/// reach the other device, whatever its version.
fn assert_presentation_stays_home(old: &Peer) {
    let conn = old.conn();
    let stub: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_messages WHERE id = 'mixed-msg-3')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!stub, "an error stub is not a conversation fact");
    let parts: Option<String> = conn
        .query_row(
            "SELECT parts_json FROM ai_messages WHERE id = 'mixed-msg-2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(parts, None, "parts travel with no event");
}
