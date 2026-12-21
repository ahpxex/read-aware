//! How this device delivers reminders — the pure model the desktop shell's
//! delivery worker runs (reminders.rs owns the synced data and the occurrence
//! rule; this owns what one device does with it). OS side effects stay in the
//! desktop app.
//!
//! Two delivery modes:
//! - **Swept** (desktop): the shell is the clock. A sweep delivers every
//!   occurrence since the last delivery; one that is already older than
//!   [`GRACE`] (the app was not running, or the machine slept) is recorded as
//!   missed instead of ringing late.
//! - **Scheduled** (mobile): the OS is the clock. The shell hands it a plan of
//!   requests and re-plans only when that plan changes.
//!
//! The delivery record (`DELIVERY_KEY` in app_kv) is device-local: it never
//! becomes an event, and a rebuild never clears it.
use crate::error::CommandError;
use crate::reading_notifications::Notice;
use crate::storage::reminders::{format_instant, ReminderRow, Schedule};
use crate::storage::{get_kv_inner, occurrences_between, reminders_list_inner};
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp};
use rusqlite::Connection;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const DELIVERY_KEY: &str = "device:reminders-delivery";
/// How late an occurrence may still ring as if on time.
pub const GRACE: SignedDuration = SignedDuration::from_mins(10);
/// How far back a sweep looks for missed occurrences.
pub const LOOKBACK: SignedDuration = SignedDuration::from_hours(7 * 24);
/// Missed occurrences kept for the reader to review.
pub const MISSED_MAX: usize = 50;
/// How many occurrences of one reminder a single sweep handles.
const PER_REMINDER: usize = 64;

/// One occurrence that rang (or should have) on this device.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeliveredOccurrence {
    pub reminder_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_id: Option<String>,
    /// When it was due (canonical instant).
    pub at: String,
}

/// A snoozed alarm: rings once more at `at`, on this device only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snooze {
    pub reminder_id: String,
    pub at: String,
}

/// The device-local delivery record.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DeliveryState {
    /// Every occurrence up to here was delivered or recorded as missed.
    /// None: this device has never swept, so nothing before now counts.
    pub swept_at: Option<String>,
    /// Missed occurrences, oldest first, at most [`MISSED_MAX`].
    pub missed: Vec<DeliveredOccurrence>,
    pub snoozes: Vec<Snooze>,
    /// The fingerprint of the plan the OS last accepted (scheduled mode).
    pub os_plan: Option<String>,
    /// Reading notifications' own record (reading_notifications.rs).
    pub reading: crate::reading_notifications::ReadingState,
}

impl DeliveryState {
    pub fn read(conn: &Connection) -> Result<Self, CommandError> {
        let Some(json) = get_kv_inner(conn, DELIVERY_KEY)? else {
            return Ok(Self::default());
        };
        // A record this build cannot read is device-local bookkeeping, not
        // data: start over rather than refuse to deliver.
        Ok(serde_json::from_str(&json).unwrap_or_else(|error| {
            log::warn!("reminder delivery record unreadable, starting over: {error}");
            Self::default()
        }))
    }

    pub fn write(&self, conn: &Connection) -> Result<(), CommandError> {
        conn.execute(
            "INSERT INTO app_kv (key, value_json, updated_at)
             VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
                updated_at = excluded.updated_at
             WHERE app_kv.value_json IS NOT excluded.value_json",
            rusqlite::params![DELIVERY_KEY, serde_json::to_string(self)?],
        )?;
        Ok(())
    }

    fn swept(&self) -> Option<Timestamp> {
        self.swept_at.as_deref().and_then(|at| at.parse().ok())
    }
}

/// What one sweep found.
#[derive(Debug, Default, PartialEq)]
pub struct Sweep {
    /// Ring now, oldest first: each with its reminder, so alarms ring as alarms.
    pub due: Vec<(ReminderRow, Timestamp)>,
    /// Newly missed, oldest first (already added to the state).
    pub missed: Vec<DeliveredOccurrence>,
    /// When the next occurrence (or snooze) is due, if any.
    pub next_at: Option<Timestamp>,
    /// The state changed and must be written.
    pub changed: bool,
}

fn parse_instant(value: &str) -> Option<Timestamp> {
    value.parse().ok()
}

fn occurrence(row: &ReminderRow, at: Timestamp) -> DeliveredOccurrence {
    DeliveredOccurrence {
        reminder_id: row.id.clone(),
        title: row.title.clone(),
        book_id: row.book_id.clone(),
        at: format_instant(at),
    }
}

/// Sweep up to `now`: what rings, what was missed, when to look again.
///
/// An occurrence counts only after its reminder's last edit (`updatedAt`), so
/// a reminder created or re-timed now never rings for a moment it did not yet
/// describe. `receive` false (this device does not take reminders) moves the
/// sweep past everything due without ringing or recording it.
pub fn sweep(
    conn: &Connection,
    state: &mut DeliveryState,
    now: Timestamp,
    tz: &TimeZone,
    receive: bool,
) -> Result<Sweep, CommandError> {
    let mut out = Sweep::default();
    let Some(swept) = state.swept() else {
        state.swept_at = Some(format_instant(now));
        out.changed = true;
        out.next_at = next_after(conn, state, now, tz)?;
        return Ok(out);
    };
    let from = swept.max(now - LOOKBACK);
    let late = now - GRACE;
    if from < now {
        let rows = reminders_list_inner(conn, now, tz)?;
        let mut handled = false;
        for occurrence_at in occurrences_between(conn, from, now, tz, PER_REMINDER)? {
            let row = &occurrence_at.reminder;
            let edited = parse_instant(&row.updated_at).unwrap_or(Timestamp::MIN);
            if occurrence_at.at <= edited {
                continue;
            }
            handled = true;
            if !receive {
                continue;
            }
            if occurrence_at.at < late {
                out.missed.push(occurrence(row, occurrence_at.at));
            } else {
                out.due.push((row.clone(), occurrence_at.at));
            }
        }
        // Snoozes ring once, here only; a snooze for a reminder since removed
        // or disabled is dropped.
        let mut kept = Vec::new();
        let before = state.snoozes.len();
        for snooze in std::mem::take(&mut state.snoozes) {
            let Some(at) = parse_instant(&snooze.at) else {
                continue;
            };
            let row = rows
                .iter()
                .find(|row| row.id == snooze.reminder_id && row.enabled);
            match row {
                Some(row) if at <= now => {
                    handled = true;
                    if receive {
                        out.due.push((row.clone(), at));
                    }
                }
                Some(_) => kept.push(snooze),
                None => {}
            }
        }
        if kept.len() != before {
            out.changed = true;
        }
        state.snoozes = kept;
        out.due.sort_by_key(|due| due.1);
        if !out.missed.is_empty() {
            state.missed.extend(out.missed.iter().cloned());
            let overflow = state.missed.len().saturating_sub(MISSED_MAX);
            state.missed.drain(..overflow);
        }
        // The record moves only when an occurrence was handled (rung, missed
        // or, on a device that does not take reminders, passed over): a quiet
        // sweep writes nothing, and the next one covers the same window.
        if handled {
            state.swept_at = Some(format_instant(now));
            out.changed = true;
        }
    }
    out.next_at = next_after(conn, state, now, tz)?;
    Ok(out)
}

/// The next time anything rings on this device after `now`.
fn next_after(
    conn: &Connection,
    state: &DeliveryState,
    now: Timestamp,
    tz: &TimeZone,
) -> Result<Option<Timestamp>, CommandError> {
    let reminders = reminders_list_inner(conn, now, tz)?
        .into_iter()
        .filter_map(|row| row.next_at.as_deref().and_then(parse_instant));
    let snoozes = state.snoozes.iter().filter_map(|s| parse_instant(&s.at));
    Ok(reminders.chain(snoozes).filter(|at| *at > now).min())
}

/// Ring this alarm once more at `at` (device-local).
pub fn snooze(state: &mut DeliveryState, reminder_id: &str, at: Timestamp) {
    state.snoozes.retain(|s| s.reminder_id != reminder_id);
    state.snoozes.push(Snooze {
        reminder_id: reminder_id.to_owned(),
        at: format_instant(at),
    });
}

// ── Scheduled mode (mobile) ─────────────────────────────────────────────────

/// When an OS request fires.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Trigger {
    /// Once, at an instant.
    At(Timestamp),
    /// Repeats at a local wall-clock time: every day (`weekday` None) or one
    /// ISO weekday (1 = Monday … 7 = Sunday).
    Repeating {
        weekday: Option<i8>,
        hour: i8,
        minute: i8,
    },
}

/// One request handed to the OS scheduler.
#[derive(Debug, Clone, PartialEq)]
pub struct OsRequest {
    /// Stable per (reminder, slot), so a re-plan replaces rather than adds.
    pub id: i32,
    pub reminder_id: String,
    pub title: String,
    pub body: Option<String>,
    pub book_id: Option<String>,
    pub alarm: bool,
    pub trigger: Trigger,
}

/// An ISO weekday (1 = Monday … 7 = Sunday) in the Sunday-first numbering
/// the mobile OS schedulers use (1 = Sunday … 7 = Saturday).
pub fn sunday_first_weekday(iso: i8) -> u8 {
    (iso % 7 + 1) as u8
}

/// Notification ids are positive i32s split in three ranges, so neither a
/// plugin's notification nor a reading notification ever replaces a pending
/// reminder, and each re-plan withdraws only its own: reminders below
/// [`READING_NOTIFICATION_BIT`], reading notifications with it set, plugin
/// notifications with this bit set.
const PLUGIN_NOTIFICATION_BIT: u32 = 0x4000_0000;
const READING_NOTIFICATION_BIT: u32 = 0x2000_0000;

fn digest_id(key: &str) -> u32 {
    let digest = Sha256::digest(key.as_bytes());
    u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]])
}

/// A positive i32 derived from the reminder id and its slot.
pub fn request_id(reminder_id: &str, slot: &str) -> i32 {
    let value = digest_id(&format!("{reminder_id}/{slot}")) & (READING_NOTIFICATION_BIT - 1);
    // 0 is a valid id, but keep clear of it: some platforms treat it as unset.
    value.max(1) as i32
}

/// Whether a pending OS request is one of the reminders' (not a reading
/// notification or a plugin's).
pub fn is_reminder_request_id(id: i32) -> bool {
    id > 0 && (id as u32) < READING_NOTIFICATION_BIT
}

/// The id of a reading notification: one per kind and day, so a re-plan
/// replaces it rather than adding another.
pub fn reading_request_id(notice: &Notice) -> i32 {
    let value = digest_id(&format!("reading:{}/{}", notice.kind.as_str(), notice.date))
        & (READING_NOTIFICATION_BIT - 1);
    (value | READING_NOTIFICATION_BIT) as i32
}

/// Whether a pending OS request is a reading notification.
pub fn is_reading_request_id(id: i32) -> bool {
    id > 0
        && (id as u32) & (PLUGIN_NOTIFICATION_BIT | READING_NOTIFICATION_BIT)
            == READING_NOTIFICATION_BIT
}

/// The id of one notification a plugin posts, in the plugin range.
pub fn plugin_notification_id(plugin_id: &str, nonce: &str) -> i32 {
    let value = digest_id(&format!("plugin:{plugin_id}/{nonce}")) & (PLUGIN_NOTIFICATION_BIT - 1);
    (value | PLUGIN_NOTIFICATION_BIT) as i32
}

/// Everything this device should have scheduled with the OS, soonest first
/// within `limit` requests (iOS keeps at most 64 pending notifications).
///
/// A daily schedule is one repeating request; other weekly ones are one per
/// weekday. A one-off already past is left out.
pub fn os_plan(
    conn: &Connection,
    state: &DeliveryState,
    now: Timestamp,
    tz: &TimeZone,
    limit: usize,
) -> Result<Vec<OsRequest>, CommandError> {
    let rows = reminders_list_inner(conn, now, tz)?;
    let mut plan: Vec<(Timestamp, OsRequest)> = Vec::new();
    for row in rows.iter().filter(|row| row.enabled) {
        let schedule = row.parsed_schedule()?;
        let request = |slot: &str, trigger: Trigger| OsRequest {
            id: request_id(&row.id, slot),
            reminder_id: row.id.clone(),
            title: row.title.clone(),
            body: row.note.clone(),
            book_id: row.book_id.clone(),
            alarm: row.alarm,
            trigger,
        };
        match &schedule {
            Schedule::Once(at) => {
                if *at > now {
                    plan.push((*at, request("once", Trigger::At(*at))));
                }
            }
            Schedule::Weekly { time, weekdays } => {
                let (hour, minute) = (time.hour(), time.minute());
                if weekdays.len() == 7 {
                    let next = schedule.next_after(now, tz).unwrap_or(now);
                    plan.push((
                        next,
                        request(
                            "daily",
                            Trigger::Repeating {
                                weekday: None,
                                hour,
                                minute,
                            },
                        ),
                    ));
                } else {
                    for day in weekdays {
                        let one = Schedule::Weekly {
                            time: *time,
                            weekdays: vec![*day],
                        };
                        let next = one.next_after(now, tz).unwrap_or(now);
                        plan.push((
                            next,
                            request(
                                &format!("weekday-{day}"),
                                Trigger::Repeating {
                                    weekday: Some(*day),
                                    hour,
                                    minute,
                                },
                            ),
                        ));
                    }
                }
            }
        }
    }
    for snooze in &state.snoozes {
        let (Some(at), Some(row)) = (
            parse_instant(&snooze.at),
            rows.iter()
                .find(|row| row.id == snooze.reminder_id && row.enabled),
        ) else {
            continue;
        };
        if at > now {
            plan.push((
                at,
                OsRequest {
                    id: request_id(&row.id, "snooze"),
                    reminder_id: row.id.clone(),
                    title: row.title.clone(),
                    body: row.note.clone(),
                    book_id: row.book_id.clone(),
                    alarm: row.alarm,
                    trigger: Trigger::At(at),
                },
            ));
        }
    }
    plan.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.id.cmp(&b.1.id)));
    if plan.len() > limit {
        log::warn!(
            "{} reminder requests exceed the platform's {limit}; the latest are left out until earlier ones pass",
            plan.len()
        );
        plan.truncate(limit);
    }
    Ok(plan.into_iter().map(|(_, request)| request).collect())
}

/// A fingerprint of a plan, to re-schedule only when it changed. The zone
/// takes part: a one-off is an instant, but repeating requests are wall times.
pub fn plan_fingerprint(plan: &[OsRequest], tz: &TimeZone, strings: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(tz.iana_name().unwrap_or("").as_bytes());
    hash.update(strings.as_bytes());
    for request in plan {
        hash.update(
            format!(
                "{}|{}|{}|{:?}|{:?}|{}|{:?}\n",
                request.id,
                request.reminder_id,
                request.title,
                request.body,
                request.book_id,
                request.alarm,
                match request.trigger {
                    Trigger::At(at) => format_instant(at),
                    Trigger::Repeating {
                        weekday,
                        hour,
                        minute,
                    } => format!("{weekday:?}@{hour}:{minute}"),
                }
            )
            .as_bytes(),
        );
    }
    format!("{:x}", hash.finalize())
}

// ── Native alarms (mobile) ──────────────────────────────────────────────────
//
// An alarm reminder rings as a real alarm where the platform lets the app set
// one (Android's AlarmManager, iOS 26's AlarmKit). This is the plan the shell
// hands those native schedulers, and their answer.

/// The labels a native alarm shows, in the app's language.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlarmLabels {
    pub stop: String,
    pub snooze: String,
    /// How long the snooze button waits (1 to 60).
    pub snooze_minutes: u32,
    /// Android's notification channel the alarms ring on.
    pub channel: String,
    /// Android's notification channel plain (not alarm) reminders ring on.
    pub reminder_channel: String,
}

/// One entry as the native scheduler takes it. A one-off has `at` (Unix ms);
/// a repeating one has `hour`/`minute` and, unless it is daily, a Sunday-first
/// `weekday` (1 = Sunday … 7 = Saturday).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeAlarm<'a> {
    id: i32,
    /// Rings as an alarm; false is a plain reminder notification (Android,
    /// whose scheduler takes every reminder).
    alarm: bool,
    reminder_id: &'a str,
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    book_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weekday: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hour: Option<i8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    minute: Option<i8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeAlarmPlan<'a> {
    labels: &'a AlarmLabels,
    /// The app link a tapped alarm opens, before `/<reminderId>?book=<bookId>`
    /// (`readaware://reminder`; the dev build has its own scheme).
    open_link: &'a str,
    alarms: Vec<NativeAlarm<'a>>,
}

/// The JSON the native scheduler replaces its entries with: exactly
/// `requests` (an empty list clears them). iOS's AlarmKit takes only alarm
/// reminders; Android's scheduler takes every reminder, each flagged by
/// whether it rings as an alarm.
pub fn native_alarm_plan(requests: &[&OsRequest], labels: &AlarmLabels, open_link: &str) -> String {
    let alarms = requests
        .iter()
        .map(|request| {
            let (at, weekday, hour, minute) = match request.trigger {
                Trigger::At(at) => (Some(at.as_millisecond()), None, None, None),
                Trigger::Repeating {
                    weekday,
                    hour,
                    minute,
                } => (
                    None,
                    weekday.map(sunday_first_weekday),
                    Some(hour),
                    Some(minute),
                ),
            };
            NativeAlarm {
                id: request.id,
                alarm: request.alarm,
                reminder_id: &request.reminder_id,
                title: &request.title,
                body: request.body.as_deref(),
                book_id: request.book_id.as_deref(),
                at,
                weekday,
                hour,
                minute,
            }
        })
        .collect();
    let mut clamped = labels.clone();
    clamped.snooze_minutes = clamped.snooze_minutes.clamp(1, 60);
    serde_json::to_string(&NativeAlarmPlan {
        labels: &clamped,
        open_link,
        alarms,
    })
    .expect("a plan of strings and numbers serializes")
}

#[derive(Deserialize)]
struct NativeAlarmAnswer {
    #[serde(default)]
    fallback: Vec<i32>,
    #[serde(default)]
    error: Option<String>,
}

/// The native scheduler's answer: the ids it could not set (over the
/// platform's limit, refused), which ring as notifications instead, or its
/// failure.
pub fn native_alarm_answer(answer: &str) -> Result<Vec<i32>, CommandError> {
    let answer: NativeAlarmAnswer = serde_json::from_str(answer).map_err(|error| {
        CommandError::internal(format!(
            "unreadable answer from the alarm scheduler: {error}"
        ))
    })?;
    match answer.error {
        Some(error) => Err(CommandError::new("reminders/schedule-failed", error)),
        None => Ok(answer.fallback),
    }
}

/// The delivery record after one mobile pass handed the OS its plans, or None
/// when it is unchanged and so must not be written. `current` is the record
/// re-read after planning (a snooze may have landed meanwhile); `reminders`
/// and `reading` are the plans the OS took, with their fingerprints, and None
/// for one it refused or that was not re-planned.
///
/// Every write commits, and every commit wakes the delivery worker: a write
/// after a refused plan would retry it at once, over and over. A refused plan
/// waits for the next real change instead.
pub fn after_os_plans(
    current: &DeliveryState,
    reminders: Option<String>,
    reading: Option<(String, &[Notice])>,
    now: Timestamp,
) -> Option<DeliveryState> {
    let mut next = current.clone();
    if let Some(fingerprint) = reminders {
        next.os_plan = Some(fingerprint);
    }
    if let Some((fingerprint, notices)) = reading {
        next.reading.settle_planned(now);
        next.reading.plan_accepted(fingerprint, notices);
    }
    (next != *current).then_some(next)
}

// ── Reading notifications (mobile) ──────────────────────────────────────────
//
// The OS gets each reading notification with its text baked in, apart from
// the reminders' plan: reading re-words them every minute or so, which must
// not re-arm every reminder and alarm.

/// A fingerprint of the reading notifications handed to the OS, to re-plan
/// only when one changed. `context` holds what else they were planned under
/// (the permission, the channel's name).
pub fn reading_plan_fingerprint(notices: &[Notice], context: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(context.as_bytes());
    for notice in notices {
        hash.update(
            format!(
                "\n{}|{}|{}|{}|{}|{:?}",
                reading_request_id(notice),
                format_instant(notice.at),
                notice.title,
                notice.body,
                notice.open.target(),
                notice.open.book_id(),
            )
            .as_bytes(),
        );
    }
    format!("{:x}", hash.finalize())
}

/// The app link a tapped reading notification opens: `<scheme>://reading/stats`,
/// `…/book/<bookId>` or `…/shelf`.
pub fn reading_link(scheme: &str, open: &crate::reading_notifications::Open) -> String {
    use crate::reading_notifications::Open;
    match open {
        Open::Stats => format!("{scheme}://reading/stats"),
        Open::Shelf => format!("{scheme}://reading/shelf"),
        Open::Book(id) => format!(
            "{scheme}://reading/book/{}",
            percent_encoding::utf8_percent_encode(id, percent_encoding::NON_ALPHANUMERIC)
        ),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeReadingNotice<'a> {
    id: i32,
    /// Unix ms.
    at: i64,
    title: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    body: &'a str,
    link: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeReadingPlan<'a> {
    /// Android's notification channel they come on.
    channel: &'a str,
    notices: Vec<NativeReadingNotice<'a>>,
}

/// The JSON Android's scheduler (`ReadingNotifications.kt`) replaces its
/// reading notifications with: exactly `notices` (an empty list clears them).
pub fn native_reading_plan(notices: &[Notice], channel: &str, scheme: &str) -> String {
    serde_json::to_string(&NativeReadingPlan {
        channel,
        notices: notices
            .iter()
            .map(|notice| NativeReadingNotice {
                id: reading_request_id(notice),
                at: notice.at.as_millisecond(),
                title: &notice.title,
                body: &notice.body,
                link: reading_link(scheme, &notice.open),
            })
            .collect(),
    })
    .expect("a plan of strings and numbers serializes")
}

/// One notification at one instant for iOS's own scheduler
/// (`ReminderAlarms.swift`, `ra_schedule_notifications`): `extra` is what a
/// tap hands back, as the notification plugin's would.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NativeNotification {
    pub id: i32,
    /// Unix ms.
    pub at: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    pub extra: std::collections::BTreeMap<String, String>,
}

impl NativeNotification {
    /// A reading notification, with what its tap opens.
    pub fn reading(notice: &Notice) -> Self {
        let mut extra = std::collections::BTreeMap::new();
        extra.insert("reading".to_owned(), notice.open.target().to_owned());
        if let Some(book_id) = notice.open.book_id() {
            extra.insert("bookId".to_owned(), book_id.to_owned());
        }
        Self {
            id: reading_request_id(notice),
            at: notice.at.as_millisecond(),
            title: notice.title.clone(),
            body: (!notice.body.is_empty()).then(|| notice.body.clone()),
            extra,
        }
    }
}

/// The JSON iOS's scheduler takes.
pub fn native_notifications(notifications: &[NativeNotification]) -> String {
    serde_json::to_string(notifications).expect("strings and numbers serialize")
}

#[cfg(test)]
#[path = "reminder_delivery_tests.rs"]
mod tests;
