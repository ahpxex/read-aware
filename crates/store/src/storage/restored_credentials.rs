//! Durable credential publication (the table/API retain their restore-era names).
//! Local credential writes and restores share this queue. Event append/apply and obligation removal share
//! one transaction; a failed/lost response is safely retried from pending slots.
use super::{credential_crypto as crypto, local_event_guard, EventRow};
use crate::error::CommandError;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

fn valid(slot: &str) -> bool {
    slot.starts_with("ai-api-key") && slot.len() <= 4096 && !slot.contains('\0')
}
fn invalid() -> CommandError {
    CommandError::new(
        "backup/incomplete",
        "invalid restored credential publication",
    )
}
/// What led to the write, as the app stamped it: a root and the branches from it.
fn validate_source(source: &Value) -> Result<(), CommandError> {
    let text = |value: &Value, max: usize| {
        value.as_str().is_some_and(|s| {
            !s.is_empty() && s.encode_utf16().count() <= max && !s.chars().any(char::is_control)
        })
    };
    let object = source.as_object().ok_or_else(invalid)?;
    let paths = source["paths"].as_array().ok_or_else(invalid)?;
    if object
        .keys()
        .any(|key| !["version", "root", "paths"].contains(&key.as_str()))
        || source["version"] != 1
        || !text(&source["root"], 128)
        || paths.is_empty()
        || paths.len() > 32
        || source.to_string().len() > 1024 * 1024
    {
        return Err(invalid());
    }
    let mut roots = std::collections::HashSet::new();
    for path in paths {
        let object = path.as_object().ok_or_else(invalid)?;
        let steps = path["steps"].as_array().ok_or_else(invalid)?;
        let root = path["root"]
            .as_str()
            .filter(|_| text(&path["root"], 128))
            .ok_or_else(invalid)?;
        if object
            .keys()
            .any(|key| !["root", "steps"].contains(&key.as_str()))
            || !roots.insert(root)
            || steps.len() > 32
            || steps.iter().any(|step| !text(step, 512))
        {
            return Err(invalid());
        }
    }
    Ok(())
}
pub fn enqueue(tx: &Transaction<'_>, slot: &str) -> Result<(), CommandError> {
    enqueue_with_source(tx, slot, None)
}
pub fn enqueue_with_source(
    tx: &Transaction<'_>,
    slot: &str,
    source: Option<&Value>,
) -> Result<(), CommandError> {
    if let Some(source) = source {
        validate_source(source)?;
    }
    if !valid(slot) {
        return Err(invalid());
    }
    tx.execute("INSERT INTO restored_credential_publications(slot,created_at,source_json) VALUES (?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?2) ON CONFLICT(slot) DO UPDATE SET source_json=excluded.source_json", rusqlite::params![slot, source.map(Value::to_string)])?;
    Ok(())
}
pub fn contains(conn: &Connection, slot: &str) -> Result<bool, CommandError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM restored_credential_publications WHERE slot=?1)",
        [slot],
        |row| row.get(0),
    )?)
}
pub fn pending(conn: &Connection) -> Result<Vec<String>, CommandError> {
    let mut query =
        conn.prepare("SELECT slot FROM restored_credential_publications ORDER BY slot LIMIT 100")?;
    let rows = query
        .query_map([], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
pub fn enqueue_current(conn: &mut Connection, only_unpublished: bool) -> Result<(), CommandError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let slots = {
        let mut query = tx.prepare("SELECT substr(key,19) FROM app_kv WHERE substr(key,1,18)='read-aware-secret:' AND substr(key,19,10)='ai-api-key' AND (?1=0 OR NOT EXISTS (SELECT 1 FROM synced_preferences p WHERE p.key='secret:'||substr(app_kv.key,19)))")?;
        let rows = query
            .query_map([only_unpublished], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    for slot in slots {
        if !contains(&tx, &slot)? {
            enqueue(&tx, &slot)?;
        }
    }
    tx.commit()?;
    Ok(())
}
#[derive(Debug, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicationReport {
    pub events: Vec<EventRow>,
    pub sources: BTreeMap<String, Value>,
    pub awaiting_connection: bool,
}
pub fn publish(
    conn: &mut Connection,
    root: &Path,
    mut events: Vec<EventRow>,
) -> Result<PublicationReport, CommandError> {
    if events.len() > 100 {
        return Err(invalid());
    }
    let mut slots = BTreeSet::new();
    for event in &events {
        let key = event
            .payload
            .get("key")
            .and_then(Value::as_str)
            .ok_or_else(invalid)?;
        let slot = key
            .strip_prefix("secret:")
            .filter(|slot| valid(slot))
            .ok_or_else(invalid)?;
        if event.event_type != "preference.changed"
            || event.origin.as_deref() != Some("system")
            || event.aggregate_type.as_deref() != Some("preference")
            || event.aggregate_id.as_deref() != Some(key)
            || !slots.insert(slot.to_owned())
        {
            return Err(invalid());
        }
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let Some(master) = crypto::master(&tx, root)? else {
        return Ok(PublicationReport {
            events: vec![],
            sources: BTreeMap::new(),
            awaiting_connection: true,
        });
    };
    let mut published = Vec::new();
    let mut sources = BTreeMap::new();
    let mut payload_bytes = 0usize;
    for event in &mut events {
        // Validated above: aggregate_id is the `secret:<slot>` key.
        let key = event.aggregate_id.clone().ok_or_else(invalid)?;
        let slot = key.strip_prefix("secret:").ok_or_else(invalid)?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM restored_credential_publications WHERE slot=?1)",
            [slot],
            |row| row.get(0),
        )?;
        if !exists {
            continue;
        } // Another drain already committed this slot.
        local_event_guard::validate_new_event(&tx, event).map_err(|error| {
            match error.code.as_str() {
                crate::error::CODE_EVENT_HLC_CONFLICT => CommandError::new(
                    "backup/changed",
                    "credential publication clock must follow the current log and checkpoint",
                ),
                "memory/invalid-input" => invalid(),
                _ => error,
            }
        })?;
        let source_json: Option<String> = tx.query_row(
            "SELECT source_json FROM restored_credential_publications WHERE slot=?1",
            [slot],
            |row| row.get(0),
        )?;
        let source = source_json
            .map(|raw| serde_json::from_str::<Value>(&raw).map_err(|_| invalid()))
            .transpose()?;
        if let Some(value) = &source {
            validate_source(value)?;
        }
        let local = crypto::local(&tx, root, slot)?;
        let size = local.as_ref().map_or(0, |value| value.len())
            + source.as_ref().map_or(0, |value| value.to_string().len());
        // Bound source metadata together with the returned ciphertext batch.
        // One oversized-but-valid value runs alone; remaining markers stay for
        // the next host iteration instead of being skipped or acknowledged.
        if !published.is_empty() && payload_bytes + size > 16 * 1024 * 1024 {
            break;
        }
        payload_bytes += size;
        let value = match local {
            Some(value) if !value.is_empty() => {
                serde_json::json!({"sealed":crypto::seal(&master, slot, &value)?})
            }
            _ => Value::Null,
        };
        // Never accept caller-provided secret contents. Read the latest durable
        // local value and current master key under the same native DB mutex.
        event.payload = serde_json::json!({"key":key,"value":value});
        super::commit_events_in_transaction(&tx, std::slice::from_ref(event))?;
        tx.execute(
            "DELETE FROM restored_credential_publications WHERE slot=?1",
            [slot],
        )?;
        if let Some(source) = source {
            sources.insert(event.id.clone(), source);
        }
        published.push(event.clone());
    }
    tx.commit()?;
    Ok(PublicationReport {
        events: published,
        sources,
        awaiting_connection: false,
    })
}
#[cfg(test)]
#[path = "restored_credentials_tests.rs"]
mod tests;
