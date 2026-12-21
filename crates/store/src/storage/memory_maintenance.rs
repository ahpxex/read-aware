//! Internal background plans use the same row/event revisions as user feedback.
use super::{
    events::commit_events_in_transaction,
    memory_mutations::{read_snapshot, MemorySnapshot},
    EventRow,
};
use crate::error::CommandError;
use rusqlite::{Connection, TransactionBehavior};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[cfg(test)]
#[path = "memory_maintenance_tests.rs"]
mod tests;

#[derive(Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryCondition {
    pub memory_id: String,
    pub revision: String,
}

fn invalid() -> CommandError {
    CommandError::new("memory/invalid-input", "Invalid memory maintenance plan")
}
fn conflict() -> CommandError {
    CommandError::new("memory/conflict", "Memory maintenance read set changed")
}

/// One page of the active memory set, in id order after `after`. Background
/// maintenance reads the whole store this way: a page holds at most `limit`
/// rows and stops early at its byte budget (always with at least one row), so
/// no store is too large to read, and `nextAfter` resumes at the next id.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemorySnapshotPageQuery {
    pub after: Option<String>,
    pub scopes: Option<Vec<String>>,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshotPage {
    pub items: Vec<MemorySnapshot>,
    pub next_after: Option<String>,
}

const SNAPSHOT_PAGE_ROWS: usize = 500;
const SNAPSHOT_PAGE_MAX_ROWS: usize = 1000;
const SNAPSHOT_PAGE_BYTES: usize = 4 * 1024 * 1024;

pub fn snapshot_page_inner(
    conn: &mut Connection,
    query: MemorySnapshotPageQuery,
) -> Result<MemorySnapshotPage, CommandError> {
    let limit = query.limit.unwrap_or(SNAPSHOT_PAGE_ROWS);
    if limit == 0
        || limit > SNAPSHOT_PAGE_MAX_ROWS
        || query
            .after
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 1024)
        || query
            .scopes
            .as_ref()
            .is_some_and(|scopes| scopes.is_empty() || scopes.len() > 64)
    {
        return Err(invalid());
    }
    let scopes = query
        .scopes
        .map(|scopes| serde_json::to_string(&scopes))
        .transpose()
        .map_err(|error| CommandError::internal(error.to_string()))?;
    let tx = conn.transaction()?;
    let ids = {
        let mut stmt = tx.prepare(
            "SELECT id FROM memories WHERE status='active'
               AND (?1 IS NULL OR id > ?1)
               AND (?2 IS NULL OR scope IN (SELECT value FROM json_each(?2)))
             ORDER BY id LIMIT ?3",
        )?;
        let ids = stmt
            .query_map(
                rusqlite::params![query.after, scopes, (limit + 1) as i64],
                |row| row.get::<_, String>(0),
            )?
            .collect::<Result<Vec<_>, _>>()?;
        ids
    };
    let mut items = Vec::new();
    let mut bytes = 0usize;
    let mut more = ids.len() > limit;
    for id in ids.iter().take(limit) {
        let snapshot = read_snapshot(&tx, id)?.ok_or_else(conflict)?;
        let size = serde_json::to_vec(&snapshot)?.len();
        if !items.is_empty() && bytes + size > SNAPSHOT_PAGE_BYTES {
            more = true;
            break;
        }
        bytes += size;
        items.push(snapshot);
    }
    tx.commit()?;
    let next_after = more
        .then(|| items.last().map(|snapshot| snapshot.memory.id.clone()))
        .flatten();
    Ok(MemorySnapshotPage { items, next_after })
}

/// Revisions for one ranked page of a scoped memory query (the same order and
/// page as `memories_page`), for work that reads a bounded top slice.
pub fn snapshots_query_inner(
    conn: &mut Connection,
    query: serde_json::Value,
) -> Result<Vec<MemorySnapshot>, CommandError> {
    let tx = conn.transaction()?;
    let ids = super::memory_page::memory_page_read(&tx, &query)?
        .items
        .into_iter()
        .map(|memory| memory.id)
        .collect::<Vec<_>>();
    let snapshots = ids
        .iter()
        .map(|id| read_snapshot(&tx, id)?.ok_or_else(conflict))
        .collect::<Result<Vec<_>, _>>()?;
    tx.commit()?;
    Ok(snapshots)
}

pub fn commit_inner(
    conn: &mut Connection,
    conditions: &[MemoryCondition],
    events: &[EventRow],
) -> Result<Vec<MemorySnapshot>, CommandError> {
    if conditions.is_empty()
        || events.is_empty()
        || events.len() > conditions.len().saturating_mul(4)
    {
        return Err(invalid());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut ids = HashSet::new();
    for condition in conditions {
        if !ids.insert(condition.memory_id.as_str()) {
            return Err(invalid());
        }
        let snapshot = read_snapshot(&tx, &condition.memory_id)?.ok_or_else(conflict)?;
        if snapshot.revision != condition.revision {
            return Err(conflict());
        }
    }
    let mut event_ids = HashSet::new();
    for (index, event) in events.iter().enumerate() {
        let p = event.payload.as_object().ok_or_else(invalid)?;
        let id = p
            .get("memoryId")
            .and_then(|value| value.as_str())
            .ok_or_else(invalid)?;
        if !ids.contains(id)
            || event.origin.as_deref() != Some("agent")
            || event.aggregate_type.as_deref() != Some("memory")
            || event.aggregate_id.as_deref() != Some(id)
            || event.id.is_empty()
            || !event_ids.insert(&event.id)
        {
            return Err(invalid());
        }
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM domain_events WHERE id=?1)",
            [&event.id],
            |row| row.get(0),
        )?;
        if exists {
            return Err(invalid());
        }
        let current = read_snapshot(&tx, id)?.ok_or_else(conflict)?.memory;
        match event.event_type.as_str() {
            "memory.forgotten"
                if p.len() == 2
                    && p.get("reason").and_then(|v| v.as_str()) == Some("decay")
                    && !current.pinned => {}
            "memory.superseded" if p.len() == 2 && !current.pinned => {
                let winner = p
                    .get("bySupersedingId")
                    .and_then(|v| v.as_str())
                    .ok_or_else(invalid)?;
                if winner == id || !ids.contains(winner) || read_snapshot(&tx, winner)?.is_none() {
                    return Err(invalid());
                }
                let next = events.get(index + 1).ok_or_else(invalid)?;
                if next.event_type != "memory.revised"
                    || next.payload.get("memoryId").and_then(|v| v.as_str()) != Some(winner)
                    || next.payload.get("evidenceCount").is_none()
                {
                    return Err(invalid());
                }
            }
            "memory.revised" => {
                if let Some(scope) = p.get("scope").and_then(|v| v.as_str()) {
                    if p.len() != 2
                        || !matches!(scope, "user" | "global")
                        || !current.scope.starts_with("book:")
                        || current.evidence_count < 3
                    {
                        return Err(invalid());
                    }
                } else {
                    let importance = p
                        .get("importance")
                        .and_then(|v| v.as_f64())
                        .ok_or_else(invalid)?;
                    if !importance.is_finite() || !(0.0..=1.0).contains(&importance) {
                        return Err(invalid());
                    }
                    if let Some(evidence) = p.get("evidenceCount") {
                        let next_evidence =
                            current.evidence_count.checked_add(1).ok_or_else(invalid)?;
                        if p.len() != 3
                            || evidence.as_i64() != Some(next_evidence)
                            || ![0.1_f64, 0.15].iter().any(|delta| {
                                (importance - (current.importance + delta).min(1.0)).abs() < 1e-12
                            })
                        {
                            return Err(invalid());
                        }
                    } else if p.len() != 2 || current.pinned || importance >= current.importance {
                        return Err(invalid());
                    }
                }
            }
            _ => return Err(invalid()),
        }
        let report = commit_events_in_transaction(&tx, std::slice::from_ref(event))?;
        if report.appended != 1 || report.applied != 1 {
            return Err(CommandError::internal(
                "Incomplete memory maintenance commit",
            ));
        }
    }
    // Only acknowledge records this plan actually read. Newly inserted rows must
    // remain visible as a change to the next maintenance pass.
    let committed = conditions
        .iter()
        .map(|condition| read_snapshot(&tx, &condition.memory_id))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .flatten()
        .collect();
    tx.commit()?;
    Ok(committed)
}
