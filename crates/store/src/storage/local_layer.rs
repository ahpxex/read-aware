//! This device's local layer on projection rows, kept across every replay.
//!
//! A projection row is the log's facts plus, on a few tables, state no event
//! describes: `apply::DIFF_SPECS` names it per table — the local columns
//! (the chat's rendered parts, display order and failure codes, a thread's
//! activity time) and the local-only rows (the chat's failed-turn stubs).
//! A replay rebuilds the rows from the log alone, so every path that replaces
//! the projections — a rebuild or verify (`replay_into`), a merge or a boot
//! replayed from a checkpoint or from empty (`replay_projections`), a
//! bootstrap from a published checkpoint, a full restore — runs through
//! [`replacing_projections`], which holds the layer before the replacement
//! and puts it back on the rows the replay produced:
//!
//! - a row the log still has takes back this device's local columns (for
//!   `later_local_columns`, the later of this device's value and the replayed
//!   one); a row the log removed loses them with it;
//! - local-only rows the replacement brought (a checkpoint's, possibly
//!   another device's) are dropped, and this device's come back where the
//!   spec's `local_rows_kept_when` holds;
//! - rows the device never had keep what the replacement gave them.
//!
//! The layer is held in `projection_local_layer`, inside the replay's
//! transaction. A replay that settles the projections (they equal the log
//! again) consumes it whole. One that leaves them stale — a bootstrap whose
//! own local writes sort behind the checkpoint, which hides them until the
//! backfill — keeps the part that found no row, and the replay that brings
//! those rows back puts it on them. The layer is driven by `DIFF_SPECS`
//! alone, so a column or table declared local there is kept without further
//! code.
use super::apply::{DiffSpec, DIFF_SPECS};
use crate::error::CommandError;
use rusqlite::{params, Connection, Transaction};

const HELD: &str = "projection_local_layer";

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// One table's local layer: how its rows are named while held.
struct Layer<'a> {
    spec: &'a DiffSpec,
    table: String,
    /// The row's primary key as one value (`json_array` of its columns).
    key: String,
    columns: Vec<String>,
}

impl Layer<'_> {
    fn domain(&self) -> &str {
        self.spec.domain_rows.unwrap_or("1")
    }
}

fn layers(conn: &Connection) -> Result<Vec<Layer<'static>>, CommandError> {
    let mut out = Vec::new();
    for spec in DIFF_SPECS.iter().filter(|spec| spec.has_local_layer()) {
        let table = quoted(spec.table);
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let info = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, i64>(5)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut primary: Vec<_> = info.iter().filter(|(_, pk)| *pk > 0).collect();
        primary.sort_by_key(|(_, pk)| *pk);
        if primary.is_empty() {
            return Err(CommandError::internal(format!(
                "projection table `{}` has no primary key to hold its local layer by",
                spec.table
            )));
        }
        let key = primary
            .iter()
            .map(|(name, _)| format!("{table}.{}", quoted(name)))
            .collect::<Vec<_>>()
            .join(", ");
        out.push(Layer {
            spec,
            key: format!("json_array({key})"),
            table,
            columns: info.into_iter().map(|(name, _)| name).collect(),
        });
    }
    Ok(out)
}

/// Hold the local layer of the projections as they stand. What a previous,
/// unsettled replacement left held stays, unless a row here replaces it.
pub fn hold_local_layer(tx: &Transaction<'_>) -> Result<(), CommandError> {
    for layer in layers(tx)? {
        let Layer {
            spec, table, key, ..
        } = &layer;
        for column in spec.local_columns {
            tx.execute(
                &format!(
                    "INSERT OR REPLACE INTO {HELD} (table_name, kind, row_key, column_name, value)
                     SELECT ?1, 'columns', {key}, ?2, {table}.{} FROM {table} WHERE {}",
                    quoted(column),
                    layer.domain()
                ),
                params![spec.table, column],
            )?;
        }
        if let Some(domain) = spec.domain_rows {
            for column in &layer.columns {
                tx.execute(
                    &format!(
                        "INSERT OR REPLACE INTO {HELD} (table_name, kind, row_key, column_name, value)
                         SELECT ?1, 'row', {key}, ?2, {table}.{} FROM {table} WHERE NOT ({domain})",
                        quoted(column)
                    ),
                    params![spec.table, column],
                )?;
            }
        }
    }
    Ok(())
}

/// Put the held layer back on the projections a replacement produced.
/// `settled`: the projections equal the log again, so what found no row is
/// gone with it; otherwise it stays held for the replay that settles them.
pub fn put_back_local_layer(tx: &Transaction<'_>, settled: bool) -> Result<(), CommandError> {
    for layer in layers(tx)? {
        let Layer {
            spec, table, key, ..
        } = &layer;
        let domain = layer.domain();
        if let Some(domain) = spec.domain_rows {
            // A checkpoint's local-only rows are as old as the checkpoint, or
            // another device's.
            tx.execute(&format!("DELETE FROM {table} WHERE NOT ({domain})"), [])?;
        }
        for column in spec.local_columns {
            let c = quoted(column);
            let held = format!(
                "(SELECT h.value FROM {HELD} h
                   WHERE h.table_name = ?1 AND h.kind = 'columns'
                     AND h.row_key = {key} AND h.column_name = ?2)"
            );
            let value = if spec.later_local_columns.contains(column) {
                format!(
                    "CASE WHEN {table}.{c} IS NULL OR {held} > {table}.{c} THEN {held} ELSE {table}.{c} END"
                )
            } else {
                held.clone()
            };
            tx.execute(
                &format!(
                    "UPDATE {table} SET {c} = {value}
                      WHERE ({domain}) AND EXISTS (SELECT 1 FROM {HELD} h
                        WHERE h.table_name = ?1 AND h.kind = 'columns'
                          AND h.row_key = {key} AND h.column_name = ?2)"
                ),
                params![spec.table, column],
            )?;
        }
        if spec.domain_rows.is_some() {
            let names = layer
                .columns
                .iter()
                .map(|c| quoted(c))
                .collect::<Vec<_>>()
                .join(", ");
            let values = layer
                .columns
                .iter()
                .map(|c| {
                    format!(
                        "(SELECT h.value FROM {HELD} h
                           WHERE h.table_name = ?1 AND h.kind = 'row'
                             AND h.row_key = k.row_key AND h.column_name = {}) AS {}",
                        literal(c),
                        quoted(c)
                    )
                })
                .collect::<Vec<_>>()
                .join(", ");
            tx.execute(
                &format!(
                    "INSERT OR IGNORE INTO {table} ({names})
                     SELECT {names} FROM (
                        SELECT {values} FROM (
                            SELECT DISTINCT row_key FROM {HELD}
                             WHERE table_name = ?1 AND kind = 'row') k) AS kept
                      WHERE {}",
                    spec.local_rows_kept_when.unwrap_or("1")
                ),
                params![spec.table],
            )?;
        }
        if settled {
            tx.execute(
                &format!("DELETE FROM {HELD} WHERE table_name = ?1"),
                params![spec.table],
            )?;
        } else {
            tx.execute(
                &format!(
                    "DELETE FROM {HELD} WHERE table_name = ?1 AND kind = 'columns'
                        AND row_key IN (SELECT {key} FROM {table} WHERE {domain})"
                ),
                params![spec.table],
            )?;
            tx.execute(
                &format!(
                    "DELETE FROM {HELD} WHERE table_name = ?1 AND kind = 'row'
                        AND row_key IN (SELECT {key} FROM {table})"
                ),
                params![spec.table],
            )?;
        }
    }
    Ok(())
}

/// Replace the projections through `replace`, keeping this device's local
/// layer across it. `replace` answers its result and whether the projections
/// it leaves are settled (see [`put_back_local_layer`]).
pub fn replacing_projections<T>(
    tx: &Transaction<'_>,
    replace: impl FnOnce(&Transaction<'_>) -> Result<(T, bool), CommandError>,
) -> Result<T, CommandError> {
    hold_local_layer(tx)?;
    let (out, settled) = replace(tx)?;
    put_back_local_layer(tx, settled)?;
    Ok(out)
}

/// Forget the local-only rows of `table` held for a later replay whose
/// `column` is `value`: a write that sets them anew (a conversation save
/// sets its failed turns) supersedes them.
pub fn forget_held_rows(
    tx: &Transaction<'_>,
    table: &str,
    column: &str,
    value: &str,
) -> Result<(), CommandError> {
    tx.execute(
        &format!(
            "DELETE FROM {HELD} WHERE table_name = ?1 AND kind = 'row' AND row_key IN (
                SELECT row_key FROM {HELD}
                 WHERE table_name = ?1 AND kind = 'row' AND column_name = ?2 AND value = ?3)"
        ),
        params![table, column, value],
    )?;
    Ok(())
}
