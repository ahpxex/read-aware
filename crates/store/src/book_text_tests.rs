use super::search::{search, Hit};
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

    put_pieces(&mut conn, &generation, piece_items(0, text_of(0), 3)).unwrap();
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
    put_pieces(&mut conn, &generation, piece_items(1, text_of(1), 100)).unwrap();
    // Publishing needs every required section.
    assert!(finalize(&mut conn, &generation, 0, None).is_err());
    put_pieces(&mut conn, &generation, piece_items(2, text_of(2), 2)).unwrap();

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
    assert!(put_pieces(&mut conn, &generation, piece_items(0, text_of(0), 3)).is_err());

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
        put_pieces(&mut conn, &generation, piece_items(0, text_of(0), 3)).unwrap();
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
    put_pieces(&mut conn, &first, piece_items(0, text_of(0), 100)).unwrap();
    let other = begin(&mut conn, "book-1", "sha256:b", 2, &[0], false).unwrap();
    assert_ne!(other.run.generation, first);
    assert!(other.done.is_empty());
    // The replaced generation can no longer write or read.
    assert!(put_pieces(&mut conn, &first, piece_items(0, text_of(0), 100)).is_err());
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
    assert!(put_pieces(&mut conn, &generation, piece_items(1, text_of(1), 100)).is_err());
    // A section whose parts are missing.
    let mut items = piece_items(0, text_of(0), 3);
    items.remove(1);
    assert!(put_pieces(&mut conn, &generation, items).is_err());
    // A section whose stated length is wrong.
    let mut items = piece_items(0, text_of(0), 100);
    items[0].done.as_mut().unwrap().chars += 1;
    assert!(put_pieces(&mut conn, &generation, items).is_err());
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
        }]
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

fn published(chapters: &[VectorChapter]) -> (tempfile::TempDir, Connection, String) {
    let (dir, mut conn) = store();
    let generation = begin(&mut conn, "book-1", "sha256:v", 1, &[0], false)
        .unwrap()
        .run
        .generation;
    put_pieces(&mut conn, &generation, piece_items(0, text_of(0), 100)).unwrap();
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
        let (_dir, conn, generation) = published(&vector.chapters);
        let hits = search(
            &conn,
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
    let (_dir, conn, generation) = published(&chapters);
    let error = search(&conn, &generation, &["needle".into()], 5, None, &|| true).unwrap_err();
    assert_eq!(error.code, "library/cancelled");
    assert!(search(&conn, "other", &["needle".into()], 5, None, &|| false).is_err());
    let hits: Vec<Hit> =
        search(&conn, &generation, &["needle".into()], 5, None, &|| false).unwrap();
    assert_eq!(hits.len(), 1);
}
