use super::super::{
    apply_connection_pragmas, commit_events_inner, events::verify_inner, get_book_inner,
    register_sql_functions, run_migrations, Db, EventRow, Hlc,
};
use super::*;
use serde_json::json;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn event(counter: i64, kind: &str, payload: Value) -> EventRow {
    EventRow {
        id: format!("e{counter}"),
        event_type: kind.into(),
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: "test".into(),
        },
        schema_version: None,
        aggregate_type: None,
        aggregate_id: None,
        actor_id: None,
        origin: None,
        created_at: None,
        payload,
    }
}

fn import(counter: i64, book: &str) -> EventRow {
    event(
        counter,
        "book.imported",
        json!({ "bookId": book, "title": book, "format": "epub", "fileName": "b.epub" }),
    )
}

fn field<'a>(record: &'a BookMetadataRecord, key: &str) -> Option<&'a MetadataField> {
    record.fields.iter().find(|field| field.field == key)
}

fn assert_replays(conn: Connection) {
    let report = verify_inner(&Db::new(conn)).unwrap();
    assert!(report.consistent, "{:?}", report.drift);
}

#[test]
fn sources_resolve_user_then_file_then_providers_and_a_user_null_empties_the_field() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "b1"),
            event(
                1,
                "book.metadataExtracted",
                json!({ "bookId": "b1", "version": 1,
                "fields": { "series": "Dune", "seriesIndex": 1, "publisher": "Ace" } }),
            ),
            event(
                2,
                "book.metadataProvided",
                json!({ "bookId": "b1", "providerId": "open-library",
                "fields": { "publisher": "Chilton", "description": "Desert planet.",
                            "open-library.rating": 4.2 } }),
            ),
            event(
                3,
                "book.metadataEdited",
                json!({ "bookId": "b1",
                "fields": { "series": "Dune Chronicles", "description": null } }),
            ),
        ],
    )
    .unwrap();
    let record = get_book_metadata_inner(&conn, "b1").unwrap().unwrap();
    let series = field(&record, "series").unwrap();
    assert_eq!(
        (series.value.clone(), series.source.as_str()),
        (json!("Dune Chronicles"), "user")
    );
    assert_eq!(series.candidates.len(), 2);
    assert_eq!(field(&record, "publisher").unwrap().value, json!("Ace"));
    assert_eq!(
        field(&record, "publisher").unwrap().candidates[1].source,
        "plugin:open-library"
    );
    // The user's explicit empty does not fall back to the provider.
    assert_eq!(field(&record, "description").unwrap().value, Value::Null);
    assert_eq!(
        field(&record, "open-library.rating").unwrap().value,
        json!(4.2)
    );
    assert_eq!(record.extracted_version, Some(1));

    // The shelf row resolves series the same way.
    let book = get_book_inner(&conn, "b1").unwrap().unwrap();
    assert_eq!(book.series.as_deref(), Some("Dune Chronicles"));
    assert_eq!(book.series_index, Some(1.0));

    // Resetting the user's values returns to automatic resolution; a new
    // extraction replaces the file's values as a whole.
    commit_events_inner(
        &mut conn,
        &[
            event(
                4,
                "book.metadataEdited",
                json!({ "bookId": "b1", "reset": ["series", "description"] }),
            ),
            event(
                5,
                "book.metadataExtracted",
                json!({ "bookId": "b1", "version": 1,
                "fields": { "series": "Dune" } }),
            ),
        ],
    )
    .unwrap();
    let record = get_book_metadata_inner(&conn, "b1").unwrap().unwrap();
    assert_eq!(field(&record, "series").unwrap().value, json!("Dune"));
    assert_eq!(
        field(&record, "description").unwrap().source,
        "plugin:open-library"
    );
    assert_eq!(field(&record, "publisher").unwrap().value, json!("Chilton"));
    assert!(field(&record, "seriesIndex").is_none());
    assert_replays(conn);
}

#[test]
fn malformed_metadata_never_commits() {
    let mut conn = conn();
    commit_events_inner(&mut conn, &[import(0, "b1")]).unwrap();
    for (kind, payload) in [
        // A provider writing another provider's namespace.
        (
            "book.metadataProvided",
            json!({ "bookId": "b1", "providerId": "a", "fields": { "b.x": 1 } }),
        ),
        (
            "book.metadataProvided",
            json!({ "bookId": "b1", "providerId": "Bad Id", "fields": {} }),
        ),
        // A file has no extension fields, and records its extractor generation.
        (
            "book.metadataExtracted",
            json!({ "bookId": "b1", "version": 1, "fields": { "a.x": 1 } }),
        ),
        (
            "book.metadataExtracted",
            json!({ "bookId": "b1", "fields": {} }),
        ),
        (
            "book.metadataEdited",
            json!({ "bookId": "b1", "fields": { "bad key": "x" } }),
        ),
        (
            "book.metadataEdited",
            json!({ "bookId": "b1", "fields": { "plugin.x": "y".repeat(5000) } }),
        ),
        ("book.rated", json!({ "bookId": "b1", "rating": 4.3 })),
        ("book.rated", json!({ "bookId": "b1", "rating": 6 })),
        ("book.tagsChanged", json!({ "bookId": "b1", "add": [" "] })),
        (
            "book.tagsChanged",
            json!({ "bookId": "b1", "add": ["x".repeat(65)] }),
        ),
    ] {
        assert!(
            commit_events_inner(&mut conn, &[event(9, kind, payload.clone())]).is_err(),
            "{kind} {payload}"
        );
    }
    assert!(get_book_metadata_inner(&conn, "b1")
        .unwrap()
        .unwrap()
        .fields
        .is_empty());
}

#[test]
fn tags_are_identified_by_normalized_name_and_rename_merges() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "b1"),
            import(1, "b2"),
            event(
                2,
                "book.tagsChanged",
                json!({ "bookId": "b1", "add": ["Science  Fiction", "to read"] }),
            ),
            // Another spelling of the same tag keeps the first spelling.
            event(
                3,
                "book.tagsChanged",
                json!({ "bookId": "b2", "add": [" science fiction", "SF"] }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(
        book_tags_inner(&conn, "b2").unwrap(),
        vec!["Science Fiction", "SF"]
    );
    assert_eq!(
        list_tags_inner(&conn).unwrap(),
        vec![
            TagSummary {
                name: "Science Fiction".into(),
                book_count: 2
            },
            TagSummary {
                name: "SF".into(),
                book_count: 1
            },
            TagSummary {
                name: "to read".into(),
                book_count: 1
            },
        ]
    );
    commit_events_inner(
        &mut conn,
        &[
            // Renaming onto an existing tag merges: b2 held both.
            event(
                4,
                "tag.renamed",
                json!({ "from": "sf", "to": "Science fiction" }),
            ),
            event(5, "tag.removed", json!({ "name": "TO READ" })),
            event(
                6,
                "book.tagsChanged",
                json!({ "bookId": "b1", "remove": ["science fiction"] }),
            ),
        ],
    )
    .unwrap();
    assert!(book_tags_inner(&conn, "b1").unwrap().is_empty());
    assert_eq!(
        book_tags_inner(&conn, "b2").unwrap(),
        vec!["Science fiction"]
    );
    assert_eq!(
        get_book_inner(&conn, "b2").unwrap().unwrap().tags,
        vec!["Science fiction"]
    );
    assert_replays(conn);
}

#[test]
fn renaming_a_tag_to_another_spelling_of_itself_respells_it_everywhere() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "b1"),
            import(1, "b2"),
            event(
                2,
                "book.tagsChanged",
                json!({ "bookId": "b1", "add": ["sf"] }),
            ),
            event(
                3,
                "book.tagsChanged",
                json!({ "bookId": "b2", "add": ["SF", "Novels"] }),
            ),
            event(4, "tag.renamed", json!({ "from": "sf", "to": "SF" })),
        ],
    )
    .unwrap();
    assert_eq!(book_tags_inner(&conn, "b1").unwrap(), vec!["SF"]);
    assert_eq!(book_tags_inner(&conn, "b2").unwrap(), vec!["Novels", "SF"]);
    assert_eq!(
        list_tags_inner(&conn).unwrap(),
        vec![
            TagSummary {
                name: "Novels".into(),
                book_count: 1
            },
            TagSummary {
                name: "SF".into(),
                book_count: 2
            },
        ]
    );
    assert_replays(conn);
}

#[test]
fn rating_metadata_and_tags_follow_merge_and_removal() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "keep"),
            import(1, "dup"),
            import(2, "gone"),
            event(
                3,
                "book.metadataExtracted",
                json!({ "bookId": "keep", "version": 1, "fields": { "publisher": "K" } }),
            ),
            event(
                4,
                "book.metadataExtracted",
                json!({ "bookId": "dup", "version": 1,
                "fields": { "publisher": "D", "language": "en" } }),
            ),
            event(
                5,
                "book.tagsChanged",
                json!({ "bookId": "keep", "add": ["a"] }),
            ),
            event(
                6,
                "book.tagsChanged",
                json!({ "bookId": "dup", "add": ["a", "b"] }),
            ),
            event(7, "book.rated", json!({ "bookId": "dup", "rating": 4.5 })),
            event(
                8,
                "book.tagsChanged",
                json!({ "bookId": "gone", "add": ["c"] }),
            ),
            event(9, "book.rated", json!({ "bookId": "gone", "rating": 1 })),
            event(
                10,
                "book.merged",
                json!({ "keepId": "keep", "mergedId": "dup" }),
            ),
            event(11, "book.removed", json!({ "bookId": "gone" })),
            // A late event for the merged-away id reaches the keeper.
            event(
                12,
                "book.tagsChanged",
                json!({ "bookId": "dup", "add": ["late"] }),
            ),
        ],
    )
    .unwrap();
    let record = get_book_metadata_inner(&conn, "keep").unwrap().unwrap();
    assert_eq!(field(&record, "publisher").unwrap().value, json!("K"));
    assert_eq!(field(&record, "language").unwrap().value, json!("en"));
    assert_eq!(record.tags, vec!["a", "b", "late"]);
    assert_eq!(record.rating, Some(4.5));
    assert!(get_book_metadata_inner(&conn, "dup").unwrap().is_none());
    let leftovers: i64 = conn
        .query_row(
            "SELECT (SELECT COUNT(*) FROM book_metadata WHERE book_id IN ('dup', 'gone'))
                  + (SELECT COUNT(*) FROM book_tags WHERE book_id IN ('dup', 'gone'))",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(leftovers, 0);
    commit_events_inner(
        &mut conn,
        &[event(
            13,
            "book.rated",
            json!({ "bookId": "keep", "rating": null }),
        )],
    )
    .unwrap();
    assert_eq!(get_book_inner(&conn, "keep").unwrap().unwrap().rating, None);
    assert_replays(conn);
}

#[test]
fn books_whose_file_values_are_older_than_the_extractors_are_listed() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "old"),
            import(1, "new"),
            event(
                2,
                "book.metadataExtracted",
                json!({ "bookId": "new", "version": METADATA_EXTRACTOR_VERSION, "fields": {} }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(books_needing_extraction_inner(&conn).unwrap(), vec!["old"]);
}

#[test]
fn field_keys() {
    for key in [
        "series",
        "seriesIndex",
        "open-library.rating",
        "douban.rating_count",
    ] {
        assert!(valid_field_key(key), "{key}");
    }
    for key in ["", "Series", "series index", "Bad.x", "a.", "a.b.c", "-a.x"] {
        assert!(!valid_field_key(key), "{key}");
    }
}

#[test]
fn a_sort_name_orders_the_book_only_while_it_describes_the_names_shown() {
    let mut conn = conn();
    let sort_of = |conn: &Connection| get_book_inner(conn, "b1").unwrap().unwrap().author_sort;
    commit_events_inner(
        &mut conn,
        &[
            event(
                0,
                "book.imported",
                json!({ "bookId": "b1", "title": "Dune", "author": "Frank Herbert", "format": "epub", "fileName": "b.epub" }),
            ),
            event(
                1,
                "book.metadataExtracted",
                json!({ "bookId": "b1", "version": 2, "fields": {
                    "authors": ["Frank Herbert", "Brian Herbert"],
                    "authorSort": "Herbert, Frank & Herbert, Brian"
                } }),
            ),
        ],
    )
    .unwrap();
    // The line shows the first of the file's authors.
    assert_eq!(
        sort_of(&conn).as_deref(),
        Some("Herbert, Frank & Herbert, Brian")
    );

    // The line changed to someone the file's sort name does not describe.
    commit_events_inner(
        &mut conn,
        &[event(
            2,
            "book.metadataEdited",
            json!({ "bookId": "b1", "author": "F. Herbert" }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn), None);

    // Back to all the file's authors, joined as the edit form joins them.
    commit_events_inner(
        &mut conn,
        &[event(
            3,
            "book.metadataEdited",
            json!({ "bookId": "b1", "author": "Frank Herbert, Brian Herbert" }),
        )],
    )
    .unwrap();
    assert_eq!(
        sort_of(&conn).as_deref(),
        Some("Herbert, Frank & Herbert, Brian")
    );

    // The user's own authors: the file's sort name was for other names.
    commit_events_inner(
        &mut conn,
        &[event(
            4,
            "book.metadataEdited",
            json!({ "bookId": "b1", "author": "Frank Herbert, Brian Herbert", "fields": { "authors": ["Frank Herbert", "Brian Herbert"] } }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn), None);

    // The user's sort name always applies; their explicit empty means none.
    commit_events_inner(
        &mut conn,
        &[event(
            5,
            "book.metadataEdited",
            json!({ "bookId": "b1", "fields": { "authorSort": "Herbert" } }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn).as_deref(), Some("Herbert"));
    commit_events_inner(
        &mut conn,
        &[event(
            6,
            "book.metadataEdited",
            json!({ "bookId": "b1", "fields": { "authorSort": null } }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn), None);
    assert_replays(conn);
}

#[test]
fn changing_the_names_drops_the_users_sort_name_unless_the_edit_gives_one() {
    let mut conn = conn();
    let sort_of = |conn: &Connection| get_book_inner(conn, "b1").unwrap().unwrap().author_sort;
    let edited = |counter: i64, payload: Value| {
        let mut payload = payload;
        payload["bookId"] = json!("b1");
        event(counter, "book.metadataEdited", payload)
    };
    commit_events_inner(
        &mut conn,
        &[
            event(
                0,
                "book.imported",
                json!({ "bookId": "b1", "title": "Dune", "author": "Frank Herbert", "format": "epub", "fileName": "b.epub" }),
            ),
            edited(1, json!({ "fields": { "authorSort": "Herbert, Frank" } })),
            // The same line again, and a title edit: the names did not change.
            edited(2, json!({ "title": "Dune (1965)", "author": "Frank Herbert" })),
        ],
    )
    .unwrap();
    assert_eq!(sort_of(&conn).as_deref(), Some("Herbert, Frank"));

    // A new author line drops it.
    commit_events_inner(
        &mut conn,
        &[edited(3, json!({ "author": "Brian Herbert" }))],
    )
    .unwrap();
    assert_eq!(sort_of(&conn), None);

    // New authors with a sort name of their own keep that one.
    commit_events_inner(
        &mut conn,
        &[edited(
            4,
            json!({ "author": "Kevin J. Anderson", "fields": { "authors": ["Kevin J. Anderson"], "authorSort": "Anderson, Kevin J." } }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn).as_deref(), Some("Anderson, Kevin J."));

    // New authors alone (the line unchanged) drop it too.
    commit_events_inner(
        &mut conn,
        &[edited(
            5,
            json!({ "fields": { "authors": ["Kevin J. Anderson", "Brian Herbert"] } }),
        )],
    )
    .unwrap();
    assert_eq!(sort_of(&conn), None);
    assert_replays(conn);
}

#[test]
fn authors_reset_to_automatic_bring_the_author_line_back() {
    let mut conn = conn();
    let book = |conn: &Connection| get_book_inner(conn, "b1").unwrap().unwrap();
    let edited = |counter: i64, mut payload: Value| {
        payload["bookId"] = json!("b1");
        event(counter, "book.metadataEdited", payload)
    };
    commit_events_inner(
        &mut conn,
        &[
            event(
                0,
                "book.imported",
                json!({ "bookId": "b1", "title": "Dune", "author": "Frank Herbert", "format": "epub", "fileName": "b.epub" }),
            ),
            edited(
                1,
                json!({ "author": "Someone Else", "fields": { "authors": ["Someone Else"], "authorSort": "Else, Someone" } }),
            ),
            // No source names the authors yet: the line has nothing to go back to.
            edited(2, json!({ "reset": ["authors"] })),
        ],
    )
    .unwrap();
    assert_eq!(book(&conn).author, "Someone Else");
    assert_eq!(book(&conn).author_sort.as_deref(), Some("Else, Someone"));

    commit_events_inner(
        &mut conn,
        &[
            event(
                3,
                "book.metadataExtracted",
                json!({ "bookId": "b1", "version": 1, "fields": { "authors": ["Frank Herbert"], "authorSort": "Herbert, Frank" } }),
            ),
            edited(4, json!({ "reset": ["authors"] })),
        ],
    )
    .unwrap();
    // The user's sort name went with the names it was for.
    assert_eq!(book(&conn).author, "Frank Herbert");
    assert_eq!(book(&conn).author_sort.as_deref(), Some("Herbert, Frank"));

    // A line the same edit writes stands.
    commit_events_inner(
        &mut conn,
        &[edited(
            5,
            json!({ "author": "F. Herbert", "reset": ["authors"] }),
        )],
    )
    .unwrap();
    assert_eq!(book(&conn).author, "F. Herbert");
    assert_replays(conn);
}

/// Merging two books no extractor has read keeps "never extracted" (NULL):
/// v64–v74 recorded generation 0 instead, and a merge logged before v64 left
/// NULL in the row while its replay produced 0. Migration v75 turns those 0s
/// back into NULL, so the upgraded rows, a replay and the contract agree.
#[test]
fn a_merge_of_never_extracted_books_stays_never_extracted_and_v75_settles_old_zeros() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(0, "keep"),
            import(1, "dup"),
            import(2, "read"),
            import(3, "copy"),
            event(
                4,
                "book.metadataExtracted",
                json!({ "bookId": "copy", "version": 2, "fields": {} }),
            ),
            event(
                5,
                "book.merged",
                json!({ "keepId": "keep", "mergedId": "dup" }),
            ),
            event(
                6,
                "book.merged",
                json!({ "keepId": "read", "mergedId": "copy" }),
            ),
        ],
    )
    .unwrap();
    let extracted = |conn: &Connection, id: &str| -> Option<i64> {
        get_book_metadata_inner(conn, id)
            .unwrap()
            .unwrap()
            .extracted_version
    };
    assert_eq!(
        extracted(&conn, "keep"),
        None,
        "neither book was ever extracted"
    );
    assert_eq!(
        extracted(&conn, "read"),
        Some(2),
        "the merged-away book's generation stands"
    );

    // What the v64–v74 merge rule left behind.
    conn.execute(
        "UPDATE books SET metadata_extracted = 0 WHERE id = 'keep'",
        [],
    )
    .unwrap();
    conn.execute("DELETE FROM schema_migrations WHERE version >= 75", [])
        .unwrap();
    run_migrations(&mut conn).unwrap();
    assert_eq!(extracted(&conn, "keep"), None);
    assert_eq!(extracted(&conn, "read"), Some(2));
    assert_replays(conn);
}

#[test]
fn the_tag_limit_binds_the_writer_and_a_union_of_two_devices_tagging_lands() {
    let tags = |from: usize| {
        (from..from + 40)
            .map(|n| format!("tag {n}"))
            .collect::<Vec<_>>()
    };
    let tagged = |device: &str, counter: i64, add: Vec<String>| EventRow {
        id: format!("{device}-{counter}"),
        hlc: Hlc {
            wall_ms: 1_780_000_000_000,
            counter,
            device_id: device.into(),
        },
        ..event(
            counter,
            "book.tagsChanged",
            json!({ "bookId": "b1", "add": add }),
        )
    };
    let mut a = conn();
    let mut b = conn();
    commit_events_inner(&mut a, &[import(0, "b1")]).unwrap();
    commit_events_inner(&mut b, &[import(0, "b1")]).unwrap();
    // Each device stays within the limit on its own...
    let from_a = [tagged("device-a", 1, tags(0))];
    let from_b = [tagged("device-b", 2, tags(100))];
    commit_events_inner(&mut a, &from_a).unwrap();
    commit_events_inner(&mut b, &from_b).unwrap();
    // ...and together they exceed it: every tag either wrote is kept.
    let dir = tempfile::tempdir().unwrap();
    super::super::events::apply_remote_events_inner(&mut a, dir.path(), &from_b, None).unwrap();
    super::super::events::apply_remote_events_inner(&mut b, dir.path(), &from_a, None).unwrap();
    for conn in [&a, &b] {
        let count = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count("SELECT COUNT(*) FROM book_tags WHERE book_id = 'b1'"),
            80
        );
        assert_eq!(count("SELECT COUNT(*) FROM dormant_events"), 0);
    }
    // The writer may not grow the book further, but may still trim it.
    let error =
        commit_events_inner(&mut a, &[tagged("device-a", 3, vec!["one more".into()])]).unwrap_err();
    assert_eq!(error.code, "library/too-many-tags");
    commit_events_inner(
        &mut a,
        &[EventRow {
            payload: json!({ "bookId": "b1", "remove": ["tag 0"], "add": ["tag 1"] }),
            ..tagged("device-a", 4, vec![])
        }],
    )
    .unwrap();
    assert_replays(a);
}

#[test]
fn many_books_give_the_values_of_the_fields_asked_for() {
    let mut conn = conn();
    commit_events_inner(
        &mut conn,
        &[
            import(1, "one"),
            import(2, "two"),
            event(
                3,
                "book.metadataExtracted",
                json!({ "bookId": "one", "version": 1,
                "fields": { "publisher": "Ace", "language": "en", "description": "Desert." } }),
            ),
            event(
                4,
                "book.metadataEdited",
                json!({ "bookId": "one", "fields": { "publisher": "Chilton", "language": null } }),
            ),
        ],
    )
    .unwrap();
    let ids = ["two", "gone", "one"].map(String::from);
    let fields = ["publisher", "language"].map(String::from);
    let listed = list_book_metadata_inner(&conn, &ids, &fields).unwrap();
    // In the order asked, without the book that is not there; what the user
    // emptied is absent, and so is a field nobody asked for.
    assert_eq!(
        serde_json::to_value(&listed).unwrap(),
        json!([
            { "bookId": "two", "fields": {} },
            { "bookId": "one", "fields": { "publisher": "Chilton" } },
        ])
    );
}
