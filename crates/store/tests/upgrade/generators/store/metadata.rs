// Book metadata, tags, ratings and spoiler protection (v0.7.0 on). Included
// by the v0.7 entry files after `common.rs`.

/// The details editor, the tag editor, the rating control, a metadata
/// provider plugin and the spoiler toggle, as the desktop commits them.
use read_aware_store::storage::book_metadata::{get_book_metadata_inner, list_tags_inner};

fn write_metadata(g: &mut Gen, s: &Shelf) {
    let (garden, notes, tales, river) = (
        s.garden.as_str(),
        s.notes.as_str(),
        s.tales.as_str(),
        s.river.as_str(),
    );
    g.commit(vec![
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": garden, "fields": {
            "series": "Seasons", "seriesIndex": 1, "publisher": "Quiet Press",
            "subjects": ["Gardening", "Patience"], "language": "en"}}),
        ),
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": garden, "reset": ["language"]}),
        ),
        (
            "book.metadataEdited",
            "user",
            json!({"bookId": notes, "fields": {"description": null}}),
        ),
        (
            "book.metadataProvided",
            "plugin:open-library",
            json!({"bookId": river, "providerId": "open-library",
            "fields": {"description": "Songs of a northern river.", "published": "1998",
                "open-library.workId": "OL123W"}}),
        ),
        (
            "book.tagsChanged",
            "user",
            json!({"bookId": garden, "add": ["Fiction", "Calm"]}),
        ),
        (
            "book.tagsChanged",
            "user",
            json!({"bookId": river, "add": ["Poetry", "Fiction"]}),
        ),
        (
            "book.tagsChanged",
            "user",
            json!({"bookId": tales, "add": ["Old", "Fiction"]}),
        ),
        (
            "book.tagsChanged",
            "user",
            json!({"bookId": tales, "remove": ["Fiction"]}),
        ),
        (
            "tag.renamed",
            "user",
            json!({"from": "Calm", "to": "Slow reads"}),
        ),
        ("tag.removed", "user", json!({"name": "Old"})),
        (
            "book.rated",
            "user",
            json!({"bookId": garden, "rating": 4.5}),
        ),
        ("book.rated", "user", json!({"bookId": notes, "rating": 3})),
        (
            "book.rated",
            "user",
            json!({"bookId": notes, "rating": null}),
        ),
        ("book.rated", "user", json!({"bookId": river, "rating": 2})),
        (
            "book.spoilerProtectionSet",
            "user",
            json!({"bookId": garden, "spoilerSensitive": true}),
        ),
        (
            "book.spoilerProtectionSet",
            "user",
            json!({"bookId": river, "spoilerSensitive": true}),
        ),
        (
            "book.spoilerProtectionSet",
            "user",
            json!({"bookId": river, "spoilerSensitive": false}),
        ),
    ]);
}

fn read_metadata(g: &mut Gen, _s: &Shelf, manifest: &mut Map<String, Value>) {
    let conn = &g.conn;
    let mut metadata = Map::new();
    let mut spoilers = Map::new();
    for book in list_books_inner(conn).unwrap() {
        let record = get_book_metadata_inner(conn, &book.id)
            .unwrap()
            .expect("book metadata");
        let fields: Map<String, Value> = record
            .fields
            .iter()
            .map(|f| {
                (
                    f.field.clone(),
                    json!({"value": f.value, "source": f.source}),
                )
            })
            .collect();
        metadata.insert(
            book.id.clone(),
            json!({
                "fields": fields, "tags": record.tags, "rating": record.rating,
                "extractedVersion": record.extracted_version,
            }),
        );
        spoilers.insert(book.id.clone(), json!(book.spoiler_sensitive));
    }
    let tags: Map<String, Value> = list_tags_inner(conn)
        .unwrap()
        .into_iter()
        .map(|t| (t.name, json!(t.book_count)))
        .collect();
    manifest.insert("bookMetadata".into(), Value::Object(metadata));
    manifest.insert("spoilerSensitive".into(), Value::Object(spoilers));
    manifest.insert("tags".into(), Value::Object(tags));
}
