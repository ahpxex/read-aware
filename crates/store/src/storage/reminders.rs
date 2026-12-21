//! Reminders: system notifications and alarms the reader set (`reminder.*`
//! events).
//!
//! The payload shape mirrors `packages/core/src/reminders.ts`; this module
//! re-checks it before projecting, so a malformed event can neither commit
//! locally nor land a row no device can deliver. It also owns the occurrence
//! rule — when a schedule rings next, in a given time zone — so the desktop
//! shell's timer, the mobile OS schedules and every list that shows "next at"
//! read one implementation.
//!
//! Weekly schedules are wall-clock times: each device rings at `HH:MM` in its
//! own zone. A time a DST change skips rings at the first instant after the
//! gap; a time it repeats rings once, at the earlier instant.
use crate::error::CommandError;
use jiff::civil::{Date, Time, Weekday};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{json, Value};

pub const TITLE_MAX: usize = 120;
pub const NOTE_MAX: usize = 1000;
const ID_MAX: usize = 128;

fn invalid(detail: &str) -> CommandError {
    CommandError::new(
        "reminders/invalid-input",
        format!("Invalid reminder: {detail}"),
    )
}

/// When a reminder rings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Schedule {
    /// Once, at an absolute instant.
    Once(Timestamp),
    /// Every listed ISO weekday (1 = Monday … 7 = Sunday, sorted, unique) at a
    /// local wall-clock time.
    Weekly { time: Time, weekdays: Vec<i8> },
}

/// An instant in the canonical form both sides store: UTC, millisecond
/// precision — what `Date.prototype.toISOString` writes.
pub fn format_instant(at: Timestamp) -> String {
    at.strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// A wall-clock `HH:MM` (24-hour), as reminders and the reading
/// notifications' time store it; None for any other shape.
pub fn parse_time(value: &str) -> Option<Time> {
    let (hour, minute) = value.split_once(':')?;
    if hour.len() != 2 || minute.len() != 2 {
        return None;
    }
    let hour: i8 = hour.parse().ok()?;
    let minute: i8 = minute.parse().ok()?;
    Time::new(hour, minute, 0, 0).ok()
}

impl Schedule {
    /// The schedule a payload's `schedule` object describes, or invalid-input.
    pub fn parse(raw: &Value) -> Result<Self, CommandError> {
        let object = raw.as_object().ok_or_else(|| invalid("schedule"))?;
        match object.get("kind").and_then(Value::as_str) {
            Some("once") => {
                if object.keys().any(|key| key != "kind" && key != "at") {
                    return Err(invalid("schedule keys"));
                }
                let at = object
                    .get("at")
                    .and_then(Value::as_str)
                    .and_then(|at| at.parse::<Timestamp>().ok())
                    .ok_or_else(|| invalid("schedule.at"))?;
                Ok(Self::Once(at))
            }
            Some("weekly") => {
                if object
                    .keys()
                    .any(|key| !["kind", "time", "weekdays"].contains(&key.as_str()))
                {
                    return Err(invalid("schedule keys"));
                }
                let time = object
                    .get("time")
                    .and_then(Value::as_str)
                    .and_then(parse_time)
                    .ok_or_else(|| invalid("schedule.time"))?;
                let raw_days = object
                    .get("weekdays")
                    .and_then(Value::as_array)
                    .filter(|days| !days.is_empty())
                    .ok_or_else(|| invalid("schedule.weekdays"))?;
                let mut weekdays = Vec::with_capacity(raw_days.len());
                for day in raw_days {
                    let day = day
                        .as_i64()
                        .filter(|day| (1..=7).contains(day))
                        .ok_or_else(|| invalid("schedule.weekdays"))?;
                    weekdays.push(day as i8);
                }
                weekdays.sort_unstable();
                weekdays.dedup();
                Ok(Self::Weekly { time, weekdays })
            }
            _ => Err(invalid("schedule.kind")),
        }
    }

    /// The canonical JSON the projection stores and lists return.
    pub fn to_json(&self) -> Value {
        match self {
            Self::Once(at) => json!({ "kind": "once", "at": format_instant(*at) }),
            Self::Weekly { time, weekdays } => json!({
                "kind": "weekly",
                "time": format!("{:02}:{:02}", time.hour(), time.minute()),
                "weekdays": weekdays,
            }),
        }
    }

    /// The first time it rings strictly after `after`, in zone `tz`; `None`
    /// once a one-off has passed.
    pub fn next_after(&self, after: Timestamp, tz: &TimeZone) -> Option<Timestamp> {
        match self {
            Self::Once(at) => (*at > after).then_some(*at),
            Self::Weekly { time, weekdays } => {
                let start: Date = after.to_zoned(tz.clone()).date();
                // Eight days reach the same weekday a week later, which a
                // time already passed today needs.
                (0..8).find_map(|offset: i64| {
                    let date = start.checked_add(offset.days()).ok()?;
                    let weekday = date.weekday().to_monday_one_offset();
                    if !weekdays.contains(&weekday) {
                        return None;
                    }
                    let at = date
                        .to_datetime(*time)
                        .to_zoned(tz.clone())
                        .ok()?
                        .timestamp();
                    (at > after).then_some(at)
                })
            }
        }
    }

    /// Every time it rings in `(after, until]`, oldest first, at most `limit`.
    pub fn between(
        &self,
        after: Timestamp,
        until: Timestamp,
        tz: &TimeZone,
        limit: usize,
    ) -> Vec<Timestamp> {
        let mut out = Vec::new();
        let mut cursor = after;
        while out.len() < limit {
            match self.next_after(cursor, tz) {
                Some(at) if at <= until => {
                    out.push(at);
                    cursor = at;
                }
                _ => break,
            }
        }
        out
    }

    /// The weekdays as jiff values (for platform schedules keyed by weekday).
    pub fn weekdays(&self) -> Vec<Weekday> {
        match self {
            Self::Once(_) => Vec::new(),
            Self::Weekly { weekdays, .. } => weekdays
                .iter()
                .filter_map(|day| Weekday::from_monday_one_offset(*day).ok())
                .collect(),
        }
    }
}

fn title(payload: &Value) -> Result<String, CommandError> {
    let raw = payload
        .get("title")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("title"))?;
    let title = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() || title.chars().count() > TITLE_MAX {
        return Err(invalid("title"));
    }
    Ok(title)
}

fn note(payload: &Value) -> Result<Option<String>, CommandError> {
    match payload.get("note") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let note = raw.trim();
            if note.is_empty() {
                Ok(None)
            } else if note.chars().count() > NOTE_MAX {
                Err(invalid("note"))
            } else {
                Ok(Some(note.to_owned()))
            }
        }
        Some(_) => Err(invalid("note")),
    }
}

fn alarm(payload: &Value) -> Result<bool, CommandError> {
    match payload.get("alarm") {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(alarm)) => Ok(*alarm),
        Some(_) => Err(invalid("alarm")),
    }
}

fn book_id(payload: &Value) -> Result<Option<String>, CommandError> {
    match payload.get("bookId") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) if !id.trim().is_empty() && id.chars().count() <= ID_MAX => {
            Ok(Some(id.clone()))
        }
        Some(_) => Err(invalid("bookId")),
    }
}

/// The editable fields of a `reminder.created` / `reminder.updated` payload.
struct Fields {
    title: String,
    note: Option<String>,
    schedule: Value,
    alarm: bool,
    book_id: Option<String>,
}

fn fields(payload: &Value) -> Result<Fields, CommandError> {
    let schedule = payload.get("schedule").ok_or_else(|| invalid("schedule"))?;
    Ok(Fields {
        title: title(payload)?,
        note: note(payload)?,
        schedule: Schedule::parse(schedule)?.to_json(),
        alarm: alarm(payload)?,
        book_id: book_id(payload)?,
    })
}

pub fn apply_created(
    tx: &Transaction<'_>,
    id: &str,
    payload: &Value,
    origin: &str,
    at: &str,
) -> Result<(), CommandError> {
    let f = fields(payload)?;
    tx.execute(
        "INSERT INTO reminders
            (id, title, note, schedule_json, alarm, book_id, enabled, origin, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, (SELECT id FROM books WHERE id = ?6), 1, ?7, ?8, ?8)
         ON CONFLICT(id) DO UPDATE SET
            title = excluded.title, note = excluded.note,
            schedule_json = excluded.schedule_json, alarm = excluded.alarm,
            book_id = excluded.book_id, updated_at = excluded.updated_at",
        params![
            id,
            f.title,
            f.note,
            serde_json::to_string(&f.schedule)?,
            f.alarm,
            f.book_id,
            origin,
            at
        ],
    )?;
    Ok(())
}

/// Replaces the editable fields. An update for a reminder this log never
/// created (or already removed) changes nothing: removal wins.
pub fn apply_updated(
    tx: &Transaction<'_>,
    id: &str,
    payload: &Value,
    at: &str,
) -> Result<(), CommandError> {
    let f = fields(payload)?;
    tx.execute(
        "UPDATE reminders SET title = ?2, note = ?3, schedule_json = ?4, alarm = ?5,
            book_id = (SELECT id FROM books WHERE id = ?6), updated_at = ?7
         WHERE id = ?1",
        params![
            id,
            f.title,
            f.note,
            serde_json::to_string(&f.schedule)?,
            f.alarm,
            f.book_id,
            at
        ],
    )?;
    Ok(())
}

pub fn apply_enabled_set(
    tx: &Transaction<'_>,
    id: &str,
    payload: &Value,
    at: &str,
) -> Result<(), CommandError> {
    let enabled = payload
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid("enabled"))?;
    tx.execute(
        "UPDATE reminders SET enabled = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, enabled, at],
    )?;
    Ok(())
}

/// One projected reminder — what `reminders_list` returns (camelCase serde),
/// the `Reminder` read model in packages/core.
#[derive(Debug, Clone, Serialize, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReminderRow {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub schedule: Value,
    pub alarm: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub book_id: Option<String>,
    pub enabled: bool,
    pub origin: String,
    pub created_at: String,
    pub updated_at: String,
    /// The next time it rings in the zone the list was computed for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_at: Option<String>,
}

impl ReminderRow {
    /// The parsed schedule. Rows only hold schedules `Schedule::parse`
    /// accepted, so a failure here is a corrupted projection.
    pub fn parsed_schedule(&self) -> Result<Schedule, CommandError> {
        Schedule::parse(&self.schedule)
    }
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReminderRow> {
    let schedule: String = row.get("schedule_json")?;
    Ok(ReminderRow {
        id: row.get("id")?,
        title: row.get("title")?,
        note: row.get("note")?,
        schedule: serde_json::from_str(&schedule).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
        alarm: row.get("alarm")?,
        book_id: row.get("book_id")?,
        enabled: row.get("enabled")?,
        origin: row.get("origin")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        next_at: None,
    })
}

/// Every reminder, oldest first, each with its next occurrence after `now`
/// in `tz` (none when disabled or a past one-off).
pub fn reminders_list_inner(
    conn: &Connection,
    now: Timestamp,
    tz: &TimeZone,
) -> Result<Vec<ReminderRow>, CommandError> {
    let mut stmt = conn.prepare("SELECT * FROM reminders ORDER BY created_at, id")?;
    let rows = stmt
        .query_map([], read_row)?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(|mut row| {
            if row.enabled {
                row.next_at = row
                    .parsed_schedule()?
                    .next_after(now, tz)
                    .map(format_instant);
            }
            Ok(row)
        })
        .collect()
}

/// One reminder by id, without `nextAt`.
pub fn reminder_get_inner(
    conn: &Connection,
    id: &str,
) -> Result<Option<ReminderRow>, CommandError> {
    Ok(conn
        .query_row(
            "SELECT * FROM reminders WHERE id = ?1",
            params![id],
            read_row,
        )
        .optional()?)
}

/// One occurrence of a reminder: which one, and when it rings.
#[derive(Debug, Clone, PartialEq)]
pub struct Occurrence {
    pub reminder: ReminderRow,
    pub at: Timestamp,
}

/// Every enabled reminder's occurrences in `(after, until]`, in time order,
/// at most `per_reminder` each.
pub fn occurrences_between(
    conn: &Connection,
    after: Timestamp,
    until: Timestamp,
    tz: &TimeZone,
    per_reminder: usize,
) -> Result<Vec<Occurrence>, CommandError> {
    let mut out = Vec::new();
    for reminder in reminders_list_inner(conn, after, tz)? {
        if !reminder.enabled {
            continue;
        }
        let schedule = reminder.parsed_schedule()?;
        for at in schedule.between(after, until, tz, per_reminder) {
            out.push(Occurrence {
                reminder: reminder.clone(),
                at,
            });
        }
    }
    out.sort_by(|a, b| {
        a.at.cmp(&b.at)
            .then_with(|| a.reminder.id.cmp(&b.reminder.id))
    });
    Ok(out)
}

#[cfg(test)]
#[path = "reminders_tests.rs"]
mod tests;
