// The released build's device in a mixed-version sync run: its rounds of the
// scenario in `scenario.rs`, run by that release's own store code.
//
// Not compiled in this repository: `run.sh` copies this file, `peer.rs`,
// `scenario.rs` and the era's entry file (`old_v*.rs`, which defines
// `outbox_page`, `WRITES_TAGS` and `ALLOWED_STALLS`) into a checkout of the
// release tag, as the integration test `crates/store/tests/mixed_peer.rs` of
// that release's store crate. The device starts as the release's upgrade
// fixture library (what that release wrote with its own code), which
// `run.sh` copies to `<work>/old`.

fn old_peer(run: &Run) -> Peer {
    Peer::open(&run.old_dir(), &format!("old-{}", run.tag))
}

/// What the old device saw, for the report and the converging round.
fn record_pull(run: &Run, peer: &Peer, round: &str, outcome: &PullOutcome) {
    let verify = peer.verify();
    let dormant: Vec<Value> = peer
        .dormant()
        .into_iter()
        .map(|(id, kind, reason)| json!({"id": id, "type": kind, "reason": reason}))
        .collect();
    run.record(
        round,
        &json!({
            "pull": outcome,
            "dormant": dormant,
            "consistent": verify.consistent,
            "drift": verify.drift.iter().map(|d| json!({
                "table": d.table, "onlyLive": d.only_live, "onlyReplayed": d.only_replayed,
                "samples": d.samples,
            })).collect::<Vec<_>>(),
        }),
    );
    println!(
        "[{}] {round}: {} events in {} pages{}, {} dormant {:?}, projections {}",
        run.tag,
        outcome.appended,
        outcome.pages,
        outcome
            .stalled
            .as_ref()
            .map(|s| format!(", STALLED at seq {} ({}: {})", s.seq, s.code, s.message))
            .unwrap_or_default(),
        dormant.len(),
        dormant
            .iter()
            .map(|d| format!(
                "{} {}",
                d["type"].as_str().unwrap(),
                d["reason"].as_str().unwrap()
            ))
            .collect::<Vec<_>>(),
        if verify.consistent {
            "consistent"
        } else {
            "DRIFTED"
        },
    );
    // Whatever the release could apply, its projections are its own log's
    // replay: a mixed log never leaves an old device half-applied.
    assert!(
        verify.consistent,
        "{round}: projections drifted from the log"
    );
    if let Some(stall) = &outcome.stalled {
        assert!(
            ALLOWED_STALLS.contains(&stall.code.as_str()),
            "{round}: {} stopped pulling on {} ({}), which is not a known limit of that release",
            run.tag,
            stall.code,
            stall.message
        );
    }
}

/// R1: the old device's library, as its release wrote it, goes up.
#[test]
#[ignore = "a round of crates/store/tests/mixed_version/run.sh"]
fn r1_old_device_publishes_its_library() {
    let run = Run::from_env();
    let mut old = old_peer(&run);
    let pushed = old.push(&run.relay(), outbox_page);
    let books: serde_json::Map<String, Value> =
        ["garden.epub", "notes.pdf", "tales.txt", "river.fb2"]
            .iter()
            .map(|file| (file.to_string(), Value::String(book_by_file(&old, file))))
            .collect();
    run.record("old-books", &Value::Object(books));
    println!("[{}] r1: the old device pushed {pushed} events", run.tag);
}

/// R3: the old device pulls the new device's imports, then writes while the
/// two are apart (`scenario.rs`, B1).
#[test]
#[ignore = "a round of crates/store/tests/mixed_version/run.sh"]
fn r3_old_device_writes_while_apart() {
    let run = Run::from_env();
    let mut old = old_peer(&run);
    let pulled = old.pull(&run.relay());
    record_pull(&run, &old, "old-r3", &pulled);
    assert!(
        pulled.stalled.is_none(),
        "the new device's imports are events every release reads"
    );

    let books = run.recorded("old-books");
    let copies = run.recorded("new-books");
    let id = |v: &Value, key: &str| v[key].as_str().unwrap().to_string();
    let (garden, notes, tales) = (
        id(&books, "garden.epub"),
        id(&books, "notes.pdf"),
        id(&books, "tales.txt"),
    );
    let garden_copy = id(&copies, "garden.epub");

    // `removeBooks`: the event, then the files go.
    for book in [&tales, &garden_copy, &notes] {
        old.commit(vec![("book.removed", "user", json!({"bookId": book}))]);
        release_book_files_inner(&mut old.conn(), &old.dir, &[book.clone()]).unwrap();
    }
    old.commit(vec![(
        "collection.removed",
        "user",
        json!({"collectionId": LATER}),
    )]);
    if WRITES_TAGS {
        old.commit(vec![(
            "book.tagsChanged",
            "user",
            json!({"bookId": garden, "add": tag_names("old")}),
        )]);
    }
    old.save_roaming(APP_SETTINGS, json!({"theme": "dark", "language": "en"}));
    run.record("old-b1", &json!({"tags": WRITES_TAGS}));
    let pushed = old.push(&run.relay(), outbox_page);
    println!(
        "[{}] r3: the old device wrote and pushed {pushed} events",
        run.tag
    );
}

/// R5: the old device pulls what the new release writes that conflicts with
/// nothing (A1). Every release must read it: none may stop its pull on it.
#[test]
#[ignore = "a round of crates/store/tests/mixed_version/run.sh"]
fn r5_old_device_pulls_the_new_release() {
    let run = Run::from_env();
    let mut old = old_peer(&run);
    let pulled = old.pull(&run.relay());
    record_pull(&run, &old, "old-r5", &pulled);
    assert!(
        pulled.stalled.is_none(),
        "{} cannot read events this build writes",
        run.tag
    );
}

/// R7: the old device writes again without having seen the new device's
/// concurrent edits (B2), pushes, then pulls them.
#[test]
#[ignore = "a round of crates/store/tests/mixed_version/run.sh"]
fn r7_old_device_writes_then_pulls_the_concurrent_edits() {
    let run = Run::from_env();
    let mut old = old_peer(&run);
    let copies = run.recorded("new-books");
    let river_copy = copies["river.fb2"].as_str().unwrap().to_string();
    let river_version = content_version(&run.books.join("river.fb2"));

    old.commit(vec![(
        "highlight.created",
        "user",
        json!({"highlightId": RIVER_COPY_HIGHLIGHT, "bookId": river_copy,
            "range": {"bookId": river_copy, "contentVersion": river_version, "cfi": "epubcfi(/6/2!/4/2,/1:0,/1:9)"},
            "anchor": "epubcfi(/6/2!/4/2,/1:0,/1:9)", "text": "the river", "color": "green"}),
    )]);
    old.commit(vec![(
        "book.removed",
        "user",
        json!({"bookId": river_copy}),
    )]);
    release_book_files_inner(&mut old.conn(), &old.dir, &[river_copy.clone()]).unwrap();
    old.save_roaming(APP_SETTINGS, last_app_settings());
    let pushed = old.push(&run.relay(), outbox_page);
    println!(
        "[{}] r7: the old device wrote and pushed {pushed} events",
        run.tag
    );

    let pulled = old.pull(&run.relay());
    record_pull(&run, &old, "old-r7", &pulled);
}

fn book_by_file(peer: &Peer, file_name: &str) -> String {
    peer.conn()
        .query_row(
            "SELECT id FROM books WHERE file_name = ?1",
            params![file_name],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| panic!("no book for {file_name}"))
}
