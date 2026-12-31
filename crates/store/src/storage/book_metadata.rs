//! Book metadata by source, tags, and the user's rating
//! (docs/features/book-metadata.md).
//!
//! Every descriptive field is kept once per source — `file` (extracted from
//! the book), `user` (edited by the user or the agent on their behalf) and
//! `plugin:<id>` (a metadata provider) — and resolved in that order when read.
//! A user value of JSON `null` is an explicit "empty": it stops the field from
//! falling back to the file or a provider.
//!
//! Tags are identified by their normalized name, so two devices tagging books
//! with the same word never create two tags. They exist only on books.
//!
//! The payload checks here are the same on commit and on replay: a malformed
//! event can neither commit locally nor land a row the readers cannot show.
use std::collections::BTreeMap;

use crate::error::CommandError;
use crate::plugin_id::valid_plugin_id;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

/// The extractor generation a `book.metadataExtracted` records. Books whose
/// file is on this device and whose recorded generation is lower are
/// extracted again (by the app, which owns both extractors).
pub const METADATA_EXTRACTOR_VERSION: i64 = 3;

/// Standard field keys. Anything else must be a provider's `<plugin>.<name>`.
pub const CORE_FIELDS: &[&str] = &[
    "subtitle",
    "authors",
    "authorSort",
    "contributors",
    "series",
    "seriesIndex",
    "description",
    "publisher",
    "published",
    "language",
    "identifiers",
    "subjects",
];

const FIELDS_PER_EVENT: usize = 128;
/// Enough for the longest value a writer produces (20 000 characters,
/// each at most six bytes once JSON-escaped).
pub const CORE_VALUE_MAX_BYTES: usize = 128 * 1024;
const EXTENSION_VALUE_MAX_BYTES: usize = 4 * 1024;
pub const TAG_MAX_CHARS: usize = 64;
pub const TAGS_PER_BOOK: usize = 64;

fn invalid(detail: impl Into<String>) -> CommandError {
    CommandError::new(
        "library/invalid-metadata",
        format!("Invalid book metadata: {}", detail.into()),
    )
}

/// A field key: a standard key, or `<plugin id>.<name>` for an extension.
/// Unknown standard-looking keys are accepted, so a newer device's fields
/// survive replay on an older one.
pub fn valid_field_key(key: &str) -> bool {
    match key.split_once('.') {
        Some((namespace, name)) => {
            valid_plugin_id(namespace)
                && !name.is_empty()
                && name.len() <= 64
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        }
        None => {
            !key.is_empty()
                && key.len() <= 64
                && key.starts_with(|c: char| c.is_ascii_lowercase())
                && key.chars().all(|c| c.is_ascii_alphanumeric())
        }
    }
}

fn extension_namespace(key: &str) -> Option<&str> {
    key.split_once('.').map(|(namespace, _)| namespace)
}

/// A `fields` object: valid keys, bounded values. `allow_null` admits the
/// user's explicit "empty".
fn fields(payload: &Value, allow_null: bool) -> Result<Vec<(String, Value)>, CommandError> {
    let Some(raw) = payload.get("fields") else {
        return Ok(Vec::new());
    };
    let object = raw.as_object().ok_or_else(|| invalid("fields"))?;
    if object.len() > FIELDS_PER_EVENT {
        return Err(invalid("too many fields"));
    }
    let mut out = Vec::with_capacity(object.len());
    for (key, value) in object {
        if !valid_field_key(key) {
            return Err(invalid(format!("field key {key}")));
        }
        if value.is_null() && !allow_null {
            return Err(invalid(format!("{key} is null")));
        }
        let size = serde_json::to_string(value)
            .map(|json| json.len())
            .unwrap_or(usize::MAX);
        let limit = if extension_namespace(key).is_some() {
            EXTENSION_VALUE_MAX_BYTES
        } else {
            CORE_VALUE_MAX_BYTES
        };
        if size > limit {
            return Err(invalid(format!("{key} is too large")));
        }
        out.push((key.clone(), value.clone()));
    }
    Ok(out)
}

fn string_list(payload: &Value, key: &str) -> Result<Vec<String>, CommandError> {
    match payload.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| invalid(format!("{key} entries")))
            })
            .collect(),
        Some(_) => Err(invalid(key.to_owned())),
    }
}

fn replace_source(
    tx: &Transaction<'_>,
    book_id: &str,
    source: &str,
    values: &[(String, Value)],
    at: &str,
) -> Result<(), CommandError> {
    tx.execute(
        "DELETE FROM book_metadata WHERE book_id = ?1 AND source = ?2",
        params![book_id, source],
    )?;
    for (field, value) in values {
        set_value(tx, book_id, field, source, value, at)?;
    }
    Ok(())
}

fn set_value(
    tx: &Transaction<'_>,
    book_id: &str,
    field: &str,
    source: &str,
    value: &Value,
    at: &str,
) -> Result<(), CommandError> {
    tx.execute(
        "INSERT INTO book_metadata (book_id, field, source, value_json, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM books WHERE id = ?1)
         ON CONFLICT(book_id, field, source) DO UPDATE SET
            value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![book_id, field, source, value.to_string(), at],
    )?;
    Ok(())
}

// ── Projections ──────────────────────────────────────────────────────────────

/// `book.metadataExtracted`: the file's values, replaced as a whole.
pub fn apply_extracted(
    tx: &Transaction<'_>,
    book_id: &str,
    payload: &Value,
    at: &str,
) -> Result<(), CommandError> {
    let values = fields(payload, false)?;
    if values
        .iter()
        .any(|(key, _)| extension_namespace(key).is_some())
    {
        return Err(invalid("a file has no extension fields"));
    }
    let version = payload
        .get("version")
        .and_then(Value::as_i64)
        .ok_or_else(|| invalid("version"))?;
    replace_source(tx, book_id, "file", &values, at)?;
    tx.execute(
        "UPDATE books SET metadata_extracted = MAX(COALESCE(metadata_extracted, 0), ?2) WHERE id = ?1",
        params![book_id, version],
    )?;
    Ok(())
}

/// The `fields` / `reset` part of `book.metadataEdited`: the user's values.
pub fn apply_edited(
    tx: &Transaction<'_>,
    book_id: &str,
    payload: &Value,
    at: &str,
    author_line_changed: bool,
) -> Result<(), CommandError> {
    let values = fields(payload, true)?;
    let reset = string_list(payload, "reset")?;
    if let Some(field) = reset.iter().find(|field| !valid_field_key(field)) {
        return Err(invalid(format!("reset key {field}")));
    }
    let gives = |key: &str| values.iter().any(|(field, _)| field == key);
    for (field, value) in &values {
        set_value(tx, book_id, field, "user", value, at)?;
    }
    for field in &reset {
        tx.execute(
            "DELETE FROM book_metadata WHERE book_id = ?1 AND field = ?2 AND source = 'user'",
            params![book_id, field],
        )?;
    }
    let author_line_restored = reset.iter().any(|field| field == "authors")
        && payload.get("author").and_then(Value::as_str).is_none()
        && restore_author_line(tx, book_id)?;
    let names_changed = author_line_changed || author_line_restored || gives("authors");
    let sort_given = gives("authorSort") || reset.iter().any(|field| field == "authorSort");
    if names_changed && !sort_given {
        // The user's sort name was for the names this edit replaces
        // (docs/features/book-metadata.md, 排序名).
        tx.execute(
            "DELETE FROM book_metadata WHERE book_id = ?1 AND field = 'authorSort' AND source = 'user'",
            params![book_id],
        )?;
    }
    Ok(())
}

/// Writes the shelf's author line from the authors that resolve once the
/// user's are gone, as an edit of the authors writes theirs. Returns whether
/// the line changed; with no authors from any source it stays.
fn restore_author_line(tx: &Transaction<'_>, book_id: &str) -> Result<bool, CommandError> {
    let names: Vec<String> = get_book_metadata_inner(tx, book_id)?
        .and_then(|record| {
            record
                .fields
                .into_iter()
                .find(|field| field.field == "authors")
        })
        .and_then(|field| serde_json::from_value(field.value).ok())
        .unwrap_or_default();
    if names.is_empty() {
        return Ok(false);
    }
    let changed = tx.execute(
        "UPDATE books SET author = ?2 WHERE id = ?1 AND author IS NOT ?2",
        params![book_id, names.join(", ")],
    )?;
    Ok(changed > 0)
}

/// `book.metadataProvided`: one provider's values, replaced as a whole. A
/// provider writes standard fields and its own namespace, never another's.
pub fn apply_provided(
    tx: &Transaction<'_>,
    book_id: &str,
    payload: &Value,
    at: &str,
) -> Result<(), CommandError> {
    let provider = payload
        .get("providerId")
        .and_then(Value::as_str)
        .filter(|id| valid_plugin_id(id))
        .ok_or_else(|| invalid("providerId"))?;
    let values = fields(payload, false)?;
    if let Some((key, _)) = values
        .iter()
        .find(|(key, _)| extension_namespace(key).is_some_and(|namespace| namespace != provider))
    {
        return Err(invalid(format!("{provider} cannot write {key}")));
    }
    replace_source(tx, book_id, &format!("plugin:{provider}"), &values, at)
}

/// A tag's identity: trimmed, inner whitespace collapsed, lowercased.
pub fn tag_key(name: &str) -> String {
    tag_name(name).to_lowercase()
}

/// A tag's display spelling: trimmed, inner whitespace collapsed.
pub fn tag_name(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn checked_tag(name: &str) -> Result<String, CommandError> {
    let name = tag_name(name);
    if name.is_empty() || name.chars().count() > TAG_MAX_CHARS {
        return Err(CommandError::new(
            "library/invalid-tag",
            format!("A tag must be 1 to {TAG_MAX_CHARS} characters"),
        ));
    }
    Ok(name)
}

/// A local `book.tagsChanged` may not grow a book past `TAGS_PER_BOOK` tags.
///
/// This is a rule for the writer, checked when this device commits, not a
/// payload check the replay repeats: two devices may each tag a book within
/// the limit and together exceed it, as a merge of two records may, and the
/// union of what they wrote is what every device keeps. Refusing it on replay
/// would leave a valid event dormant and drop its other tags and removals.
pub fn validate_local_tags(
    tx: &Transaction<'_>,
    event: &super::EventRow,
) -> Result<(), CommandError> {
    if event.event_type != "book.tagsChanged" {
        return Ok(());
    }
    let Some(book_id) = event.payload.get("bookId").and_then(Value::as_str) else {
        return Ok(());
    };
    let book_id =
        super::apply::resolve_book_alias(tx, book_id)?.unwrap_or_else(|| book_id.to_owned());
    let mut keys: std::collections::BTreeSet<String> = {
        let mut stmt = tx.prepare("SELECT tag_key FROM book_tags WHERE book_id = ?1")?;
        let keys = stmt
            .query_map(params![book_id], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        keys
    };
    for name in string_list(&event.payload, "remove")? {
        keys.remove(&tag_key(&checked_tag(&name)?));
    }
    let mut grew = false;
    for name in string_list(&event.payload, "add")? {
        grew |= keys.insert(tag_key(&checked_tag(&name)?));
    }
    if grew && keys.len() > TAGS_PER_BOOK {
        return Err(CommandError::new(
            "library/too-many-tags",
            format!("A book carries at most {TAGS_PER_BOOK} tags"),
        ));
    }
    Ok(())
}

/// `book.tagsChanged`: removals first, then additions; an added tag already
/// on another book keeps that book's spelling. The per-book limit is the
/// writer's (`validate_local_tags`), so a union of concurrent tagging lands.
pub fn apply_tags_changed(
    tx: &Transaction<'_>,
    book_id: &str,
    payload: &Value,
) -> Result<(), CommandError> {
    for name in string_list(payload, "remove")? {
        tx.execute(
            "DELETE FROM book_tags WHERE book_id = ?1 AND tag_key = ?2",
            params![book_id, tag_key(&checked_tag(&name)?)],
        )?;
    }
    for name in string_list(payload, "add")? {
        let name = checked_tag(&name)?;
        let key = tag_key(&name);
        tx.execute(
            "INSERT INTO book_tags (book_id, tag_key, name)
             SELECT ?1, ?2, COALESCE((SELECT name FROM book_tags WHERE tag_key = ?2 LIMIT 1), ?3)
              WHERE EXISTS (SELECT 1 FROM books WHERE id = ?1)
             ON CONFLICT(book_id, tag_key) DO NOTHING",
            params![book_id, key, name],
        )?;
    }
    Ok(())
}

/// `tag.renamed`: every book's tag takes the new name; a target that already
/// exists absorbs it.
pub fn apply_tag_renamed(tx: &Transaction<'_>, payload: &Value) -> Result<(), CommandError> {
    let from = tag_key(&checked_tag(
        payload.get("from").and_then(Value::as_str).unwrap_or(""),
    )?);
    let to_name = checked_tag(payload.get("to").and_then(Value::as_str).unwrap_or(""))?;
    let to = tag_key(&to_name);
    if from != to {
        // A book holding both keeps one: the absorbed row goes first.
        tx.execute(
            "DELETE FROM book_tags WHERE tag_key = ?1
               AND book_id IN (SELECT book_id FROM book_tags WHERE tag_key = ?2)",
            params![from, to],
        )?;
        tx.execute(
            "UPDATE book_tags SET tag_key = ?2 WHERE tag_key = ?1",
            params![from, to],
        )?;
    }
    tx.execute(
        "UPDATE book_tags SET name = ?2 WHERE tag_key = ?1",
        params![to, to_name],
    )?;
    Ok(())
}

/// `tag.removed`: off every book.
pub fn apply_tag_removed(tx: &Transaction<'_>, payload: &Value) -> Result<(), CommandError> {
    let name = checked_tag(payload.get("name").and_then(Value::as_str).unwrap_or(""))?;
    tx.execute(
        "DELETE FROM book_tags WHERE tag_key = ?1",
        params![tag_key(&name)],
    )?;
    Ok(())
}

/// `book.rated`: half stars from 0.5 to 5, or null to clear.
pub fn apply_rated(
    tx: &Transaction<'_>,
    book_id: &str,
    payload: &Value,
) -> Result<(), CommandError> {
    let rating = match payload.get("rating") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let stars = value.as_f64().ok_or_else(|| invalid("rating"))?;
            if !(0.5..=5.0).contains(&stars) || (stars * 2.0).fract() != 0.0 {
                return Err(invalid("rating must be 0.5 to 5 in half stars"));
            }
            Some(stars)
        }
    };
    tx.execute(
        "UPDATE books SET rating = ?2 WHERE id = ?1",
        params![book_id, rating],
    )?;
    Ok(())
}

/// `book.merged`: the keeper's records win per field and source, tags unite,
/// the keeper's rating wins and the higher extraction generation stands.
pub fn merge(tx: &Transaction<'_>, merged: &str, keep: &str) -> Result<(), CommandError> {
    tx.execute(
        "INSERT OR IGNORE INTO book_metadata (book_id, field, source, value_json, updated_at)
            SELECT ?2, field, source, value_json, updated_at FROM book_metadata WHERE book_id = ?1",
        params![merged, keep],
    )?;
    tx.execute(
        "DELETE FROM book_metadata WHERE book_id = ?1",
        params![merged],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO book_tags (book_id, tag_key, name)
            SELECT ?2, tag_key, name FROM book_tags WHERE book_id = ?1",
        params![merged, keep],
    )?;
    tx.execute("DELETE FROM book_tags WHERE book_id = ?1", params![merged])?;
    // The higher generation stands; two never-extracted books stay never
    // extracted (NULL), which a generation of 0 would misreport.
    tx.execute(
        "UPDATE books SET
            rating = COALESCE(rating, (SELECT rating FROM books WHERE id = ?1)),
            metadata_extracted = MAX(
                COALESCE(metadata_extracted, (SELECT metadata_extracted FROM books WHERE id = ?1)),
                COALESCE((SELECT metadata_extracted FROM books WHERE id = ?1), metadata_extracted))
          WHERE id = ?2",
        params![merged, keep],
    )?;
    Ok(())
}

/// `book.removed`: the book's values and tags go with it.
pub fn remove(tx: &Transaction<'_>, book_id: &str) -> Result<(), CommandError> {
    tx.execute(
        "DELETE FROM book_metadata WHERE book_id = ?1",
        params![book_id],
    )?;
    tx.execute("DELETE FROM book_tags WHERE book_id = ?1", params![book_id])?;
    Ok(())
}

// ── Reads ────────────────────────────────────────────────────────────────────

/// SQL resolving one field of `b` (the books row alias) to its JSON value.
pub fn resolved_field_sql(field: &str) -> String {
    format!(
        "(SELECT m.value_json FROM book_metadata m WHERE m.book_id = b.id AND m.field = '{field}'
           ORDER BY CASE m.source WHEN 'user' THEN 0 WHEN 'file' THEN 1 ELSE 2 END, m.source LIMIT 1)"
    )
}

/// SQL resolving one field of `b` to `{"source": …, "value": …}`, for rules
/// that depend on where a value came from.
pub fn resolved_source_and_value_sql(field: &str) -> String {
    format!(
        "(SELECT json_object('source', m.source, 'value', json(m.value_json)) FROM book_metadata m
           WHERE m.book_id = b.id AND m.field = '{field}'
           ORDER BY CASE m.source WHEN 'user' THEN 0 WHEN 'file' THEN 1 ELSE 2 END, m.source LIMIT 1)"
    )
}

/// The sort name that orders a book by author (docs/features/book-metadata.md,
/// "排序名"). A sort name describes the names it was written for: the user's
/// own always applies (their explicit empty means none); any other applies
/// only while the resolved `authors` come from the same source and the shelf's
/// author line still shows them (the first author, or all joined by ", ").
/// Arguments are `resolved_source_and_value_sql` objects.
pub fn effective_author_sort(
    author_line: &str,
    author_sort: Option<&str>,
    authors: Option<&str>,
) -> Option<String> {
    let parse = |json: Option<&str>| -> Option<(String, Value)> {
        let object: Value = serde_json::from_str(json?).ok()?;
        Some((
            object.get("source")?.as_str()?.to_owned(),
            object.get("value")?.clone(),
        ))
    };
    let (sort_source, sort) = parse(author_sort)?;
    let sort = sort
        .as_str()
        .map(str::trim)
        .filter(|sort| !sort.is_empty())?
        .to_owned();
    if sort_source == "user" {
        return Some(sort);
    }
    let (authors_source, authors) = parse(authors)?;
    if authors_source != sort_source {
        return None;
    }
    let names: Vec<&str> = authors
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let line = author_line.trim();
    let shows_them = !names.is_empty() && (names[0].trim() == line || names.join(", ") == line);
    shows_them.then_some(sort)
}

/// The book's tags, by display name, as a JSON array.
pub const TAGS_SQL: &str = "(SELECT json_group_array(name) FROM
    (SELECT name FROM book_tags WHERE book_id = b.id ORDER BY name COLLATE NOCASE))";

fn source_rank(source: &str) -> (u8, &str) {
    match source {
        "user" => (0, ""),
        "file" => (1, ""),
        other => (2, other),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MetadataValue {
    pub source: String,
    pub value: Value,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MetadataField {
    pub field: String,
    /// The resolved value: null when the field resolves empty (the user
    /// cleared it).
    pub value: Value,
    /// Where the resolved value came from.
    pub source: String,
    /// Every source's record, resolved order first.
    pub candidates: Vec<MetadataValue>,
}

#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookMetadataRecord {
    pub book_id: String,
    pub fields: Vec<MetadataField>,
    pub tags: Vec<String>,
    pub rating: Option<f64>,
    /// The extractor generation of the file values; None = never extracted.
    pub extracted_version: Option<i64>,
}

/// The book's resolved metadata, or None when no book has this id.
pub fn get_book_metadata_inner(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<BookMetadataRecord>, CommandError> {
    let Some((rating, extracted_version)) = conn
        .query_row(
            "SELECT rating, metadata_extracted FROM books WHERE id = ?1",
            params![book_id],
            |row| Ok((row.get::<_, Option<f64>>(0)?, row.get::<_, Option<i64>>(1)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    let mut by_field: BTreeMap<String, Vec<MetadataValue>> = BTreeMap::new();
    let mut statement = conn.prepare(
        "SELECT field, source, value_json, updated_at FROM book_metadata WHERE book_id = ?1",
    )?;
    let rows = statement.query_map(params![book_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (field, source, json, updated_at) = row?;
        by_field.entry(field).or_default().push(MetadataValue {
            source,
            value: serde_json::from_str(&json).unwrap_or(Value::Null),
            updated_at,
        });
    }
    let fields = by_field
        .into_iter()
        .map(|(field, mut candidates)| {
            candidates.sort_by(|a, b| source_rank(&a.source).cmp(&source_rank(&b.source)));
            let first = &candidates[0];
            MetadataField {
                field,
                value: first.value.clone(),
                source: first.source.clone(),
                candidates,
            }
        })
        .collect();
    Ok(Some(BookMetadataRecord {
        book_id: book_id.to_owned(),
        fields,
        tags: book_tags_inner(conn, book_id)?,
        rating,
        extracted_version,
    }))
}

/// One book's resolved values of the fields that were asked for.
#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookMetadataValues {
    pub book_id: String,
    /// By field; one that has no value, or that the user cleared, is absent.
    pub fields: Map<String, Value>,
}

/// The resolved values of `fields` for each of `book_ids` that is on the
/// shelf, in the order asked: what dividing a whole library by a field needs,
/// without the sources behind each value.
pub fn list_book_metadata_inner(
    conn: &Connection,
    book_ids: &[String],
    fields: &[String],
) -> Result<Vec<BookMetadataValues>, CommandError> {
    let mut exists = conn.prepare("SELECT 1 FROM books WHERE id = ?1")?;
    let mut candidates = conn.prepare(
        "SELECT source, value_json FROM book_metadata WHERE book_id = ?1 AND field = ?2",
    )?;
    let mut records = Vec::with_capacity(book_ids.len());
    for book_id in book_ids {
        if !exists.exists(params![book_id])? {
            continue;
        }
        let mut values = Map::new();
        for field in fields {
            let found = candidates
                .query_map(params![book_id, field], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let resolved = found
                .iter()
                .min_by(|(a, _), (b, _)| source_rank(a).cmp(&source_rank(b)))
                .map(|(_, json)| serde_json::from_str(json).unwrap_or(Value::Null));
            if let Some(value) = resolved.filter(|value| !value.is_null()) {
                values.insert(field.clone(), value);
            }
        }
        records.push(BookMetadataValues {
            book_id: book_id.clone(),
            fields: values,
        });
    }
    Ok(records)
}

pub fn book_tags_inner(conn: &Connection, book_id: &str) -> Result<Vec<String>, CommandError> {
    let mut statement =
        conn.prepare("SELECT name FROM book_tags WHERE book_id = ?1 ORDER BY name COLLATE NOCASE")?;
    let rows = statement.query_map(params![book_id], |row| row.get(0))?;
    Ok(rows.collect::<Result<Vec<String>, _>>()?)
}

#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TagSummary {
    pub name: String,
    pub book_count: i64,
}

/// Every tag on the shelf with how many books carry it, by name.
pub fn list_tags_inner(conn: &Connection) -> Result<Vec<TagSummary>, CommandError> {
    let mut statement = conn.prepare(
        "SELECT MIN(name), COUNT(*) FROM book_tags GROUP BY tag_key ORDER BY MIN(name) COLLATE NOCASE",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(TagSummary {
            name: row.get(0)?,
            book_count: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// Books whose file values are older than this build's extractors.
pub fn books_needing_extraction_inner(conn: &Connection) -> Result<Vec<String>, CommandError> {
    let mut statement = conn.prepare(
        "SELECT id FROM books WHERE format != 'virtual'
            AND COALESCE(metadata_extracted, 0) < ?1",
    )?;
    let rows = statement.query_map(params![METADATA_EXTRACTOR_VERSION], |row| row.get(0))?;
    Ok(rows.collect::<Result<Vec<String>, _>>()?)
}

/// Standard fields as one JSON object (a `fields` payload), dropping empties.
pub fn fields_object(
    values: impl IntoIterator<Item = (&'static str, Value)>,
) -> Map<String, Value> {
    values
        .into_iter()
        .filter(|(_, value)| match value {
            Value::Null => false,
            Value::String(text) => !text.trim().is_empty(),
            Value::Array(items) => !items.is_empty(),
            _ => true,
        })
        .map(|(key, value)| (key.to_owned(), value))
        .collect()
}

#[cfg(test)]
#[path = "book_metadata_tests.rs"]
mod tests;
