//! The `ra` commands.
use crate::companion::after_the_app;
use crate::library;
use crate::output::{count, json_path, plain, Output};
use read_aware_store::book_export::{export_books_to_dir, BookExport};
use read_aware_store::data_export::{archive_name, export_data_to};
use read_aware_store::error::CommandError;
use read_aware_store::import::{
    import_book, ImportBookOutcome, ImportBookRequest, ImportIntent, StageFrom,
};
use read_aware_store::storage::book_metadata::{get_book_metadata_inner, MetadataField};
use read_aware_store::storage::{get_book_inner, list_books_inner, LibraryBook};
use rusqlite::Connection;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// `books list`: every book, most recently added first.
pub fn books_list(dir: &Path, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let mut books = {
        let conn = library.db.0.lock()?;
        list_books_inner(&conn)?
    };
    books.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.title.cmp(&b.title))
    });
    out.emit(&json!({ "books": books }), || {
        for book in &books {
            out.line(format_args!("{}  {}", short_id(&book.id), summary(book)));
        }
        out.line(format_args!(
            "{} book{}",
            books.len(),
            if books.len() == 1 { "" } else { "s" }
        ));
    });
    Ok(ExitCode::SUCCESS)
}

/// `books show <id>`: one book, by its id or a unique id prefix.
pub fn books_show(dir: &Path, id: &str, out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let (book, metadata) = {
        let conn = library.db.0.lock()?;
        let book = find_book(&conn, id)?;
        let metadata = get_book_metadata_inner(&conn, &book.id)?;
        (book, metadata)
    };
    out.emit(&json!({ "book": book, "metadata": metadata }), || {
        out.line(plain(&book.title));
        out.line(format_args!("  author      {}", plain(&book.author)));
        out.line(format_args!("  id          {}", plain(&book.id)));
        out.line(format_args!("  format      {}", plain(&book.format)));
        out.line(format_args!(
            "  file        {} ({} bytes)",
            plain(&book.file_name),
            book.file_size
        ));
        if let Some(source_path) = &book.source_path {
            out.line(format_args!("  folder      {}", plain(source_path)));
        }
        out.line(format_args!(
            "  status      {}, {:.0}% read",
            plain(&book.reading_status),
            book.progress_percent
        ));
        out.line(format_args!("  cover       {}", plain(&book.cover_status)));
        if book.metadata_status.as_deref() == Some("deferred") {
            out.line("  metadata    waiting for the ReadAware app to read it");
        }
        out.line(format_args!("  added       {}", plain(&book.created_at)));
        if let Some(opened) = &book.last_opened_at {
            out.line(format_args!("  opened      {}", plain(opened)));
        }
        if let Some(rating) = book.rating {
            out.line(format_args!("  rating      {rating} / 5"));
        }
        if !book.tags.is_empty() {
            out.line(format_args!(
                "  tags        {}",
                plain(book.tags.join(", "))
            ));
        }
        for field in metadata.iter().flat_map(|record| &record.fields) {
            if let Some(line) = field_line(field) {
                out.line(format_args!("  {line}"));
            }
        }
    });
    Ok(ExitCode::SUCCESS)
}

/// `books export <id>... | --all [--to DIR]`: each book's original file,
/// copied into `to` without replacing anything there. Every book is attempted;
/// the exit code is 1 when any failed or had no file on this device.
pub fn books_export(
    dir: &Path,
    ids: &[String],
    all: bool,
    to: &Path,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let books = {
        let conn = library.db.0.lock()?;
        let shelf = list_books_inner(&conn)?;
        if all {
            // Books without a local file have nothing to export; `--all`
            // means every book that can be, so they are not failures here.
            let mut books: Vec<LibraryBook> =
                shelf.into_iter().filter(|book| book.file_local).collect();
            books.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.id.cmp(&b.id)));
            books
        } else {
            ids.iter()
                .map(|id| find_book(&conn, id))
                .collect::<Result<_, _>>()?
        }
    };
    std::fs::create_dir_all(to).map_err(|error| {
        CommandError::context(&format!("Cannot create {}", to.display()), error)
    })?;
    let book_ids: Vec<String> = books.iter().map(|book| book.id.clone()).collect();
    let results = export_books_to_dir(&library.db, &library.dir, &book_ids, to);
    let failed = results
        .iter()
        .any(|result| !matches!(result, BookExport::Exported { .. }));
    if out.json() {
        out.document(&json!({ "dir": json_path(to), "results": results }));
    } else {
        let mut exported = 0;
        for (book, result) in books.iter().zip(&results) {
            match result {
                BookExport::Exported { path, .. } => {
                    exported += 1;
                    let shown = path.as_deref().unwrap_or(to);
                    out.line(format_args!(
                        "exported   {}  {}  → {}",
                        short_id(&book.id),
                        summary(book),
                        plain(shown.display())
                    ));
                }
                BookExport::Unavailable { .. } => out.problem(format_args!(
                    "skipped    {}  {}: its file is not on this device",
                    short_id(&book.id),
                    plain(&book.title)
                )),
                BookExport::Failed { message, .. } => out.problem(format_args!(
                    "failed     {}  {}: {}",
                    short_id(&book.id),
                    plain(&book.title),
                    plain(message)
                )),
            }
        }
        out.line(format_args!(
            "{exported} of {} book{} exported to {}",
            books.len(),
            if books.len() == 1 { "" } else { "s" },
            plain(to.display())
        ));
    }
    Ok(if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}

/// `export [FILE]`: everything in the library, as one ZIP.
pub fn export(
    dir: &Path,
    to: Option<&Path>,
    book_files: bool,
    out: &Output,
) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let to = to.map_or_else(|| PathBuf::from(archive_name()), Path::to_path_buf);
    let version = env!("READAWARE_VERSION");
    let exported = export_data_to(&library.db, &library.dir, book_files, version, &to)
        .map_err(after_the_app)?;
    let size = to.metadata()?.len();
    let report = json!({
        "file": json_path(&to),
        "size": size,
        "counts": exported.counts,
        "missingBookFiles": exported.missing_book_files,
    });
    out.emit(&report, || {
        for (name, records) in exported.counts.iter().filter(|(_, records)| **records > 0) {
            out.line(format_args!("{records:>8}  {name}"));
        }
        if exported.missing_book_files > 0 {
            let books = count(exported.missing_book_files as usize, "book");
            out.line(format_args!("{books} without a file on this device"));
        }
        out.line(format_args!(
            "Exported to {} ({size} bytes)",
            plain(to.display())
        ));
    });
    Ok(ExitCode::SUCCESS)
}

/// The book with this id, or the only one whose id starts with it.
pub fn find_book(conn: &Connection, id: &str) -> Result<LibraryBook, CommandError> {
    match get_book_inner(conn, id)? {
        Some(book) => Ok(book),
        None => by_prefix(list_books_inner(conn)?, id),
    }
}

fn by_prefix(books: Vec<LibraryBook>, prefix: &str) -> Result<LibraryBook, CommandError> {
    let mut matches: Vec<LibraryBook> = books
        .into_iter()
        .filter(|book| book.id.starts_with(prefix))
        .collect();
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err(CommandError::new(
            "library/book-not-found",
            format!("No book with id {prefix}"),
        )),
        count => Err(CommandError::new(
            "library/invalid-query",
            format!("{count} books start with {prefix}; give more of the id"),
        )),
    }
}

/// `import <file>...`: each file through the app's own import pipeline.
/// Every file is attempted; the exit code is 1 when any failed.
pub fn import(dir: &Path, files: &[PathBuf], out: &Output) -> Result<ExitCode, CommandError> {
    let library = library::open(dir)?;
    let mut results = Vec::with_capacity(files.len());
    let mut failed = false;
    for path in files {
        let result = import_one(&library, path);
        if !out.json() {
            match &result {
                Ok(ImportBookOutcome::Imported {
                    book,
                    metadata_deferred,
                    ..
                }) => {
                    let pending = if *metadata_deferred {
                        "  (title and author are filled in when the ReadAware app reads it)"
                    } else {
                        ""
                    };
                    out.line(format_args!(
                        "imported   {}  {}{pending}",
                        short_id(&book.id),
                        summary(book)
                    ));
                }
                Ok(ImportBookOutcome::Duplicate { book }) => {
                    out.line(format_args!(
                        "duplicate  {}  {}  ← {}",
                        short_id(&book.id),
                        summary(book),
                        plain(path.display())
                    ));
                }
                Err(error) => out.problem(format_args!(
                    "failed     {}: {}",
                    plain(path.display()),
                    plain(&error.message)
                )),
            }
        }
        failed |= result.is_err();
        results.push(match result {
            Ok(ImportBookOutcome::Imported {
                book,
                cover,
                metadata_deferred,
                ..
            }) => json!({
                "file": json_path(path),
                "status": "imported",
                "book": book,
                "cover": cover,
                "metadataDeferred": metadata_deferred,
            }),
            Ok(ImportBookOutcome::Duplicate { book }) => json!({
                "file": json_path(path),
                "status": "duplicate",
                "book": book,
            }),
            Err(error) => json!({
                "file": json_path(path),
                "status": "failed",
                "error": { "code": error.code, "message": error.message },
            }),
        });
    }
    if out.json() {
        out.document(&json!({ "results": results }));
    }
    Ok(if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}

fn import_one(library: &library::Library, path: &Path) -> Result<ImportBookOutcome, CommandError> {
    let metadata = std::fs::metadata(path).map_err(|error| {
        CommandError::context(&format!("Cannot read {}", path.display()), error)
    })?;
    if !metadata.is_file() {
        return Err(CommandError::new(
            "fs/not-found",
            format!("{} is not a file", path.display()),
        ));
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| {
            CommandError::new(
                "fs/not-found",
                format!("{} has no usable file name", path.display()),
            )
        })?
        .to_owned();
    let request = ImportBookRequest {
        book_id: uuid::Uuid::new_v4().to_string(),
        file_name,
        mime_type: None,
        source_path: None,
        origin: Some("user".to_owned()),
        dedupe_by_name: true,
    };
    import_book(
        &library.db,
        &library.dir,
        library.session.owner(),
        &request,
        StageFrom::File(path),
        ImportIntent::Record,
    )
}

/// `init`: create a library where none exists yet.
pub fn init(dir: &Path, out: &Output) -> Result<ExitCode, CommandError> {
    let existed = library::exists(dir);
    let library = library::open_or_create(dir)?;
    let books = {
        let conn = library.db.0.lock()?;
        list_books_inner(&conn)?.len()
    };
    out.emit(
        &json!({ "dir": json_path(dir), "created": !existed, "books": books }),
        || {
            if existed {
                out.line(format_args!(
                    "A ReadAware library already exists at {} ({books} books).",
                    plain(dir.display())
                ));
            } else {
                out.line(format_args!(
                    "Created an empty ReadAware library at {}.",
                    plain(dir.display())
                ));
            }
        },
    );
    Ok(ExitCode::SUCCESS)
}

pub fn short_id(id: &str) -> String {
    plain(id.get(..8).unwrap_or(id))
}

fn summary(book: &LibraryBook) -> String {
    let progress = if book.progress_percent > 0.0 {
        format!(", {:.0}%", book.progress_percent)
    } else {
        String::new()
    };
    format!("{}  [{}{progress}]", heading(book), plain(&book.format))
}

/// A book by its title and author; a feed or a bare file may have no author.
pub fn heading(book: &LibraryBook) -> String {
    let title = plain(&book.title);
    if book.author.trim().is_empty() {
        title
    } else {
        format!("{title} — {}", plain(&book.author))
    }
}

/// One resolved descriptive field as a `show` line: its value, and its
/// source when that is not the file. None for a field the user emptied.
fn field_line(field: &MetadataField) -> Option<String> {
    let text = |value: &serde_json::Value| match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .map(|item| match item {
                serde_json::Value::String(text) => text.clone(),
                serde_json::Value::Object(entry) => {
                    let name = entry.get("name").or(entry.get("value"));
                    let role = entry.get("role").or(entry.get("scheme"));
                    match (name.and_then(|v| v.as_str()), role.and_then(|v| v.as_str())) {
                        (Some(name), Some(role)) => format!("{name} ({role})"),
                        (Some(name), None) => name.to_owned(),
                        _ => item.to_string(),
                    }
                }
                other => other.to_string(),
            })
            .collect::<Vec<_>>()
            .join(", "),
        other => other.to_string(),
    };
    if field.value.is_null() {
        return None;
    }
    let mut value = text(&field.value);
    if field.field == "description" {
        value = value
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(160)
            .collect();
    }
    let source = if field.source == "file" {
        String::new()
    } else {
        format!("  [{}]", field.source)
    };
    Some(format!(
        "{:<12}{}{source}",
        format!("{} ", field.field),
        plain(&value)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn line(field: &str, value: Value, source: &str) -> Option<String> {
        field_line(&MetadataField {
            field: field.to_owned(),
            value,
            source: source.to_owned(),
            candidates: Vec::new(),
        })
    }

    #[test]
    fn a_metadata_field_is_one_line_naming_a_source_that_is_not_the_file() {
        let shown = |field, value, source| line(field, value, source).unwrap();
        assert_eq!(
            shown("publisher", json!("Chapman & Hall"), "file"),
            "publisher   Chapman & Hall"
        );
        assert_eq!(
            shown("publisher", json!("Chapman & Hall"), "user"),
            "publisher   Chapman & Hall  [user]"
        );
        assert_eq!(
            shown(
                "contributors",
                json!([
                    { "name": "Charles Dickens", "role": "author" },
                    { "name": "Hablot Browne" },
                    { "value": "9780141439600", "scheme": "isbn" },
                    { "unknown": 1 },
                    "plain",
                    7,
                ]),
                "file"
            ),
            "contributors Charles Dickens (author), Hablot Browne, 9780141439600 (isbn), \
             {\"unknown\":1}, plain, 7"
        );
        assert_eq!(shown("seriesIndex", json!(2.5), "file"), "seriesIndex 2.5");
        // A field the user emptied has nothing to show.
        assert_eq!(line("publisher", Value::Null, "user"), None);
        // A long description keeps its first line, cut by characters.
        let long = format!("{}\nsecond line", "长".repeat(200));
        assert_eq!(
            shown("description", json!(long), "file"),
            format!("description {}", "长".repeat(160))
        );
        assert_eq!(shown("description", json!(""), "file"), "description ");
        // Metadata comes from untrusted files.
        assert_eq!(
            shown("publisher", json!("a\u{1b}[2Jb"), "file"),
            "publisher   a\u{fffd}[2Jb"
        );
    }
}
