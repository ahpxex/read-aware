use super::super::*;
use super::*;
use serde_json::json;

fn raw_json(value: serde_json::Value) -> Box<RawValue> {
    RawValue::from_string(value.to_string()).unwrap()
}

/// A book's published text: one section, and a chapter per text given.
fn publish(data_dir: &Path, book_id: &str, version: &str, chapters: &[&str]) {
    let mut conn = open(data_dir, book_id).unwrap();
    let run = begin(&mut conn, book_id, version, 1, &[0], false)
        .unwrap()
        .run;
    let section = PieceItem {
        section_index: 0,
        part: 0,
        text: "section".into(),
        done: Some(PieceDone {
            parts: 1,
            chars: 7,
            href: None,
            has_text: true,
            cuts: raw_json(json!({ "starts": [], "anchors": [] })),
            layout: raw_json(json!({ "blocks": [0] })),
            outline: None,
        }),
    };
    put_pieces(&mut conn, &run.generation, vec![section], Vec::new()).unwrap();
    let items = chapters
        .iter()
        .enumerate()
        .map(|(index, text)| ChapterItem {
            chapter_index: index as u32,
            part: 0,
            text: text.to_string(),
            done: Some(ChapterDone {
                parts: 1,
                chars: utf16_units(text) as u64,
                title: None,
                hrefs: Vec::new(),
                sources: Vec::new(),
                blocks: 1,
                unit: "paragraph".into(),
                layout: raw_json(json!({ "paragraphs": [0], "sentences": [0] })),
            }),
        })
        .collect();
    put_chapters(&mut conn, &run.generation, items).unwrap();
    finalize(&mut conn, &run.generation, chapters.len() as u32, None).unwrap();
}

fn source(book_id: &str) -> ShelfSource {
    ShelfSource {
        book_id: book_id.into(),
        content_version: Some("v1".into()),
        through: None,
    }
}

fn find(data_dir: &Path, books: &[&str], query: &str, limit: usize) -> ShelfSearch {
    let sources: Vec<_> = books.iter().map(|book| source(book)).collect();
    search_shelf(data_dir, &sources, &[query.into()], limit, &|| false).unwrap()
}

fn books(found: &ShelfSearch) -> Vec<&str> {
    found.hits.iter().map(|hit| hit.book_id.as_str()).collect()
}

/// Twenty far-apart mentions in one chapter count three, as within one book.
fn mentions(word: &str, chapters: usize) -> Vec<String> {
    (0..chapters)
        .map(|_| {
            vec![word; 20]
                .iter()
                .map(|word| format!("{word}{}", " .".repeat(200)))
                .collect()
        })
        .collect()
}

#[test]
fn every_book_has_its_turn_before_one_book_fills_the_answer() {
    let dir = tempfile::tempdir().unwrap();
    let many = mentions("whale", 10);
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    publish(dir.path(), "a", "v1", &many);
    publish(dir.path(), "b", "v1", &["one whale"]);
    publish(dir.path(), "c", "v1", &["no such animal"]);
    publish(dir.path(), "d", "v1", &["another whale"]);

    let found = find(dir.path(), &["a", "b", "c", "d"], "whale", 5);
    assert_eq!(books(&found), ["a", "a", "a", "b", "d"]);
    assert_eq!(
        (found.searched, found.without_text, found.truncated),
        (4, 0, true)
    );
    // Room left over goes to the books that have more.
    let found = find(dir.path(), &["a", "b", "c", "d"], "whale", 8);
    assert_eq!(books(&found), ["a", "a", "a", "a", "a", "a", "b", "d"]);
    // The whole answer says it is the whole answer.
    let found = find(dir.path(), &["b", "c", "d"], "whale", 8);
    assert_eq!(books(&found), ["b", "d"]);
    assert!(!found.truncated && found.not_reached == 0);
}

#[test]
fn words_otherwise_written_follow_every_book_that_has_them_as_asked_for() {
    let dir = tempfile::tempdir().unwrap();
    let many = mentions("aim", 30);
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    for book in ["a", "b", "c"] {
        publish(dir.path(), book, "v1", &many);
    }
    publish(dir.path(), "d", "v1", &["what an AI is"]);
    // Three books full of other words that begin with these letters neither
    // end the search before the fourth nor stand before it.
    let found = find(dir.path(), &["a", "b", "c", "d"], "AI", 4);
    assert_eq!(books(&found), ["d", "a", "a", "a"]);
    assert_eq!((found.searched, found.not_reached), (4, 0));
    // Asked for without capitals, every case is what was asked for.
    publish(dir.path(), "e", "v1", &["Whale"]);
    publish(dir.path(), "f", "v1", &["a whale"]);
    let found = find(dir.path(), &["e", "f"], "whale", 4);
    assert_eq!(books(&found), ["e", "f"]);
}

#[test]
fn an_exact_hit_in_a_later_book_precedes_partial_hits_in_earlier_ones() {
    let dir = tempfile::tempdir().unwrap();
    publish(dir.path(), "a", "v1", &["a whale that is white"]);
    publish(dir.path(), "b", "v1", &["the white whale"]);
    let found = find(dir.path(), &["a", "b"], "white whale", 5);
    let kinds: Vec<_> = found
        .hits
        .iter()
        .map(|hit| (hit.book_id.as_str(), hit.hit.kind))
        .collect();
    assert_eq!(kinds, [("b", "exact"), ("a", "partial")]);
}

#[test]
fn a_book_is_searched_no_further_than_its_own_limit() {
    let dir = tempfile::tempdir().unwrap();
    for book in ["a", "b"] {
        publish(dir.path(), book, "v1", &["no such animal", "a whale"]);
    }
    let mut sources = [source("a"), source("b")];
    sources[0].through = Some(0);
    let found = search_shelf(dir.path(), &sources, &["whale".into()], 5, &|| false).unwrap();
    assert_eq!(books(&found), ["b"]);
    assert_eq!(found.searched, 2);
}

#[test]
fn books_without_current_text_are_counted_and_none_is_made_for_them() {
    let dir = tempfile::tempdir().unwrap();
    publish(dir.path(), "read", "v1", &["whale"]);
    publish(dir.path(), "replaced", "v0", &["whale"]);
    // Extraction began and has not finished.
    let mut conn = open(dir.path(), "unfinished").unwrap();
    begin(&mut conn, "unfinished", "v1", 1, &[0], false).unwrap();
    // A file SQLite cannot read is a cache to be rebuilt, not a failed search.
    std::fs::write(file_path(dir.path(), "damaged"), b"not a database").unwrap();
    let mut sources: Vec<_> = ["never", "replaced", "unfinished", "damaged", "read"]
        .map(source)
        .into();
    sources.push(ShelfSource {
        book_id: "elsewhere".into(),
        content_version: None,
        through: None,
    });
    let found = search_shelf(dir.path(), &sources, &["whale".into()], 5, &|| false).unwrap();
    assert_eq!(books(&found), ["read"]);
    assert_eq!((found.searched, found.without_text), (1, 5));
    assert!(!file_path(dir.path(), "never").exists());
    assert!(state_of(dir.path(), "never").unwrap().is_none());
    assert!(!file_path(dir.path(), "never").exists());
    // A library whose books were never read has no directory of texts at all.
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(find(empty.path(), &["a", "b"], "whale", 5).without_text, 2);
}

#[test]
fn a_large_shelf_is_read_in_order_until_the_answer_is_full() {
    let dir = tempfile::tempdir().unwrap();
    let names: Vec<String> = (0..200).map(|index| format!("book-{index:03}")).collect();
    for name in &names {
        publish(dir.path(), name, "v1", &["a common word", "a rare word"]);
    }
    publish(dir.path(), &names[199], "v2", &["replaced"]);
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let common = find(dir.path(), &names, "common", 10);
    assert_eq!(books(&common), names[..10]);
    assert!(common.not_reached > 0 && common.searched >= 10);
    assert_eq!(common.searched + common.not_reached, 200);
    // Nothing found means every book was read.
    let none = find(dir.path(), &names, "absent", 10);
    assert_eq!(
        (none.searched, none.without_text, none.not_reached),
        (199, 1, 0)
    );

    let sources: Vec<_> = names.iter().map(|name| source(name)).collect();
    let calls = AtomicUsize::new(0);
    let cancelled = || calls.fetch_add(1, Ordering::Relaxed) > 20;
    let error = search_shelf(dir.path(), &sources, &["absent".into()], 10, &cancelled).unwrap_err();
    assert_eq!(error.code, "library/cancelled");
}

/// What a shelf search costs: `cargo test -p read-aware-store --release
/// --lib shelf_search_cost -- --ignored --nocapture`.
#[test]
#[ignore = "measures; writes about 1.5 GB to the temporary directory"]
fn shelf_search_cost() {
    let dir = tempfile::tempdir().unwrap();
    let chapter = "The harbour was quiet and the ships lay at anchor under a low sky. ".repeat(450);
    let chapters = vec![chapter.as_str(); 16];
    let names: Vec<String> = (0..3_000).map(|index| format!("book-{index}")).collect();
    std::thread::scope(|scope| {
        for part in names.chunks(names.len() / 8) {
            let (chapters, dir) = (&chapters, dir.path());
            scope.spawn(move || {
                part.iter()
                    .for_each(|name| publish(dir, name, "v1", chapters))
            });
        }
    });
    let mut listed: Vec<&str> = names.iter().map(String::as_str).collect();
    let unread: Vec<String> = (0..7_000).map(|index| format!("unread-{index}")).collect();
    listed.extend(unread.iter().map(String::as_str));
    for (label, query) in [
        ("common word", "harbour"),
        ("common word in capitals", "HARBOUR"),
        ("absent word", "quicksilverine"),
    ] {
        for round in 0..2 {
            let start = std::time::Instant::now();
            let found = find(dir.path(), &listed, query, 16);
            println!(
                "{label} #{round}: {:?}, {} hits, searched {}, without text {}, not reached {}",
                start.elapsed(),
                found.hits.len(),
                found.searched,
                found.without_text,
                found.not_reached
            );
        }
    }
}
