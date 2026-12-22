use super::search::{search, search_with, Hit};
use super::*;
use serde_json::{json, Value};

fn raw_json(value: Value) -> Box<RawValue> {
    RawValue::from_string(value.to_string()).unwrap()
}

/// `text` in parts of at most `size` characters.
fn parts(text: &str, size: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return vec![String::new()];
    }
    chars
        .chunks(size)
        .map(|chunk| chunk.iter().collect())
        .collect()
}

fn piece_items(section_index: u32, text: &str, size: usize) -> Vec<PieceItem> {
    let split = parts(text, size);
    let count = split.len() as u32;
    split
        .into_iter()
        .enumerate()
        .map(|(part, text)| PieceItem {
            section_index,
            part: part as u32,
            text,
            done: (part as u32 == count - 1).then(|| PieceDone {
                parts: count,
                chars: utf16_units(&parts(text_of(section_index), 1).concat()) as u64,
                href: Some(format!("s{section_index}.xhtml")),
                has_text: true,
                cuts: raw_json(json!({ "starts": [], "anchors": [] })),
                layout: raw_json(json!({ "blocks": [0] })),
                outline: None,
            }),
        })
        .collect()
}

fn text_of(section_index: u32) -> &'static str {
    ["第一节 资本 😀 的流通", "第二节", "第三节 货币"][section_index as usize]
}

fn chapter_items(chapter_index: u32, text: &str, size: usize) -> Vec<ChapterItem> {
    let split = parts(text, size);
    let count = split.len() as u32;
    let chars = utf16_units(text) as u64;
    split
        .into_iter()
        .enumerate()
        .map(|(part, text)| ChapterItem {
            chapter_index,
            part: part as u32,
            text,
            done: (part as u32 == count - 1).then(|| ChapterDone {
                parts: count,
                chars,
                title: Some(format!("第{chapter_index}章")),
                hrefs: vec![format!("s{chapter_index}.xhtml")],
                sources: vec![ChapterSource {
                    section_index: 0,
                    start: 0,
                    end: 1,
                    at: 0,
                }],
                blocks: 1,
                unit: "paragraph".into(),
                layout: raw_json(json!({ "paragraphs": [0], "sentences": [0] })),
            }),
        })
        .collect()
}

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = open(dir.path(), "book-1").unwrap();
    (dir, conn)
}

#[test]
fn a_run_is_written_section_by_section_and_published_whole() {
    let (dir, mut conn) = store();
    let begun = begin(&mut conn, "book-1", "sha256:a", 4, &[0, 1, 2], false).unwrap();
    assert!(begun.done.is_empty());
    assert_eq!(begun.run.required, 3);
    assert_eq!(begun.run.generation.len(), 64);
    let generation = begun.run.generation.clone();

    put_pieces(
        &mut conn,
        &generation,
        piece_items(0, text_of(0), 3),
        Vec::new(),
    )
    .unwrap();
    put_outcomes(
        &mut conn,
        &generation,
        &[Failure {
            section_index: 1,
            code: "x/y".into(),
        }],
        &[],
    )
    .unwrap();
    // Nothing is published before finalize.
    assert_eq!(
        published_generation(dir.path(), "book-1", "sha256:a").unwrap(),
        None
    );
    assert!(chapters(&conn, &generation, 0, 10).is_err());

    // A stopped run resumes: its sections kept, its failures retried.
    let resumed = begin(&mut conn, "book-1", "sha256:a", 4, &[0, 1, 2], false).unwrap();
    assert_eq!(resumed.run.generation, generation);
    assert_eq!(resumed.done, vec![0]);
    assert!(resumed.run.failures.is_empty());
    put_pieces(
        &mut conn,
        &generation,
        piece_items(1, text_of(1), 100),
        Vec::new(),
    )
    .unwrap();
    // Publishing needs every required section.
    assert!(finalize(&mut conn, &generation, 0, None).is_err());
    put_pieces(
        &mut conn,
        &generation,
        piece_items(2, text_of(2), 2),
        Vec::new(),
    )
    .unwrap();

    let read = read_piece(&conn, &generation, 0, 0, 2).unwrap().unwrap();
    assert_eq!(read.text.parts, vec!["第一节".to_string()]);
    assert_eq!(read.text.next_part, Some(1));
    let rest = read_piece(&conn, &generation, 0, 1, MAX_READ_UNITS)
        .unwrap()
        .unwrap();
    assert_eq!(rest.text.parts.concat(), " 资本 😀 的流通");
    assert_eq!(read.chars, utf16_units(text_of(0)) as u64);
    let cuts = piece_cuts(&conn, &generation, 1, 10, false).unwrap();
    assert_eq!(
        cuts.iter().map(|cut| cut.section_index).collect::<Vec<_>>(),
        vec![1, 2]
    );

    reset_chapters(&mut conn, &generation).unwrap();
    put_chapters(&mut conn, &generation, chapter_items(0, "甲章正文 😀", 2)).unwrap();
    // Chapters 0..count must all be there.
    assert!(finalize(&mut conn, &generation, 2, None).is_err());
    put_chapters(&mut conn, &generation, chapter_items(1, "乙章", 10)).unwrap();
    let run = finalize(
        &mut conn,
        &generation,
        2,
        Some(&raw_json(json!([{ "label": "x", "href": "y" }]))),
    )
    .unwrap();
    assert!(run.finalized);
    assert_eq!(run.chapter_count, 2);
    assert_eq!(run.completed, 3);
    assert!(run.has_text);
    assert_eq!(
        published_generation(dir.path(), "book-1", "sha256:a")
            .unwrap()
            .as_deref(),
        Some(generation.as_str())
    );
    assert_eq!(
        published_generation(dir.path(), "book-1", "sha256:b").unwrap(),
        None
    );
    // Published text is read-only.
    assert!(put_pieces(
        &mut conn,
        &generation,
        piece_items(0, text_of(0), 3),
        Vec::new()
    )
    .is_err());

    let metas = chapters(&conn, &generation, 0, 10).unwrap();
    assert_eq!(metas.len(), 2);
    assert_eq!(metas[0].chars, utf16_units("甲章正文 😀") as u64);
    assert_eq!(metas[1].title.as_deref(), Some("第1章"));
    let chapter = read_chapter(&conn, &generation, 0, 0, MAX_READ_UNITS, true)
        .unwrap()
        .unwrap();
    assert!(chapter.layout.is_some());
    assert_eq!(chapter.text.parts.concat(), "甲章正文 😀");
    assert_eq!(chapter.text.next_part, None);
    assert!(read_chapter(&conn, &generation, 5, 0, 10, false)
        .unwrap()
        .is_none());
    assert_eq!(
        outline(&conn, &generation).unwrap().unwrap().get(),
        r#"[{"href":"y","label":"x"}]"#
    );
    // A finalized compatible run is what begin returns.
    let again = begin(&mut conn, "book-1", "sha256:a", 4, &[0, 1, 2], false).unwrap();
    assert!(again.run.finalized);
    assert_eq!(again.run.generation, generation);
}

#[test]
fn storing_a_section_again_replaces_it() {
    // A stop re-sends the sections of a batch that may already be stored.
    let (_dir, mut conn) = store();
    let generation = begin(&mut conn, "book-1", "sha256:a", 1, &[0], false)
        .unwrap()
        .run
        .generation;
    for _ in 0..2 {
        put_pieces(
            &mut conn,
            &generation,
            piece_items(0, text_of(0), 3),
            Vec::new(),
        )
        .unwrap();
    }
    let read = read_piece(&conn, &generation, 0, 0, 1 << 20)
        .unwrap()
        .unwrap();
    assert_eq!(read.text.parts.concat(), text_of(0));
    assert_eq!(read.text.next_part, None);
    assert_eq!(state(&conn).unwrap().unwrap().completed, 1);
}

#[test]
fn another_source_or_a_rebuild_starts_a_new_generation() {
    let (_dir, mut conn) = store();
    let first = begin(&mut conn, "book-1", "sha256:a", 2, &[0], false)
        .unwrap()
        .run
        .generation;
    put_pieces(
        &mut conn,
        &first,
        piece_items(0, text_of(0), 100),
        Vec::new(),
    )
    .unwrap();
    let other = begin(&mut conn, "book-1", "sha256:b", 2, &[0], false).unwrap();
    assert_ne!(other.run.generation, first);
    assert!(other.done.is_empty());
    // The replaced generation can no longer write or read.
    assert!(put_pieces(
        &mut conn,
        &first,
        piece_items(0, text_of(0), 100),
        Vec::new()
    )
    .is_err());
    assert!(read_piece(&conn, &first, 0, 0, 10).is_err());
    let changed = begin(&mut conn, "book-1", "sha256:b", 2, &[0, 1], false).unwrap();
    assert_ne!(changed.run.generation, other.run.generation);
    let rebuilt = begin(&mut conn, "book-1", "sha256:b", 2, &[0, 1], true).unwrap();
    assert_ne!(rebuilt.run.generation, changed.run.generation);
}

#[test]
fn writes_are_checked_against_the_run() {
    let (_dir, mut conn) = store();
    assert!(begin(&mut conn, "book-1", "sha256:a", 2, &[0, 0], false).is_err());
    assert!(begin(&mut conn, "book-1", "sha256:a", 2, &[2], false).is_err());
    let generation = begin(&mut conn, "book-1", "sha256:a", 3, &[0, 2], false)
        .unwrap()
        .run
        .generation;
    // A section the run does not require.
    assert!(put_pieces(
        &mut conn,
        &generation,
        piece_items(1, text_of(1), 100),
        Vec::new()
    )
    .is_err());
    // A section whose parts are missing.
    let mut items = piece_items(0, text_of(0), 3);
    items.remove(1);
    assert!(put_pieces(&mut conn, &generation, items, Vec::new()).is_err());
    // A section whose stated length is wrong.
    let mut items = piece_items(0, text_of(0), 100);
    items[0].done.as_mut().unwrap().chars += 1;
    assert!(put_pieces(&mut conn, &generation, items, Vec::new()).is_err());
    // A part too long to be one.
    let long = "x".repeat(MAX_PART_UNITS + 1);
    assert!(put_pieces(
        &mut conn,
        &generation,
        vec![PieceItem {
            section_index: 0,
            part: 0,
            text: long,
            done: None
        }],
        Vec::new()
    )
    .is_err());
    // An unfinished section's parts do not survive a resume.
    put_pieces(
        &mut conn,
        &generation,
        vec![PieceItem {
            section_index: 0,
            part: 0,
            text: "half".into(),
            done: None,
        }],
        Vec::new(),
    )
    .unwrap();
    let begun = begin(&mut conn, "book-1", "sha256:a", 3, &[0, 2], false).unwrap();
    assert!(begun.done.is_empty());
    let left: u32 = conn
        .query_row("SELECT COUNT(*) FROM piece_text", [], |row| row.get(0))
        .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn removing_deletes_the_file_and_a_foreign_file_is_rebuilt() {
    let dir = tempfile::tempdir().unwrap();
    {
        let conn = connection(dir.path(), "book-2").unwrap();
        let mut conn = conn.lock().unwrap();
        begin(&mut conn, "book-2", "sha256:a", 1, &[0], false).unwrap();
    }
    assert!(file_path(dir.path(), "book-2").exists());
    // Any removal closes the kept connection: the next one opens a new, empty file.
    remove_files(dir.path(), "book-2").unwrap();
    assert!(!file_path(dir.path(), "book-2").exists());
    remove_files(dir.path(), "book-2").unwrap();
    {
        let conn = connection(dir.path(), "book-2").unwrap();
        assert!(state(&conn.lock().unwrap()).unwrap().is_none());
    }
    close_all(dir.path()).unwrap();

    // A search that is still reading lets go first (Windows keeps an open file).
    {
        let conn = connection(dir.path(), "book-4").unwrap();
        begin(
            &mut conn.lock().unwrap(),
            "book-4",
            "sha256:a",
            1,
            &[0],
            false,
        )
        .unwrap();
    }
    let reader = open_reader(dir.path(), "book-4").unwrap().unwrap();
    let reading = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(reader);
    });
    remove_files(dir.path(), "book-4").unwrap();
    assert!(!file_path(dir.path(), "book-4").exists());
    reading.join().unwrap();

    std::fs::write(file_path(dir.path(), "book-3"), b"not a database").unwrap();
    let conn = open(dir.path(), "book-3").unwrap();
    assert!(state(&conn).unwrap().is_none());
    assert_eq!(
        published_generation(dir.path(), "missing", "sha256:a").unwrap(),
        None
    );
    assert!(open(dir.path(), "").is_err());
}

#[derive(serde::Deserialize)]
struct Vector {
    name: String,
    chapters: Vec<VectorChapter>,
    queries: Vec<String>,
    limit: usize,
    through: Option<u32>,
    expected: Vec<Value>,
}
#[derive(serde::Deserialize)]
struct VectorChapter {
    title: Option<String>,
    text: String,
}

/// A part written to a text after its last part reopens the text: what its
/// completion said (the count of parts, the length) no longer holds. Before,
/// a stray part past the count stayed readable, and a read from it ran the
/// part counter past `u32::MAX`; a replaced part left a chapter's length
/// wrong for the offsets its search hits are cut at.
#[test]
fn a_part_written_after_a_text_is_complete_reopens_it() {
    let (dir, mut conn) = store();
    let generation = begin(&mut conn, "book-1", "sha256:a", 1, &[0], false)
        .unwrap()
        .run
        .generation;
    put_pieces(
        &mut conn,
        &generation,
        piece_items(0, text_of(0), 3),
        Vec::new(),
    )
    .unwrap();
    put_chapters(
        &mut conn,
        &generation,
        chapter_items(0, "needle in text", 5),
    )
    .unwrap();
    let stray = PieceItem {
        section_index: 0,
        part: u32::MAX,
        text: "stray".into(),
        done: None,
    };
    put_pieces(&mut conn, &generation, vec![stray], Vec::new()).unwrap();
    assert!(read_piece(&conn, &generation, 0, u32::MAX, 100)
        .unwrap()
        .is_none());
    let longer = ChapterItem {
        chapter_index: 0,
        part: 0,
        text: "a much longer first part".into(),
        done: None,
    };
    put_chapters(&mut conn, &generation, vec![longer]).unwrap();
    // Nothing reopened is published.
    let error = finalize(&mut conn, &generation, 1, None).unwrap_err();
    assert_eq!(error.code, "library/invalid-input");

    // Written whole again, both texts are exactly their parts once more.
    put_pieces(
        &mut conn,
        &generation,
        piece_items(0, text_of(0), 3),
        Vec::new(),
    )
    .unwrap();
    put_chapters(
        &mut conn,
        &generation,
        chapter_items(0, "needle in text", 5),
    )
    .unwrap();
    finalize(&mut conn, &generation, 1, None).unwrap();
    let piece = read_piece(&conn, &generation, 0, 0, 100).unwrap().unwrap();
    assert_eq!(piece.text.parts.concat(), text_of(0));
    assert_eq!(piece.text.next_part, None);
    let hits = search(
        &|| Ok(open_reader(dir.path(), "book-1")?.unwrap()),
        &generation,
        &["needle".into()],
        5,
        None,
        &|| false,
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
}

fn published(chapters: &[VectorChapter]) -> (tempfile::TempDir, Connection, String) {
    let (dir, mut conn) = store();
    let generation = begin(&mut conn, "book-1", "sha256:v", 1, &[0], false)
        .unwrap()
        .run
        .generation;
    put_pieces(
        &mut conn,
        &generation,
        piece_items(0, text_of(0), 100),
        Vec::new(),
    )
    .unwrap();
    for (index, chapter) in chapters.iter().enumerate() {
        let mut items = chapter_items(index as u32, &chapter.text, 7);
        items.last_mut().unwrap().done.as_mut().unwrap().title = chapter.title.clone();
        put_chapters(&mut conn, &generation, items).unwrap();
    }
    finalize(&mut conn, &generation, chapters.len() as u32, None).unwrap();
    (dir, conn, generation)
}

#[test]
fn search_matches_the_shared_definition() {
    let vectors: Vec<Vector> = serde_json::from_str(include_str!(
        "../../../packages/core/src/text-search-vectors.json"
    ))
    .unwrap();
    assert!(vectors.len() >= 10);
    for vector in vectors {
        let (dir, _conn, generation) = published(&vector.chapters);
        let hits = search(
            &|| Ok(open_reader(dir.path(), "book-1")?.unwrap()),
            &generation,
            &vector.queries,
            vector.limit,
            vector.through,
            &|| false,
        )
        .unwrap();
        let hits: Vec<Value> = hits
            .iter()
            .map(|hit| serde_json::to_value(hit).unwrap())
            .collect();
        assert_eq!(hits, vector.expected, "{}", vector.name);
    }
}

#[test]
fn search_is_cancellable_and_reads_only_published_text() {
    let chapters = vec![VectorChapter {
        title: None,
        text: "needle".into(),
    }];
    let (dir, _conn, generation) = published(&chapters);
    let readers = || Ok(open_reader(dir.path(), "book-1")?.unwrap());
    let error = search(&readers, &generation, &["needle".into()], 5, None, &|| true).unwrap_err();
    assert_eq!(error.code, "library/cancelled");
    assert!(search(&readers, "other", &["needle".into()], 5, None, &|| false).is_err());
    let hits: Vec<Hit> = search(&readers, &generation, &["needle".into()], 5, None, &|| {
        false
    })
    .unwrap();
    assert_eq!(hits.len(), 1);
}

#[test]
fn a_parallel_search_finds_what_reading_in_order_finds() {
    // Needles scattered so that workers finish out of order and the limit
    // falls in different chapters; a token fallback and a missing query too.
    let chapters: Vec<VectorChapter> = (0..240)
        .map(|index| {
            let mut text = format!("第{index}章 ");
            for line in 0..12 {
                text.push_str(&format!("行{line}：平常的文字，"));
                if (index * 7 + line) % 23 == 0 {
                    text.push_str("这里有一根针needle。");
                }
                if (index + line) % 31 == 0 {
                    text.push_str("alpha 和 beta 相遇。");
                }
                if index % 50 == 3 && line == 5 {
                    text.push_str("😀𠀀稀有的话😀");
                }
            }
            VectorChapter {
                title: Some(format!("第{index}章")),
                text,
            }
        })
        .collect();
    let (dir, _conn, generation) = published(&chapters);
    let readers = || Ok(open_reader(dir.path(), "book-1")?.unwrap());
    let cases: Vec<(Vec<String>, usize, Option<u32>)> = vec![
        (vec!["needle".into()], 1, None),
        (vec!["needle".into()], 7, None),
        (vec!["needle".into()], 100, None),
        (vec!["needle".into(), "稀有的话".into()], 20, None),
        (vec!["稀有的话😀".into()], 100, Some(160)),
        (vec!["alpha beta".into()], 50, None),
        (vec!["没有的话".into(), "needle".into()], 30, Some(200)),
    ];
    for (queries, limit, through) in cases {
        let in_order = search_with(
            &readers,
            &generation,
            &queries,
            limit,
            through,
            &|| false,
            1,
            1,
        )
        .unwrap();
        for workers in [2, 3, 8] {
            let parallel = search_with(
                &readers,
                &generation,
                &queries,
                limit,
                through,
                &|| false,
                workers,
                1,
            )
            .unwrap();
            assert_eq!(
                parallel, in_order,
                "{queries:?} limit {limit} workers {workers}"
            );
        }
        assert!(!in_order.is_empty() || queries[0] == "没有的话");
    }
    let error = search_with(
        &readers,
        &generation,
        &["needle".into()],
        5,
        None,
        &|| true,
        4,
        1,
    )
    .unwrap_err();
    assert_eq!(error.code, "library/cancelled");
    let stale = search_with(
        &readers,
        "other",
        &["needle".into()],
        5,
        None,
        &|| false,
        4,
        1,
    );
    assert!(stale.is_err());
}

/// A whole section stored in parts of `size` characters.
fn section_items(section_index: u32, text: &str, size: usize) -> Vec<PieceItem> {
    let split = parts(text, size);
    let count = split.len() as u32;
    split
        .into_iter()
        .enumerate()
        .map(|(part, part_text)| PieceItem {
            section_index,
            part: part as u32,
            text: part_text,
            done: (part as u32 == count - 1).then(|| PieceDone {
                parts: count,
                chars: utf16_units(text) as u64,
                href: Some(format!("s{section_index}.xhtml")),
                has_text: !text.trim().is_empty(),
                cuts: raw_json(json!({ "starts": [], "anchors": [] })),
                layout: raw_json(json!({ "blocks": [0] })),
                outline: None,
            }),
        })
        .collect()
}

fn fold_items(section_index: u32, folded: &str, locale: &str, size: usize) -> Vec<FoldItem> {
    let split = parts(folded, size);
    let count = split.len() as u32;
    split
        .into_iter()
        .enumerate()
        .map(|(part, part_text)| FoldItem {
            section_index,
            part: part as u32,
            text: part_text,
            done: (part as u32 == count - 1).then(|| FoldDone {
                parts: count,
                units: utf16_units(folded) as u64,
                locale: locale.into(),
                has_text: !folded.trim().is_empty(),
            }),
        })
        .collect()
}

/// A section of the prefilter fixture: its folded text and locale, or none.
fn prefilter_fold(index: u32) -> Option<(String, &'static str)> {
    if index % 11 == 4 {
        return None; // not extracted
    }
    let locale = match index % 13 {
        5 => "tr",
        9 => "x-unknown",
        _ => "zh",
    };
    let mut text = format!("第{index}节 平常的文字 ");
    if index % 17 == 2 {
        text = " ".into(); // whitespace only
    }
    if index % 7 == 3 {
        text.push_str("资本的流通 needle");
    }
    if index % 19 == 6 {
        text.push_str("😀𠀀稀有");
    }
    Some((text, locale))
}

/// The prefilter as its definition reads: every section in scope from
/// `from`, a candidate unless its fold in a known locale lacks the needle.
fn prefilter_reference(
    count: u32,
    needles: &[prefilter::Needle],
    scope: Option<&[[u32; 2]]>,
    from: u32,
    want: usize,
) -> prefilter::Candidates {
    let mut out = prefilter::Candidates {
        sections: Vec::new(),
        through: count,
        text_seen: false,
    };
    for index in from..count {
        if scope.is_some_and(|scope| {
            !scope
                .iter()
                .any(|[start, end]| (*start..*end).contains(&index))
        }) {
            continue;
        }
        let candidate = match prefilter_fold(index) {
            None => true,
            Some((text, locale)) => match needles.iter().find(|needle| needle.locale == locale) {
                None => true,
                Some(needle) => {
                    let found = text.contains(&needle.text);
                    if !found {
                        out.text_seen |= !text.trim().is_empty();
                    }
                    found
                }
            },
        };
        if candidate {
            out.sections.push(index);
            if out.sections.len() == want {
                out.through = index + 1;
                break;
            }
        }
    }
    out
}

#[test]
fn the_prefilter_skips_only_sections_whose_fold_lacks_the_query() {
    const COUNT: u32 = 160;
    let (dir, mut conn) = store();
    let page_size: u32 = conn
        .query_row("PRAGMA page_size", [], |row| row.get(0))
        .unwrap();
    assert_eq!(page_size, 32 * 1024);
    let required: Vec<u32> = (0..COUNT).collect();
    let generation = begin(&mut conn, "book-1", "sha256:a", COUNT, &required, false)
        .unwrap()
        .run
        .generation;
    for index in 0..COUNT {
        let Some((folded, locale)) = prefilter_fold(index) else {
            continue;
        };
        let size = 3 + (index as usize % 5);
        put_pieces(
            &mut conn,
            &generation,
            section_items(index, &folded, 64),
            fold_items(index, &folded, locale, size),
        )
        .unwrap();
    }
    // The run is not finalized: the prefilter reads the sections stored so far.
    let readers = || Ok(open_reader(dir.path(), "book-1")?.unwrap());
    let needle = |locale: &str, text: &str| prefilter::Needle {
        locale: locale.into(),
        text: text.into(),
    };
    let both = |text: &str| vec![needle("zh", text), needle("tr", text)];
    let scopes: Vec<Option<Vec<[u32; 2]>>> = vec![None, Some(vec![[0, 40], [57, 58], [90, COUNT]])];
    let cases: Vec<(Vec<prefilter::Needle>, u32, usize)> = vec![
        (both("needle"), 0, 1),
        (both("needle"), 0, 8),
        (both("needle"), 37, 10_000),
        (both("𠀀稀有"), 0, 3),
        (vec![needle("zh", "资本的流通")], 12, 5),
        (both("不在书里"), 0, 4),
        (both("不在书里"), 100, 10_000),
    ];
    for scope in &scopes {
        for (needles, from, want) in &cases {
            let expected = prefilter_reference(COUNT, needles, scope.as_deref(), *from, *want);
            for workers in [1, 2, 3, 8] {
                let got = prefilter::candidates_with(
                    &readers,
                    &generation,
                    needles,
                    scope.as_deref(),
                    *from,
                    *want,
                    &|| false,
                    workers,
                    1,
                )
                .unwrap();
                assert_eq!(
                    got, expected,
                    "{needles:?} from {from} want {want} workers {workers} scope {scope:?}"
                );
            }
        }
    }
    // Only needles for stored locales narrow the search; the rest are searched.
    let mut locales = prefilter::fold_locales(&readers().unwrap(), &generation).unwrap();
    locales.sort();
    assert_eq!(locales, vec!["tr", "x-unknown", "zh"]);
    // Cancelled, stale, or malformed.
    let ask = |needles: &[prefilter::Needle],
               scope: Option<&[[u32; 2]]>,
               generation: &str,
               cancelled: bool| {
        prefilter::candidates_with(
            &readers,
            generation,
            needles,
            scope,
            0,
            5,
            &|| cancelled,
            2,
            1,
        )
    };
    assert_eq!(
        ask(&both("needle"), None, &generation, true)
            .unwrap_err()
            .code,
        "library/cancelled"
    );
    assert_eq!(
        ask(&both("needle"), None, "other", false).unwrap_err().code,
        "reader/stale-location"
    );
    assert!(ask(&both(""), None, &generation, false).is_err());
    assert!(ask(
        &[needle("zh", "a"), needle("zh", "b")],
        None,
        &generation,
        false
    )
    .is_err());
    assert!(ask(&both("needle"), Some(&[[5, 3]]), &generation, false).is_err());
    assert!(ask(
        &both("needle"),
        Some(&[[0, 9], [8, 12]]),
        &generation,
        false
    )
    .is_err());
    assert!(ask(&both("needle"), Some(&[[0, COUNT + 1]]), &generation, false).is_err());
}

#[test]
fn folds_are_written_with_their_sections_and_kept_across_a_resume() {
    let (_dir, mut conn) = store();
    let generation = begin(&mut conn, "book-1", "sha256:a", 3, &[0, 2], false)
        .unwrap()
        .run
        .generation;
    let count = |conn: &Connection, table: &str| -> u32 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    // A fold needs its section, its stated length, and a required section.
    assert!(put_pieces(
        &mut conn,
        &generation,
        Vec::new(),
        fold_items(0, "abc", "en", 2)
    )
    .is_err());
    let mut wrong = fold_items(0, "abc", "en", 2);
    wrong.last_mut().unwrap().done.as_mut().unwrap().units += 1;
    assert!(put_pieces(&mut conn, &generation, section_items(0, "ABC", 2), wrong).is_err());
    assert!(put_pieces(
        &mut conn,
        &generation,
        section_items(1, "x", 2),
        fold_items(1, "x", "en", 2)
    )
    .is_err());
    assert_eq!(count(&conn, "pieces"), 0);
    put_pieces(
        &mut conn,
        &generation,
        section_items(0, "ABC", 2),
        fold_items(0, "abc", "en", 2),
    )
    .unwrap();
    // A fold's unfinished parts do not survive a resume; finished folds do.
    put_pieces(
        &mut conn,
        &generation,
        Vec::new(),
        vec![FoldItem {
            section_index: 2,
            part: 0,
            text: "half".into(),
            done: None,
        }],
    )
    .unwrap();
    let begun = begin(&mut conn, "book-1", "sha256:a", 3, &[0, 2], false).unwrap();
    assert_eq!(begun.done, vec![0]);
    assert_eq!(count(&conn, "piece_folds"), 1);
    assert_eq!(count(&conn, "piece_fold_text"), 2);
    // A new generation starts without them.
    begin(&mut conn, "book-1", "sha256:b", 3, &[0, 2], false).unwrap();
    assert_eq!(count(&conn, "piece_folds"), 0);
    assert_eq!(count(&conn, "piece_fold_text"), 0);
}

#[test]
fn the_shared_connection_replaces_a_file_of_another_format() {
    let dir = tempfile::tempdir().unwrap();
    let older = file_path(dir.path(), "book-old");
    std::fs::create_dir_all(older.parent().unwrap()).unwrap();
    Connection::open(&older)
        .unwrap()
        .execute_batch("PRAGMA user_version = 3; CREATE TABLE old (x);")
        .unwrap();
    std::fs::write(file_path(dir.path(), "book-junk"), b"not a database").unwrap();
    // Opening holds the list of open files: replacing the file must not wait on it.
    let path = dir.path().to_path_buf();
    let (done, finished) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let result = ["book-old", "book-junk"].map(|book| {
            let conn = connection(&path, book)?;
            let conn = conn.lock()?;
            let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            let page_size: u32 = conn.query_row("PRAGMA page_size", [], |row| row.get(0))?;
            Ok::<_, CommandError>((version, page_size, state(&conn)?.is_none()))
        });
        let _ = done.send(result);
    });
    let opened = finished
        .recv_timeout(std::time::Duration::from_secs(20))
        .expect("opening a file of another format must not deadlock");
    for result in opened {
        assert_eq!(result.unwrap(), (FORMAT, 32 * 1024, true));
    }
    close_all(dir.path()).unwrap();
}
