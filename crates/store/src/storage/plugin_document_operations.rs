//! Bounded, revision-aware operations over one plugin's documents, those of
//! this device and the synced ones alike.
use super::plugin_docs::row_to_plugin_document;
use super::plugin_docs_sync::{SyncedChange, SyncedWrite};
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::OptionalExtension;
use schemars::JsonSchema;

const PAGE_BYTES: usize = 4 * 1024 * 1024;
const BATCH_BYTES: usize = 8 * 1024 * 1024;

fn invalid(message: &str) -> CommandError {
    CommandError::new("plugin/invalid-argument", message)
}

fn validate_key(value: &str, max: usize) -> Result<(), CommandError> {
    if value.is_empty() || value.len() > max || value.chars().any(char::is_control) {
        return Err(invalid("Invalid document identifier"));
    }
    Ok(())
}

pub(super) fn validate_collection(value: &str) -> Result<(), CommandError> {
    validate_key(value, 64)?;
    if !value
        .bytes()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
        || !value.as_bytes()[0].is_ascii_alphanumeric()
    {
        return Err(invalid("Invalid collection name"));
    }
    Ok(())
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginDocumentPageQuery {
    pub book_id: Option<String>,
    pub query: Option<String>,
    pub limit: Option<usize>,
    pub oldest_first: Option<bool>,
    pub cursor: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DocumentCursor {
    version: u8,
    plugin_id: String,
    collection: String,
    book_id: Option<String>,
    #[serde(default)]
    query: Option<String>,
    oldest_first: bool,
    generation: String,
    updated_at: String,
    id: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum PluginDocumentPageResult {
    StaleCursor,
    Ready {
        items: Vec<PluginDocumentRow>,
        #[serde(rename = "nextCursor")]
        next_cursor: Option<String>,
    },
}

pub fn plugin_docs_page_inner(
    conn: &mut Connection,
    plugin_id: &str,
    collection: &str,
    query: PluginDocumentPageQuery,
) -> Result<PluginDocumentPageResult, CommandError> {
    validate_key(plugin_id, 128)?;
    validate_collection(collection)?;
    if let Some(book_id) = &query.book_id {
        validate_key(book_id, 1024)?;
    }
    let search = query
        .query
        .as_deref()
        .map(|text| {
            if text.len() > 1024 || text.chars().any(char::is_control) {
                return Err(invalid(
                    "Document search must be at most 1024 UTF-8 bytes without control characters",
                ));
            }
            Ok(text.trim().to_lowercase())
        })
        .transpose()?
        .filter(|text| !text.is_empty());
    let limit = query.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(invalid("Document page limit must be 1..200"));
    }
    let oldest = query.oldest_first.unwrap_or(false);
    let cursor: Option<DocumentCursor> = query
        .cursor
        .as_ref()
        .map(|token| {
            if token.len() > 8192 {
                return Err(invalid("Document cursor is too large"));
            }
            let bytes = URL_SAFE_NO_PAD
                .decode(token)
                .map_err(|_| invalid("Invalid document cursor"))?;
            serde_json::from_slice(&bytes).map_err(|_| invalid("Invalid document cursor"))
        })
        .transpose()?;
    if let Some(cursor) = &cursor {
        if cursor.version != 1
            || cursor.plugin_id != plugin_id
            || cursor.collection != collection
            || cursor.book_id != query.book_id
            || cursor.query != search
            || cursor.oldest_first != oldest
        {
            return Err(invalid("Document cursor belongs to a different query"));
        }
    }
    // The generation and page must see the same SQLite snapshot, even when
    // another connection commits while a page is being assembled.
    let tx = conn.transaction()?;
    let generation: Option<String> = tx.query_row(
        "SELECT generation FROM plugin_document_generations WHERE plugin_id=?1 AND collection=?2",
        params![plugin_id, collection], |row| row.get(0),
    ).optional()?;
    if cursor
        .as_ref()
        .is_some_and(|c| generation.as_ref() != Some(&c.generation))
    {
        return Ok(PluginDocumentPageResult::StaleCursor);
    }
    let table = plugin_docs_sync::table_of(&tx, plugin_id, collection)?;
    let order = if oldest { "ASC" } else { "DESC" };
    let comparison = if oldest { ">" } else { "<" };
    let book_filter = if query.book_id.is_some() {
        "AND book_id = :book"
    } else {
        "AND :book IS NULL"
    };
    let sql = format!(
        "SELECT id, json, book_id, anchor, updated_at, revision FROM {table}
        WHERE plugin_id=:plugin AND collection=:collection {book_filter}
        AND (:search IS NULL OR ra_plugin_document_matches(json, :search))
        AND (:updated IS NULL OR (updated_at, id) {comparison} (:updated, :id))
        ORDER BY updated_at {order}, id {order} LIMIT :limit"
    );
    let mut stmt = tx.prepare(&sql)?;
    let mut rows = stmt.query(rusqlite::named_params! {
        ":plugin": plugin_id, ":collection": collection, ":book": query.book_id,
        ":search": search,
        ":updated": cursor.as_ref().map(|c| &c.updated_at), ":id": cursor.as_ref().map(|c| &c.id),
        ":limit": (limit + 1) as i64,
    })?;
    let mut items = Vec::new();
    let mut bytes = 0;
    let mut more = false;
    while let Some(row) = rows.next()? {
        let doc = row_to_plugin_document(row)?;
        if items.len() == limit || bytes + doc.json.len() > PAGE_BYTES {
            if items.is_empty() {
                return Err(CommandError::new(
                    "plugin/quota-exceeded",
                    "Document exceeds page byte budget",
                ));
            }
            more = true;
            break;
        }
        bytes += doc.json.len();
        items.push(doc);
    }
    let next_cursor =
        if more {
            let last = items.last().expect("nonempty bounded page");
            Some(URL_SAFE_NO_PAD.encode(serde_json::to_vec(&DocumentCursor {
                version: 1,
                plugin_id: plugin_id.into(),
                collection: collection.into(),
                book_id: query.book_id,
                query: search,
                oldest_first: oldest,
                generation:
                    generation.ok_or_else(|| {
                        CommandError::new("db/error", "Missing document generation")
                    })?,
                updated_at: last.updated_at.clone(),
                id: last.id.clone(),
            })?))
        } else {
            None
        };
    Ok(PluginDocumentPageResult::Ready { items, next_cursor })
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocumentMutation {
    pub collection: String,
    pub id: String,
    pub expected_revision: Option<String>,
    #[serde(flatten)]
    pub operation: PluginDocumentOperation,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PluginDocumentOperation {
    #[serde(rename_all = "camelCase")]
    Put {
        json: String,
        book_id: Option<String>,
        anchor: Option<String>,
    },
    Delete,
    Check,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PluginDocumentReceipt {
    collection: String,
    id: String,
    revision: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum PluginDocumentCommitResult {
    Conflict {
        index: usize,
    },
    Applied {
        documents: Vec<PluginDocumentReceipt>,
        /// Newest stamp of the events synced documents became; the caller's
        /// clock follows it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stamp: Option<Hlc>,
    },
}

pub fn plugin_docs_apply_inner(
    conn: &mut Connection,
    plugin_id: &str,
    changes: Vec<PluginDocumentMutation>,
) -> Result<PluginDocumentCommitResult, CommandError> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let result = plugin_docs_apply_in_transaction(&tx, plugin_id, changes)?;
    if matches!(result, PluginDocumentCommitResult::Applied { .. }) {
        tx.commit()?;
    }
    Ok(result)
}

/// The caller owns commit/rollback. A conflict must never commit preceding work.
pub fn plugin_docs_apply_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    plugin_id: &str,
    changes: Vec<PluginDocumentMutation>,
) -> Result<PluginDocumentCommitResult, CommandError> {
    validate_key(plugin_id, 128)?;
    if changes.is_empty() || changes.len() > 100 {
        return Err(invalid("Expected 1..100 document changes"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut bytes = 0;
    for change in &changes {
        validate_collection(&change.collection)?;
        validate_key(&change.id, 1024)?;
        if !seen.insert((&change.collection, &change.id)) {
            return Err(invalid("Duplicate document change"));
        }
        if let Some(revision) = &change.expected_revision {
            if revision.len() != 32 || !revision.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err(invalid("Invalid expected document revision"));
            }
        }
        if let PluginDocumentOperation::Put {
            json,
            book_id,
            anchor,
        } = &change.operation
        {
            if json.len() > PAGE_BYTES {
                return Err(CommandError::new(
                    "plugin/quota-exceeded",
                    "Document exceeds 4 MiB",
                ));
            }
            bytes += json.len();
            if bytes > BATCH_BYTES {
                return Err(CommandError::new(
                    "plugin/quota-exceeded",
                    "Document batch exceeds 8 MiB",
                ));
            }
            serde_json::from_str::<Value>(json).map_err(|_| invalid("Invalid document JSON"))?;
            if let Some(book_id) = book_id {
                validate_key(book_id, 1024)?;
            }
            if let Some(anchor) = anchor {
                validate_key(anchor, 16384)?;
            }
        }
    }
    let revision_of = |collection: &str, id: &str| -> Result<Option<String>, CommandError> {
        let table = plugin_docs_sync::table_of(tx, plugin_id, collection)?;
        Ok(tx
            .query_row(
                &format!(
                    "SELECT revision FROM {table} WHERE plugin_id=?1 AND collection=?2 AND id=?3"
                ),
                params![plugin_id, collection, id],
                |row| row.get(0),
            )
            .optional()?)
    };
    for (index, change) in changes.iter().enumerate() {
        let revision = revision_of(&change.collection, &change.id)?;
        if revision != change.expected_revision {
            return Ok(PluginDocumentCommitResult::Conflict { index });
        }
    }
    let targets: Vec<_> = changes
        .iter()
        .map(|change| (change.collection.clone(), change.id.clone()))
        .collect();
    let mut synced = Vec::new();
    for change in changes {
        let PluginDocumentMutation {
            collection,
            id,
            operation,
            ..
        } = change;
        let write = match operation {
            PluginDocumentOperation::Put {
                json,
                book_id,
                anchor,
            } => SyncedWrite::Put {
                json,
                book_id,
                anchor,
                at: None,
            },
            PluginDocumentOperation::Delete => SyncedWrite::Remove,
            PluginDocumentOperation::Check => continue,
        };
        if plugin_docs_sync::is_synced(tx, plugin_id, &collection)? {
            synced.push(SyncedChange {
                collection,
                id,
                write,
            });
            continue;
        }
        match write {
            SyncedWrite::Put {
                json,
                book_id,
                anchor,
                ..
            } => plugin_docs_put_inner(tx, plugin_id, &collection, &id, &json, book_id, anchor)?,
            SyncedWrite::Remove => plugin_docs_delete_inner(tx, plugin_id, &collection, &id)?,
        }
    }
    let stamp = if synced.is_empty() {
        None
    } else {
        plugin_docs_sync::commit(tx, plugin_id, synced)?
    };
    let mut documents = Vec::with_capacity(targets.len());
    for (collection, id) in targets {
        let revision = revision_of(&collection, &id)?;
        documents.push(PluginDocumentReceipt {
            collection,
            id,
            revision,
        });
    }
    Ok(PluginDocumentCommitResult::Applied { documents, stamp })
}

#[cfg(test)]
#[path = "plugin_document_operations_tests.rs"]
mod tests;
