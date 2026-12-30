use super::super::*;
use super::*;
use serde_json::json;
use std::path::Path;

fn raw_json(value: serde_json::Value) -> Box<RawValue> {
    RawValue::from_string(value.to_string()).unwrap()
}

/// Read one section of `book`'s text, holding `text`.
fn put_section(conn: &mut Connection, generation: &str, index: u32, text: &str) {
    let section = PieceItem {
        section_index: index,
        part: 0,
        text: text.into(),
        done: Some(PieceDone {
            parts: 1,
            chars: utf16_units(text) as u64,
            href: None,
            has_text: !text.trim().is_empty(),
            cuts: raw_json(json!({ "starts": [], "anchors": [] })),
            layout: raw_json(json!({ "blocks": [0] })),
            outline: None,
        }),
    };
    put_pieces(conn, generation, vec![section], Vec::new()).unwrap();
}

/// A chapter of `text` stored in parts of `size` characters, a paragraph and a
/// sentence starting at each of the offsets given.
fn chapter(text: &str, size: usize, paragraphs: &[u64], sentences: &[u64]) -> Vec<ChapterItem> {
    let chars: Vec<char> = text.chars().collect();
    let parts: Vec<String> = chars
        .chunks(size)
        .map(|part| part.iter().collect())
        .collect();
    let count = parts.len() as u32;
    parts
        .into_iter()
        .zip(0..)
        .map(|(part_text, part)| ChapterItem {
            chapter_index: 0,
            part,
            text: part_text,
            done: (part + 1 == count).then(|| ChapterDone {
                parts: count,
                chars: utf16_units(text) as u64,
                title: Some("One".into()),
                hrefs: Vec::new(),
                sources: Vec::new(),
                blocks: paragraphs.len() as u32,
                unit: "paragraph".into(),
                layout: raw_json(json!({
                    "unit": "paragraph", "paragraphs": paragraphs, "sentences": sentences,
                })),
            }),
        })
        .collect()
}

fn publish(dir: &Path, items: Vec<ChapterItem>) {
    let mut conn = open(dir, "book").unwrap();
    let run = begin(&mut conn, "book", "v1", 1, &[0], true).unwrap().run;
    put_section(&mut conn, &run.generation, 0, "section");
    put_chapters(&mut conn, &run.generation, items).unwrap();
    finalize(&mut conn, &run.generation, 1, None).unwrap();
}

fn why(dir: &Path, book: &str) -> NotReady {
    match open_prepared(dir, book, Some("v1")).unwrap() {
        Ok(_) => panic!("{book} has text"),
        Err(why) => why,
    }
}

#[test]
fn a_book_without_text_to_read_says_why_and_its_file_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    let version = |book: &str, version: i64| {
        let conn = open(dir, book).unwrap();
        conn.execute_batch(&format!("PRAGMA user_version = {version};"))
            .unwrap();
    };
    version("older", FORMAT - 1);
    version("newer", FORMAT + 1);
    version("empty", FORMAT);
    std::fs::write(
        file_path(dir, "damaged"),
        b"not a database, whatever its name",
    )
    .unwrap();
    std::fs::write(file_path(dir, "created"), b"").unwrap();

    let start = |book: &str, version: &str| {
        let mut conn = open(dir, book).unwrap();
        let run = begin(&mut conn, book, version, 3, &[0, 1, 2], false).unwrap();
        (conn, run.run.generation)
    };
    let (mut conn, generation) = start("preparing", "v1");
    put_section(&mut conn, &generation, 0, "read");
    let (mut conn, generation) = start("failed", "v1");
    let failure = |section_index| Failure {
        section_index,
        code: "library/text-extraction-failed".into(),
    };
    put_outcomes(&mut conn, &generation, &[failure(1), failure(2)], &[]).unwrap();
    let (mut conn, generation) = start("unsupported", "v1");
    put_outcomes(&mut conn, &generation, &[], &[0, 1, 2]).unwrap();
    let (mut conn, generation) = start("scan", "v1");
    for section in 0..3 {
        put_section(&mut conn, &generation, section, "");
    }
    finalize(&mut conn, &generation, 0, None).unwrap();
    start("replaced", "v0");
    drop(conn);

    let files = || {
        let mut files: Vec<_> = std::fs::read_dir(directory(dir))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|kind| kind == "sqlite"))
            .map(|path| (std::fs::read(&path).unwrap(), path))
            .collect();
        files.sort();
        files
    };
    let before = files();
    for (book, expected) in [
        ("never", NotReady::Missing),
        ("empty", NotReady::Missing),
        ("created", NotReady::Missing),
        ("older", NotReady::OlderFormat),
        ("newer", NotReady::NewerFormat),
        ("damaged", NotReady::Damaged),
        ("unsupported", NotReady::Unsupported),
        ("scan", NotReady::NoText),
        ("replaced", NotReady::Replaced),
        (
            "preparing",
            NotReady::Preparing {
                completed: 1,
                required: 3,
            },
        ),
        (
            "failed",
            NotReady::Failed {
                failed: 2,
                required: 3,
                error_code: "library/text-extraction-failed".into(),
            },
        ),
    ] {
        let found = why(dir, book);
        assert_eq!(found, expected, "{book}");
        let json = serde_json::to_value(&found).unwrap();
        assert_eq!(json["status"], found.status(), "{book}");
    }
    assert_eq!(files(), before);
}

#[test]
fn published_text_is_read_in_one_snapshot_while_the_app_rebuilds_it() {
    let dir = tempfile::tempdir().unwrap();
    publish(dir.path(), chapter("old words", 100, &[0], &[0]));
    let open_as = |version| open_prepared(dir.path(), "book", version).unwrap();
    let text = open_as(Some("v1")).unwrap_or_else(|why| panic!("{why:?}"));
    assert_eq!(open_as(Some("v2")).err(), Some(NotReady::Replaced));
    // A plugin's book has no file to hold its text to.
    assert_eq!(open_as(None).ok().unwrap().content_version, "v1");

    publish(dir.path(), chapter("new words", 100, &[0], &[0]));
    let read = |text: &Prepared| {
        passage(&text.conn, &text.generation, 0, 0, 100)
            .unwrap()
            .unwrap()
            .text
    };
    assert_eq!(read(&text), "old words");
    let text = open_as(Some("v1")).unwrap_or_else(|why| panic!("{why:?}"));
    assert_eq!(read(&text), "new words");
}

#[test]
fn a_chapter_is_paged_through_without_losing_or_splitting_anything() {
    let dir = tempfile::tempdir().unwrap();
    // The faces take two units each, and one paragraph follows with no space.
    let text = "One 😀😀 two. Three four! 五。六七八";
    let paragraphs = [0, 14, 28];
    let sentences = [0, 14, 26, 28];
    let length = utf16_units(text) as u64;
    let shown = "One 😀😀 two.\nThree four! 五。六七八";
    for part_size in [1, 4, 100] {
        publish(
            dir.path(),
            chapter(text, part_size, &paragraphs, &sentences),
        );
        let opened = open_prepared(dir.path(), "book", Some("v1")).unwrap();
        let opened = opened.unwrap_or_else(|why| panic!("{why:?}"));
        let read = |offset, limit| {
            passage(&opened.conn, &opened.generation, 0, offset, limit)
                .unwrap()
                .unwrap()
        };
        for limit in 1..=length + 1 {
            let (mut all, mut offset) = (String::new(), 0);
            loop {
                let found = read(offset, limit);
                assert_eq!((found.offset, found.chars), (offset, length));
                all += &found.text;
                match found.next_offset {
                    Some(next) => {
                        assert!(next > offset, "no way forward at {offset} by {limit}");
                        offset = next;
                    }
                    None => break,
                }
            }
            assert_eq!(all, shown, "by {limit}, in parts of {part_size}");
        }
        // It ends with a sentence where one ends, else where the limit is.
        let found = read(0, 20);
        assert_eq!(
            (found.text.as_str(), found.next_offset),
            ("One 😀😀 two.\n", Some(14))
        );
        assert_eq!(read(14, 5).text, "Three");
        // An offset inside a character starts with that character.
        let found = read(5, 3);
        assert_eq!((found.offset, found.text.as_str()), (4, "😀😀"));
        assert_eq!(read(length, 5).text, "");
        assert_eq!(read(length + 9, 5).next_offset, None);
        assert!(passage(&opened.conn, &opened.generation, 1, 0, 5)
            .unwrap()
            .is_none());
    }
}
