//! `kobo_annotations`: highlights and notes from a Kobo's SQLite database,
//! another device's file. The structured form writes a database with the
//! tables and columns firmware versions differ in, filled with values of
//! every storage class; the raw form (and `damage`) hands SQLite a file that
//! is not quite one.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use libfuzzer_sys::fuzz_target;
use read_aware_store::kobo_annotations::read_kobo_annotations;
use read_aware_store_fuzz::zip_spec::damage;
use read_aware_store_fuzz::{dump_built, mode, scratch_dir, scratch_file, timed, Mode};
use rusqlite::types::Value;
use rusqlite::Connection;

const BOOKMARK_COLUMNS: &[&str] = &[
    "BookmarkID",
    "VolumeID",
    "ContentID",
    "Text",
    "Annotation",
    "DateCreated",
    "ChapterProgress",
    "Hidden",
    "Type",
    "Color",
];
const CONTENT_COLUMNS: &[&str] = &[
    "ContentID",
    "ContentType",
    "Title",
    "Attribution",
    "VolumeIndex",
];

#[derive(Arbitrary, Debug)]
enum Cell {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
    /// A text value too long for any field.
    Long(char, u32),
    /// A row id another row names.
    Ref(u8),
}

impl Cell {
    fn value(&self) -> Value {
        match self {
            Cell::Null => Value::Null,
            Cell::Integer(value) => Value::Integer(*value),
            Cell::Real(value) => Value::Real(*value),
            Cell::Text(value) => Value::Text(value.clone()),
            Cell::Blob(value) => Value::Blob(value.clone()),
            Cell::Long(ch, count) => {
                Value::Text(ch.to_string().repeat((*count % 200_000) as usize))
            }
            Cell::Ref(index) => Value::Text(format!("book-{}", index % 4)),
        }
    }
}

#[derive(Arbitrary, Debug)]
enum Table {
    /// A table with the named columns (a bit set over the known ones) and
    /// any extra, in that order.
    Present {
        columns: u16,
        extra: Vec<String>,
        rows: Vec<Vec<Cell>>,
    },
    /// A view where a table is expected.
    View,
    Absent,
}

#[derive(Arbitrary, Debug)]
struct Device {
    bookmark: Table,
    content: Table,
    /// Rows repeated to make a large device, without a large input.
    repeat: u8,
    damage: Vec<(u32, u8)>,
}

fn create(conn: &Connection, name: &str, known: &[&str], table: &Table, repeat: u8) {
    match table {
        Table::Absent => {}
        Table::View => {
            let _ = conn.execute_batch(&format!("CREATE VIEW \"{name}\" AS SELECT 1 AS ContentID"));
        }
        Table::Present {
            columns,
            extra,
            rows,
        } => {
            let mut names: Vec<String> = known
                .iter()
                .enumerate()
                .filter(|(index, _)| columns & (1 << index) != 0)
                .map(|(_, column)| (*column).to_owned())
                .collect();
            names.extend(extra.iter().take(4).map(|column| column.replace('"', "")));
            names.dedup();
            if names.is_empty() {
                names.push("ContentID".into());
            }
            let declared: Vec<String> =
                names.iter().map(|column| format!("\"{column}\"")).collect();
            if conn
                .execute_batch(&format!(
                    "CREATE TABLE \"{name}\" ({})",
                    declared.join(", ")
                ))
                .is_err()
            {
                return;
            }
            let placeholders = vec!["?"; names.len()].join(", ");
            let Ok(mut insert) =
                conn.prepare(&format!("INSERT INTO \"{name}\" VALUES ({placeholders})"))
            else {
                return;
            };
            // A large device, within what one fuzz input should cost to write.
            let mut budget: usize = 16 << 20;
            'fill: for _ in 0..=u32::from(repeat % 64) {
                for row in rows.iter().take(64) {
                    let values: Vec<Value> = (0..names.len())
                        .map(|index| row.get(index).map(Cell::value).unwrap_or(Value::Null))
                        .collect();
                    let size: usize = values
                        .iter()
                        .map(|value| match value {
                            Value::Text(text) => text.len(),
                            Value::Blob(blob) => blob.len(),
                            _ => 8,
                        })
                        .sum();
                    let Some(left) = budget.checked_sub(size) else {
                        break 'fill;
                    };
                    budget = left;
                    let _ = insert.execute(rusqlite::params_from_iter(values));
                }
            }
        }
    }
}

fn check(path: &std::path::Path) {
    let result = timed("kobo annotations", || read_kobo_annotations(path));
    match result {
        Ok(export) => {
            for book in &export.books {
                for annotation in &book.annotations {
                    assert!(!annotation.text.trim().is_empty());
                    assert!(annotation.text.chars().count() <= 48_000);
                    assert!(annotation
                        .note
                        .as_ref()
                        .is_none_or(|note| note.chars().count() <= 100_000));
                    assert!(annotation.position.is_none_or(f64::is_finite));
                }
            }
        }
        Err(error) => assert!(
            error.code.starts_with("annotations/") || error.code.starts_with("db/"),
            "{error}"
        ),
    }
}

fuzz_target!(|data: &[u8]| {
    match mode(data) {
        Some(Mode::Raw(bytes)) => check(&scratch_file("KoboReader.sqlite", bytes)),
        Some(Mode::Structured(bytes)) => {
            let Ok(device) = Device::arbitrary_take_rest(Unstructured::new(bytes)) else {
                return;
            };
            let path = scratch_dir().join("KoboReader.sqlite");
            let _ = std::fs::remove_file(&path);
            {
                let conn = Connection::open(&path).expect("create the device database");
                conn.execute_batch("PRAGMA journal_mode = DELETE; BEGIN;")
                    .unwrap();
                create(
                    &conn,
                    "Bookmark",
                    BOOKMARK_COLUMNS,
                    &device.bookmark,
                    device.repeat,
                );
                create(
                    &conn,
                    "content",
                    CONTENT_COLUMNS,
                    &device.content,
                    device.repeat,
                );
                conn.execute_batch("COMMIT;").unwrap();
            }
            let mut file = std::fs::read(&path).unwrap();
            damage(&mut file, &device.damage);
            dump_built("KoboReader.sqlite", &file);
            check(&scratch_file("KoboReader.sqlite", &file));
        }
        None => {}
    }
});
