//! Reading notifications: an evening summary of the day's reading, a review of
//! the week, and — after the reader has not read for a while — a quiet note
//! inviting them back to their book. The pure model the shell's delivery
//! worker runs beside reminders (`reminder_delivery.rs`); OS side effects stay
//! in the desktop app.
//!
//! Unlike reminders these are not library data: nothing here is an event or
//! syncs. Whether this device sends them, which kinds and at what time are
//! device settings (`desktop_preferences`), and every notice is derived from
//! the reading recorded so far — the settled `reading_time_daily` projection
//! plus the sessions still open in `reading_sessions_pending` — so it is
//! re-derived whenever the database commits.
//!
//! Every notice comes at the chosen local time on some day, at most one a day:
//! - **Weekly review** on Sunday, when anything was read in the seven days
//!   ending that day. It takes that day's place for the others.
//! - **Daily summary** on a day something was read.
//! - **Idle nudge** three days after the last day the reader read, and once
//!   more after fourteen; then nothing until they read again.
//!
//! The copy is the webview's: it publishes the templates in the app's language
//! ([`ReadingStrings`]), and this fills in durations, percentages and titles.
use crate::desktop_preferences::{DesktopPreferences, DEFAULT_READING_NOTIFICATION_TIME};
use crate::error::CommandError;
use crate::storage::reminders::parse_time;
use jiff::civil::{Date, Time, Weekday};
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp, ToSpan};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// The days after the last day read that an idle nudge comes: a first one,
/// then one more, then silence until the reader reads again.
pub const IDLE_AFTER_DAYS: i64 = 3;
pub const IDLE_AGAIN_AFTER_DAYS: i64 = 14;
/// The weekday the weekly review comes on.
pub const REVIEW_WEEKDAY: Weekday = Weekday::Sunday;
/// How many days ahead a mobile plan looks: far enough for the second nudge.
pub const PLAN_DAYS: i64 = IDLE_AGAIN_AFTER_DAYS + 1;
/// A book title wider than this many columns is cut short in a notification:
/// forty Latin letters, or twenty CJK characters, which take two columns
/// each (UAX #11) — about one line of a notification either way.
const BOOK_TITLE_COLUMNS: usize = 40;

/// What this device sends, from its settings; None when it sends nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub daily: bool,
    pub weekly: bool,
    pub idle: bool,
    pub time: Time,
}

impl Settings {
    pub fn from_preferences(preferences: &DesktopPreferences) -> Option<Self> {
        let settings = Self {
            daily: preferences.reading_daily_summary,
            weekly: preferences.reading_weekly_review,
            idle: preferences.reading_idle_nudge,
            time: parse_time(&preferences.reading_notification_time).unwrap_or_else(|| {
                parse_time(DEFAULT_READING_NOTIFICATION_TIME).expect("the default time parses")
            }),
        };
        (preferences.reading_notifications && (settings.daily || settings.weekly || settings.idle))
            .then_some(settings)
    }

    /// A stable description of these settings, to notice when they change.
    pub fn key(&self) -> String {
        format!(
            "daily={};weekly={};idle={};time={:02}:{:02}",
            self.daily,
            self.weekly,
            self.idle,
            self.time.hour(),
            self.time.minute()
        )
    }
}

/// The notifications' copy in the app's language, published by the webview
/// (`device:shell-strings`, under `reading`). Each sentence is whole, with its
/// own punctuation; placeholders are `{book}`, `{duration}`, `{percent}` and
/// `{n}`. English until the webview has published.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ReadingStrings {
    /// Android's notification channel these come on.
    pub channel: String,
    /// A number of minutes / hours (`{n}`), in a form that does not change
    /// with the number, and a percentage.
    pub minutes: String,
    pub hours: String,
    /// Hours then minutes (`{hours}`, `{minutes}`): "1 hr 5 min", "1小时5分钟".
    pub hours_minutes: String,
    pub percent: String,
    /// What follows one sentence before the next: " ", or nothing in CJK.
    pub sentence_separator: String,
    /// "You read for {duration} today".
    pub daily_title: String,
    /// Where a book stands: finished, barely begun, or `{percent}` in.
    pub progress_finished: String,
    pub progress_started: String,
    pub progress_at: String,
    /// A second book read that day; `daily_also_more` when there were more.
    pub daily_also: String,
    pub daily_also_more: String,
    /// "This week: {duration} of reading".
    pub weekly_title: String,
    /// How many of the seven days had reading, indexed by that count − 1.
    pub weekly_days: Vec<String>,
    /// The book read most that week.
    pub weekly_top: String,
    /// The first idle nudge: back to `{book}`, with an invitation after
    /// where it stands.
    pub idle_title: String,
    pub idle_invite: String,
    /// The last book was finished: what's next, and the shelf.
    pub idle_next_title: String,
    pub idle_pick_new: String,
    /// The second, quieter nudge.
    pub idle_later_title: String,
    pub idle_later_invite: String,
    /// The book last read is gone from the library.
    pub idle_shelf: String,
}

impl Default for ReadingStrings {
    fn default() -> Self {
        Self {
            channel: "Reading".into(),
            minutes: "{n} min".into(),
            hours: "{n} hr".into(),
            hours_minutes: "{hours} {minutes}".into(),
            percent: "{n}%".into(),
            sentence_separator: " ".into(),
            daily_title: "You read for {duration} today".into(),
            progress_finished: "You finished {book}.".into(),
            progress_started: "You've just started {book}.".into(),
            progress_at: "You're {percent} into {book}.".into(),
            daily_also: "You also read {book}.".into(),
            daily_also_more: "You also read {book} and more.".into(),
            weekly_title: "This week: {duration} of reading".into(),
            weekly_days: vec![
                "You read on 1 day this week.".into(),
                "You read on 2 days this week.".into(),
                "You read on 3 days this week.".into(),
                "You read on 4 days this week.".into(),
                "You read on 5 days this week.".into(),
                "You read on 6 days this week.".into(),
                "You read every day this week.".into(),
            ],
            weekly_top: "Most of it went to {book}.".into(),
            idle_title: "Back to {book}?".into(),
            idle_invite: "A few pages today?".into(),
            idle_next_title: "What's next?".into(),
            idle_pick_new: "Pick something new from your shelf.".into(),
            idle_later_title: "When you have a moment".into(),
            idle_later_invite: "It's there whenever you're ready.".into(),
            idle_shelf: "Your shelf is there whenever you're ready.".into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Daily,
    Weekly,
    Idle,
    IdleAgain,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Idle => "idle",
            Self::IdleAgain => "idle-again",
        }
    }
}

/// What a tapped notice opens.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Open {
    /// The reading statistics.
    Stats,
    /// A book in the library.
    Book(String),
    /// The shelf.
    Shelf,
}

impl Open {
    /// The name the webview receives (`OpenedNotification.reading`).
    pub fn target(&self) -> &'static str {
        match self {
            Self::Stats => "stats",
            Self::Book(_) => "book",
            Self::Shelf => "shelf",
        }
    }

    pub fn book_id(&self) -> Option<&str> {
        match self {
            Self::Book(id) => Some(id),
            _ => None,
        }
    }
}

/// One notification, as it would read if it came now.
#[derive(Debug, Clone, PartialEq)]
pub struct Notice {
    pub kind: Kind,
    /// The local day it belongs to.
    pub date: Date,
    pub at: Timestamp,
    pub title: String,
    pub body: String,
    pub open: Open,
}

// ── Reading data ────────────────────────────────────────────────────────────

/// Reading per book over local days `from..=to`, settled and still open,
/// most read first.
fn read_per_book(
    conn: &Connection,
    from: Date,
    to: Date,
) -> Result<Vec<(String, i64)>, CommandError> {
    let mut stmt = conn.prepare_cached(
        "SELECT book_id, SUM(ms) AS total FROM (
             SELECT book_id, ms FROM reading_time_daily WHERE local_day BETWEEN ?1 AND ?2
             UNION ALL
             SELECT book_id, ms FROM reading_sessions_pending WHERE local_day BETWEEN ?1 AND ?2
         ) GROUP BY book_id HAVING total > 0 ORDER BY total DESC, book_id",
    )?;
    let rows = stmt
        .query_map(params![from.to_string(), to.to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// How many local days in `from..=to` had any reading.
fn days_read(conn: &Connection, from: Date, to: Date) -> Result<usize, CommandError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (
             SELECT local_day FROM (
                 SELECT local_day, ms FROM reading_time_daily WHERE local_day BETWEEN ?1 AND ?2
                 UNION ALL
                 SELECT local_day, ms FROM reading_sessions_pending WHERE local_day BETWEEN ?1 AND ?2
             ) GROUP BY local_day HAVING SUM(ms) > 0
         )",
        params![from.to_string(), to.to_string()],
        |row| row.get(0),
    )?;
    Ok(count as usize)
}

/// The last moment of reading on this device's record (a settled session or
/// one still open), and its book.
fn last_read(conn: &Connection) -> Result<Option<(Timestamp, String)>, CommandError> {
    let row: Option<(i64, String)> = conn
        .query_row(
            "SELECT at, book_id FROM (
                 SELECT last_read_at AS at, book_id FROM reading_time_totals
                  WHERE last_read_at IS NOT NULL
                 UNION ALL
                 SELECT last_at AS at, book_id FROM reading_sessions_pending
             ) ORDER BY at DESC, book_id LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.and_then(|(ms, book)| Timestamp::from_millisecond(ms).ok().map(|at| (at, book))))
}

/// A book still in the library: its title and where the reader stands.
struct Book {
    title: String,
    /// 0..=100.
    percent: f64,
    finished: bool,
}

fn book(conn: &Connection, id: &str) -> Result<Option<Book>, CommandError> {
    let row = conn
        .query_row(
            "SELECT title, progress_percent, reading_status FROM books WHERE id = ?1",
            [id],
            |row| {
                Ok(Book {
                    title: row.get(0)?,
                    percent: row.get(1)?,
                    finished: row.get::<_, String>(2)? == "finished",
                })
            },
        )
        .optional()?;
    let Some(mut book) = row else {
        return Ok(None);
    };
    // A session still open holds a newer position than the projection.
    let pending: Option<String> = conn
        .query_row(
            "SELECT progress_json FROM reading_sessions_pending
              WHERE book_id = ?1 AND progress_json IS NOT NULL
              ORDER BY COALESCE(position_at, last_at) DESC LIMIT 1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(progress) = pending.and_then(|json| serde_json::from_str(&json).ok()) {
        book.percent = crate::storage::reading_progress::fraction(&progress) * 100.0;
    }
    Ok(Some(book))
}

// ── Copy ────────────────────────────────────────────────────────────────────

/// `template` with each `{name}` replaced once, left to right: a value that
/// itself contains braces (a book called "{percent}") is never read again.
fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + 32);
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let value = after.find('}').and_then(|close| {
            let name = &after[..close];
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value, close))
        });
        match value {
            Some((value, close)) => {
                out.push_str(value);
                rest = &after[close + 1..];
                // A title cut short ends in an ellipsis, which ends the
                // sentence as well: "…", not "….".
                if value.ends_with('…') {
                    rest = rest.strip_prefix('.').unwrap_or(rest);
                }
            }
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn short_title(title: &str) -> String {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.width() <= BOOK_TITLE_COLUMNS {
        return title;
    }
    // Room for the ellipsis, one column.
    let mut cut = String::new();
    let mut columns = 0;
    for c in title.chars() {
        columns += c.width().unwrap_or(0);
        if columns > BOOK_TITLE_COLUMNS - 1 {
            break;
        }
        cut.push(c);
    }
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// Rounded to whole minutes, as the reading statistics show it; "1 hr 20 min".
fn duration(strings: &ReadingStrings, minutes: i64) -> String {
    let (hours, minutes) = (minutes / 60, minutes % 60);
    let hours_text = fill(&strings.hours, &[("n", &hours.to_string())]);
    let minutes_text = fill(&strings.minutes, &[("n", &minutes.to_string())]);
    match (hours, minutes) {
        (0, _) => minutes_text,
        (_, 0) => hours_text,
        _ => fill(
            &strings.hours_minutes,
            &[("hours", &hours_text), ("minutes", &minutes_text)],
        ),
    }
}

fn whole_minutes(ms: i64) -> i64 {
    (ms + 30_000) / 60_000
}

fn progress(strings: &ReadingStrings, book: &Book) -> String {
    let title = short_title(&book.title);
    if book.finished {
        return fill(&strings.progress_finished, &[("book", &title)]);
    }
    let percent = book.percent.clamp(0.0, 100.0).round() as i64;
    if percent < 1 {
        return fill(&strings.progress_started, &[("book", &title)]);
    }
    let percent = fill(&strings.percent, &[("n", &percent.to_string())]);
    fill(
        &strings.progress_at,
        &[("book", &title), ("percent", &percent)],
    )
}

fn sentences(strings: &ReadingStrings, parts: &[String]) -> String {
    parts.join(&strings.sentence_separator)
}

// ── When ────────────────────────────────────────────────────────────────────

/// The instant `date` at `time` names here; a time a DST change skips comes
/// at the first instant after the gap.
pub fn slot(date: Date, time: Time, tz: &TimeZone) -> Option<Timestamp> {
    date.to_datetime(time)
        .to_zoned(tz.clone())
        .ok()
        .map(|zoned| zoned.timestamp())
}

/// The latest slot at or before `now`, and the first one after it.
fn slots_around(
    now: Timestamp,
    time: Time,
    tz: &TimeZone,
) -> (Option<Timestamp>, Option<Timestamp>) {
    let today = now.to_zoned(tz.clone()).date();
    let mut latest = None;
    let mut next = None;
    for offset in -1..=1_i64 {
        let Some(at) = today
            .checked_add(offset.days())
            .ok()
            .and_then(|date| slot(date, time, tz))
        else {
            continue;
        };
        if at <= now {
            latest = Some(at);
        } else if next.is_none() {
            next = Some(at);
        }
    }
    (latest, next)
}

/// The notice for local day `date`, from the reading recorded so far; None
/// when that day has nothing to say.
pub fn notice_on(
    conn: &Connection,
    settings: &Settings,
    strings: &ReadingStrings,
    tz: &TimeZone,
    date: Date,
) -> Result<Option<Notice>, CommandError> {
    let Some(at) = slot(date, settings.time, tz) else {
        return Ok(None);
    };
    let notice = |kind, title, body, open| Notice {
        kind,
        date,
        at,
        title,
        body,
        open,
    };
    let first_book = |rows: &[(String, i64)]| -> Result<Option<Book>, CommandError> {
        for (id, _) in rows {
            if let Some(book) = book(conn, id)? {
                return Ok(Some(book));
            }
        }
        Ok(None)
    };

    if settings.weekly && date.weekday() == REVIEW_WEEKDAY {
        let from = date.checked_sub(6.days()).map_err(time_error)?;
        let rows = read_per_book(conn, from, date)?;
        let minutes = whole_minutes(rows.iter().map(|(_, ms)| ms).sum());
        if minutes > 0 {
            let days = days_read(conn, from, date)?.clamp(1, 7);
            let mut body = vec![strings
                .weekly_days
                .get(days - 1)
                .cloned()
                .unwrap_or_default()];
            if let Some(top) = first_book(&rows)? {
                body.push(fill(
                    &strings.weekly_top,
                    &[("book", &short_title(&top.title))],
                ));
            }
            body.retain(|sentence| !sentence.is_empty());
            return Ok(Some(notice(
                Kind::Weekly,
                fill(
                    &strings.weekly_title,
                    &[("duration", &duration(strings, minutes))],
                ),
                sentences(strings, &body),
                Open::Stats,
            )));
        }
    }

    if settings.daily {
        let rows = read_per_book(conn, date, date)?;
        let minutes = whole_minutes(rows.iter().map(|(_, ms)| ms).sum());
        if minutes > 0 {
            let mut books = Vec::new();
            for (id, _) in &rows {
                if let Some(book) = book(conn, id)? {
                    books.push(book);
                }
            }
            let mut body = Vec::new();
            if let Some(first) = books.first() {
                body.push(progress(strings, first));
            }
            if let Some(second) = books.get(1) {
                let template = if books.len() > 2 {
                    &strings.daily_also_more
                } else {
                    &strings.daily_also
                };
                body.push(fill(template, &[("book", &short_title(&second.title))]));
            }
            return Ok(Some(notice(
                Kind::Daily,
                fill(
                    &strings.daily_title,
                    &[("duration", &duration(strings, minutes))],
                ),
                sentences(strings, &body),
                Open::Stats,
            )));
        }
    }

    if settings.idle {
        let Some((last_at, book_id)) = last_read(conn)? else {
            return Ok(None);
        };
        let last_day = last_at.to_zoned(tz.clone()).date();
        let after = |days: i64| last_day.checked_add(days.days()).ok();
        let kind = if after(IDLE_AFTER_DAYS) == Some(date) {
            Kind::Idle
        } else if after(IDLE_AGAIN_AFTER_DAYS) == Some(date) {
            Kind::IdleAgain
        } else {
            return Ok(None);
        };
        // The moment must come after the reading it follows (a slot earlier
        // than the last read that day cannot be three days on, but a clock
        // moved back can make it so).
        if at <= last_at {
            return Ok(None);
        }
        let first = kind == Kind::Idle;
        let (title, body, open) = match book(conn, &book_id)? {
            Some(book) if book.finished => (
                strings.idle_next_title.clone(),
                sentences(
                    strings,
                    &[progress(strings, &book), strings.idle_pick_new.clone()],
                ),
                Open::Shelf,
            ),
            Some(book) => (
                if first {
                    fill(&strings.idle_title, &[("book", &short_title(&book.title))])
                } else {
                    strings.idle_later_title.clone()
                },
                sentences(
                    strings,
                    &[
                        progress(strings, &book),
                        if first {
                            strings.idle_invite.clone()
                        } else {
                            strings.idle_later_invite.clone()
                        },
                    ],
                ),
                Open::Book(book_id),
            ),
            None => (
                strings.idle_later_title.clone(),
                strings.idle_shelf.clone(),
                Open::Shelf,
            ),
        };
        return Ok(Some(notice(kind, title, body, open)));
    }
    Ok(None)
}

fn time_error(error: jiff::Error) -> CommandError {
    CommandError::internal(format!("reading notification date out of range: {error}"))
}

// ── Desktop: the shell is the clock ─────────────────────────────────────────

/// The device-local record of reading notifications, kept with the reminder
/// delivery record (`reminder_delivery::DeliveryState`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ReadingState {
    /// Every slot up to here was sent or passed over. None: never swept.
    pub swept_at: Option<String>,
    /// The settings last seen ([`Settings::key`]) and when they were first
    /// seen: a slot before a change of settings never comes. Cleared while
    /// the notifications are off, so turning them on starts afresh.
    pub settings: Option<String>,
    pub settings_at: Option<String>,
    /// The local day of the last notice sent, or shown by the OS: a day has
    /// one at most, even when the time moves later after it came.
    pub sent_on: Option<String>,
    /// The fingerprint of the plan the OS last accepted (mobile).
    pub os_plan: Option<String>,
    /// The notices in that plan (mobile): once one's time passes, the OS
    /// has shown it.
    pub planned: Vec<Planned>,
}

/// A notice the OS holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Planned {
    pub date: String,
    pub at: String,
}

impl ReadingState {
    fn sent_on(&self) -> Option<Date> {
        self.sent_on.as_deref().and_then(|date| date.parse().ok())
    }

    /// Whether `date` already had its notice.
    fn sent(&self, date: Date) -> bool {
        self.sent_on().is_some_and(|sent| sent >= date)
    }

    fn mark_sent(&mut self, date: Date) {
        if !self.sent(date) {
            self.sent_on = Some(date.to_string());
        }
    }

    /// Mobile: count the notices in the plan the OS holds whose time has
    /// passed as shown. Returns whether that moved [`Self::sent_on`].
    pub fn settle_planned(&mut self, now: Timestamp) -> bool {
        let before = self.sent_on.clone();
        let shown: Vec<Date> = self
            .planned
            .iter()
            .filter(|planned| parse_instant(Some(&planned.at)).is_some_and(|at| at <= now))
            .filter_map(|planned| planned.date.parse().ok())
            .collect();
        for date in shown {
            self.mark_sent(date);
        }
        self.sent_on != before
    }

    /// Mobile: the OS took `notices` in place of the plan it held.
    pub fn plan_accepted(&mut self, fingerprint: String, notices: &[Notice]) {
        self.os_plan = Some(fingerprint);
        self.planned = notices
            .iter()
            .map(|notice| Planned {
                date: notice.date.to_string(),
                at: crate::storage::reminders::format_instant(notice.at),
            })
            .collect();
    }
}

/// What one desktop sweep found.
#[derive(Debug, Default, PartialEq)]
pub struct ReadingSweep {
    /// Send now.
    pub due: Option<Notice>,
    /// When the next slot comes.
    pub next_at: Option<Timestamp>,
    /// The state changed and must be written.
    pub changed: bool,
}

fn parse_instant(value: Option<&str>) -> Option<Timestamp> {
    value.and_then(|value| value.parse().ok())
}

/// Sweep up to `now`. A slot sends only while it is at most `grace` old (the
/// app was not running or the machine slept: an evening summary days late
/// helps no one, so it is dropped, never recorded as missed) and only after
/// the settings it follows were in place.
pub fn sweep(
    conn: &Connection,
    state: &mut ReadingState,
    settings: Option<&Settings>,
    strings: &ReadingStrings,
    now: Timestamp,
    tz: &TimeZone,
    grace: SignedDuration,
) -> Result<ReadingSweep, CommandError> {
    let mut out = ReadingSweep::default();
    let Some(settings) = settings else {
        if state.settings.is_some() || state.settings_at.is_some() {
            state.settings = None;
            state.settings_at = None;
            out.changed = true;
        }
        return Ok(out);
    };
    let key = settings.key();
    if state.settings.as_deref() != Some(key.as_str()) {
        state.settings = Some(key);
        state.settings_at = Some(crate::storage::reminders::format_instant(now));
        out.changed = true;
    }
    let (latest, next) = slots_around(now, settings.time, tz);
    out.next_at = next;
    let Some(swept) = parse_instant(state.swept_at.as_deref()) else {
        state.swept_at = Some(crate::storage::reminders::format_instant(now));
        out.changed = true;
        return Ok(out);
    };
    let Some(latest) = latest.filter(|latest| *latest > swept) else {
        return Ok(out);
    };
    state.swept_at = Some(crate::storage::reminders::format_instant(now));
    out.changed = true;
    let settled = parse_instant(state.settings_at.as_deref()).unwrap_or(Timestamp::MIN);
    let date = latest.to_zoned(tz.clone()).date();
    if latest >= now - grace && latest > settled && !state.sent(date) {
        out.due = notice_on(conn, settings, strings, tz, date)?;
        if out.due.is_some() {
            state.mark_sent(date);
        }
    }
    Ok(out)
}

// ── Mobile: the OS is the clock ─────────────────────────────────────────────

/// The notices still to come, soonest first, as they read now, skipping a
/// day that already had one ([`ReadingState::settle_planned`] first). The OS
/// gets them with their text baked in; any reading re-plans them.
pub fn upcoming(
    conn: &Connection,
    state: &ReadingState,
    settings: Option<&Settings>,
    strings: &ReadingStrings,
    now: Timestamp,
    tz: &TimeZone,
) -> Result<Vec<Notice>, CommandError> {
    let Some(settings) = settings else {
        return Ok(Vec::new());
    };
    let today = now.to_zoned(tz.clone()).date();
    let mut out = Vec::new();
    for offset in 0..PLAN_DAYS {
        let date = today.checked_add(offset.days()).map_err(time_error)?;
        if state.sent(date) || slot(date, settings.time, tz).is_none_or(|at| at <= now) {
            continue;
        }
        if let Some(notice) = notice_on(conn, settings, strings, tz, date)? {
            out.push(notice);
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "reading_notifications_tests.rs"]
mod tests;
