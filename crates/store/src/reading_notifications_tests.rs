use super::*;
use crate::desktop_preferences::DesktopPreferences;
use crate::reminder_delivery::{
    is_reading_request_id, is_reminder_request_id, native_reading_plan, plugin_notification_id,
    reading_link, reading_plan_fingerprint, reading_request_id, request_id,
};
use crate::storage::{apply_connection_pragmas, register_sql_functions, run_migrations};

// 2030-01-01 is a Tuesday; 2030-01-06 a Sunday.
const MIN: i64 = 60_000;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    apply_connection_pragmas(&conn).unwrap();
    register_sql_functions(&conn).unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

fn ts(value: &str) -> Timestamp {
    value.parse().unwrap()
}

fn day(value: &str) -> Date {
    value.parse().unwrap()
}

fn utc() -> TimeZone {
    TimeZone::UTC
}

fn settings() -> Settings {
    Settings {
        daily: true,
        weekly: true,
        idle: true,
        time: Time::constant(21, 0, 0, 0),
    }
}

fn add_book(conn: &Connection, id: &str, title: &str, percent: f64, status: &str) {
    conn.execute(
        "INSERT INTO books (id, title, author, format, file_name, file_size, created_at,
                            updated_at, progress_percent, reading_status)
         VALUES (?1, ?2, '', 'epub', 'x.epub', 1, '2030-01-01', '2030-01-01', ?3, ?4)",
        params![id, title, percent, status],
    )
    .unwrap();
}

/// Settled reading: a day's minutes, and the book's last-read moment.
fn read(conn: &Connection, book: &str, local_day: &str, minutes: i64, last_at: &str) {
    conn.execute(
        "INSERT INTO reading_time_daily (book_id, local_day, ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(book_id, local_day) DO UPDATE SET ms = ms + excluded.ms",
        params![book, local_day, minutes * MIN],
    )
    .unwrap();
    let last = ts(last_at).as_millisecond();
    conn.execute(
        "INSERT INTO reading_time_totals (book_id, total_ms, first_started_at, last_read_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(book_id) DO UPDATE SET total_ms = total_ms + excluded.total_ms,
            last_read_at = MAX(last_read_at, excluded.last_read_at)",
        params![book, minutes * MIN, last],
    )
    .unwrap();
}

/// A session still open.
fn reading_now(
    conn: &Connection,
    book: &str,
    local_day: &str,
    minutes: i64,
    at: &str,
    progress: Option<&str>,
) {
    let at = ts(at).as_millisecond();
    conn.execute(
        "INSERT INTO reading_sessions_pending
            (book_id, local_day, local_hour, ms, started_at, last_at, progress_json, position_at)
         VALUES (?1, ?2, 20, ?3, ?4, ?4, ?5, ?4)",
        params![book, local_day, minutes * MIN, at, progress],
    )
    .unwrap();
}

fn on(conn: &Connection, settings: &Settings, date: &str) -> Option<Notice> {
    notice_on(
        conn,
        settings,
        &ReadingStrings::default(),
        &utc(),
        day(date),
    )
    .unwrap()
}

#[test]
fn a_day_with_reading_ends_in_a_summary_of_it() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.2, "reading");
    add_book(&conn, "b", "One Hundred Years of Solitude", 10.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T19:00:00Z");
    read(&conn, "b", "2030-01-02", 12, "2030-01-02T19:30:00Z");
    let notice = on(&conn, &settings(), "2030-01-02").unwrap();
    assert_eq!(notice.kind, Kind::Daily);
    assert_eq!(notice.at, ts("2030-01-02T21:00:00Z"));
    assert_eq!(notice.title, "You read for 42 min today");
    assert_eq!(
        notice.body,
        "You're 64% into Sapiens. You also read One Hundred Years of Solitude."
    );
    assert_eq!(notice.open, Open::Stats);
}

#[test]
fn a_day_without_reading_says_nothing() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T19:00:00Z");
    assert_eq!(on(&conn, &settings(), "2030-01-03"), None);
    // Under half a minute rounds to nothing.
    let conn = conn_with_seconds(20);
    assert_eq!(on(&conn, &settings(), "2030-01-02"), None);
}

fn conn_with_seconds(seconds: i64) -> Connection {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 1.0, "reading");
    conn.execute(
        "INSERT INTO reading_time_daily (book_id, local_day, ms) VALUES ('a', '2030-01-02', ?1)",
        [seconds * 1000],
    )
    .unwrap();
    conn
}

#[test]
fn open_sessions_count_and_their_position_is_the_newest() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 40.0, "reading");
    read(&conn, "a", "2030-01-02", 50, "2030-01-02T18:00:00Z");
    reading_now(
        &conn,
        "a",
        "2030-01-02",
        25,
        "2030-01-02T20:40:00Z",
        Some(r#"{"locator":"x","progressPercent":47.6}"#),
    );
    let notice = on(&conn, &settings(), "2030-01-02").unwrap();
    assert_eq!(notice.title, "You read for 1 hr 15 min today");
    assert_eq!(notice.body, "You're 48% into Sapiens.");
}

#[test]
fn a_book_finished_or_barely_begun_reads_as_such() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 100.0, "finished");
    add_book(&conn, "b", "Dune", 0.2, "reading");
    add_book(&conn, "c", "Emma", 5.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T19:00:00Z");
    read(&conn, "b", "2030-01-02", 20, "2030-01-02T19:00:00Z");
    read(&conn, "c", "2030-01-02", 10, "2030-01-02T19:00:00Z");
    let notice = on(&conn, &settings(), "2030-01-02").unwrap();
    assert_eq!(notice.title, "You read for 1 hr today");
    assert_eq!(
        notice.body,
        "You finished Sapiens. You also read Dune and more."
    );
    let mut daily_only = settings();
    daily_only.weekly = false;
    conn.execute("DELETE FROM reading_time_daily WHERE book_id <> 'b'", [])
        .unwrap();
    assert_eq!(
        on(&conn, &daily_only, "2030-01-02").unwrap().body,
        "You've just started Dune."
    );
}

#[test]
fn sunday_brings_the_week_in_place_of_the_day() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    add_book(&conn, "b", "Dune", 10.0, "reading");
    // Monday … Sunday; the Sunday before is outside the week.
    read(&conn, "b", "2029-12-30", 300, "2029-12-30T10:00:00Z");
    read(&conn, "a", "2029-12-31", 90, "2029-12-31T10:00:00Z");
    read(&conn, "b", "2030-01-02", 40, "2030-01-02T10:00:00Z");
    read(&conn, "a", "2030-01-06", 22, "2030-01-06T10:00:00Z");
    let notice = on(&conn, &settings(), "2030-01-06").unwrap();
    assert_eq!(notice.kind, Kind::Weekly);
    assert_eq!(notice.title, "This week: 2 hr 32 min of reading");
    assert_eq!(
        notice.body,
        "You read on 3 days this week. Most of it went to Sapiens."
    );
    assert_eq!(notice.open, Open::Stats);
    // Without the review, Sunday is a day like any other.
    let mut no_review = settings();
    no_review.weekly = false;
    assert_eq!(
        on(&conn, &no_review, "2030-01-06").unwrap().kind,
        Kind::Daily
    );
}

#[test]
fn a_quiet_week_has_no_review() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2029-12-29", 30, "2029-12-29T10:00:00Z");
    let mut review_only = settings();
    review_only.daily = false;
    review_only.idle = false;
    assert_eq!(on(&conn, &review_only, "2030-01-06"), None);
}

#[test]
fn idle_nudges_come_three_and_fourteen_days_after_the_last_reading_and_then_stop() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 41.6, "reading");
    read(&conn, "a", "2029-12-31", 30, "2029-12-31T22:30:00Z");
    let mut idle_only = settings();
    idle_only.weekly = false;
    for date in [
        "2030-01-01",
        "2030-01-02",
        "2030-01-04",
        "2030-01-13",
        "2030-01-15",
        "2030-01-28",
    ] {
        assert_eq!(on(&conn, &idle_only, date), None, "{date}");
    }
    let first = on(&conn, &idle_only, "2030-01-03").unwrap();
    assert_eq!(first.kind, Kind::Idle);
    assert_eq!(first.title, "Back to Sapiens?");
    assert_eq!(first.body, "You're 42% into Sapiens. A few pages today?");
    assert_eq!(first.open, Open::Book("a".into()));
    let again = on(&conn, &idle_only, "2030-01-14").unwrap();
    assert_eq!(again.kind, Kind::IdleAgain);
    assert_eq!(again.title, "When you have a moment");
    assert_eq!(
        again.body,
        "You're 42% into Sapiens. It's there whenever you're ready."
    );
}

#[test]
fn a_nudge_on_sunday_gives_way_to_the_review_that_covers_it() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 41.6, "reading");
    // Last read Thursday: three days on is Sunday, whose review covers it.
    read(&conn, "a", "2030-01-03", 30, "2030-01-03T20:00:00Z");
    assert_eq!(
        on(&conn, &settings(), "2030-01-06").unwrap().kind,
        Kind::Weekly
    );
    let mut no_review = settings();
    no_review.weekly = false;
    assert_eq!(
        on(&conn, &no_review, "2030-01-06").unwrap().kind,
        Kind::Idle
    );
}

#[test]
fn a_finished_or_removed_last_book_points_to_the_shelf() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 100.0, "finished");
    read(&conn, "a", "2029-12-31", 30, "2029-12-31T20:00:00Z");
    let mut idle_only = settings();
    idle_only.weekly = false;
    let finished = on(&conn, &idle_only, "2030-01-03").unwrap();
    assert_eq!(finished.title, "What's next?");
    assert_eq!(
        finished.body,
        "You finished Sapiens. Pick something new from your shelf."
    );
    assert_eq!(finished.open, Open::Shelf);
    conn.execute("DELETE FROM books", []).unwrap();
    let gone = on(&conn, &idle_only, "2030-01-03").unwrap();
    assert_eq!(gone.title, "When you have a moment");
    assert_eq!(gone.body, "Your shelf is there whenever you're ready.");
    assert_eq!(gone.open, Open::Shelf);
}

#[test]
fn nothing_ever_read_never_nudges() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 0.0, "unread");
    for date in ["2030-01-02", "2030-01-03", "2030-01-06"] {
        assert_eq!(on(&conn, &settings(), date), None);
    }
}

#[test]
fn days_follow_the_device_zone() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 41.6, "reading");
    // 2029-12-31T20:00Z is already Jan 1 in UTC+8.
    read(&conn, "a", "2030-01-01", 30, "2029-12-31T20:00:00Z");
    let shanghai = TimeZone::fixed(jiff::tz::offset(8));
    let mut idle_only = settings();
    idle_only.weekly = false;
    let notice = notice_on(
        &conn,
        &idle_only,
        &ReadingStrings::default(),
        &shanghai,
        day("2030-01-04"),
    )
    .unwrap()
    .unwrap();
    assert_eq!(notice.kind, Kind::Idle);
    assert_eq!(notice.at, ts("2030-01-04T13:00:00Z"));
}

#[test]
fn templates_fill_each_placeholder_once() {
    assert_eq!(
        fill(
            "《{book}》读到了 {percent}。",
            &[("book", "{percent}"), ("percent", "5%")]
        ),
        "《{percent}》读到了 5%。"
    );
    assert_eq!(fill("{missing} {n}", &[("n", "1")]), "{missing} 1");
    assert_eq!(fill("open { brace", &[]), "open { brace");
    let long = "A".repeat(60);
    assert_eq!(short_title(&long).chars().count(), BOOK_TITLE_COLUMNS);
    // CJK characters take two columns: a Chinese title is cut at half the
    // characters, and one that fits stays whole.
    let chinese = "卡拉马佐夫兄弟【上海译文出品！著名翻译家荣如德经典译本】";
    assert_eq!(
        short_title(chinese),
        "卡拉马佐夫兄弟【上海译文出品！著名翻译…"
    );
    assert_eq!(short_title("卡拉马佐夫兄弟"), "卡拉马佐夫兄弟");
    assert!(short_title(&long).ends_with('…'));
    assert_eq!(short_title("  Two\n words "), "Two words");
    // A cut title's ellipsis takes the sentence's period; a whole title
    // keeps it, and so does punctuation of other scripts.
    let cut = short_title(&long);
    assert_eq!(
        fill("You've just started {book}.", &[("book", &cut)]),
        format!("You've just started {cut}")
    );
    assert_eq!(
        fill("You've just started {book}.", &[("book", "Sapiens")]),
        "You've just started Sapiens."
    );
    assert_eq!(
        fill(
            "《{book}》读到了 {percent}。",
            &[("book", &cut), ("percent", "5%")]
        ),
        format!("《{cut}》读到了 5%。")
    );
}

#[test]
fn durations_round_to_minutes_and_join_hours() {
    let strings = ReadingStrings::default();
    assert_eq!(duration(&strings, 1), "1 min");
    assert_eq!(duration(&strings, 60), "1 hr");
    assert_eq!(duration(&strings, 135), "2 hr 15 min");
    assert_eq!(whole_minutes(29_999), 0);
    assert_eq!(whole_minutes(30_000), 1);
}

#[test]
fn settings_come_from_the_device_preferences() {
    let preferences = DesktopPreferences::default();
    let settings = Settings::from_preferences(&preferences).unwrap();
    assert_eq!(settings.time, Time::constant(21, 0, 0, 0));
    assert!(settings.daily && settings.weekly && settings.idle);
    let off = DesktopPreferences {
        reading_notifications: false,
        ..DesktopPreferences::default()
    };
    assert_eq!(Settings::from_preferences(&off), None);
    let none_chosen = DesktopPreferences {
        reading_daily_summary: false,
        reading_weekly_review: false,
        reading_idle_nudge: false,
        ..DesktopPreferences::default()
    };
    assert_eq!(Settings::from_preferences(&none_chosen), None);
    let odd_time = DesktopPreferences {
        reading_notification_time: "9pm".into(),
        ..DesktopPreferences::default()
    };
    assert_eq!(
        Settings::from_preferences(&odd_time).unwrap().time,
        Time::constant(21, 0, 0, 0)
    );
    let parsed = crate::desktop_preferences::parse(Some(
        r#"{"readingWeeklyReview":false,"readingNotificationTime":"07:30"}"#,
    ))
    .unwrap();
    let parsed = Settings::from_preferences(&parsed).unwrap();
    assert!(!parsed.weekly && parsed.daily);
    assert_eq!(parsed.time, Time::constant(7, 30, 0, 0));
}

// ── Desktop sweep ───────────────────────────────────────────────────────────

const GRACE: SignedDuration = SignedDuration::from_mins(10);

fn sweep_at(conn: &Connection, state: &mut ReadingState, now: &str) -> ReadingSweep {
    sweep(
        conn,
        state,
        Some(&settings()),
        &ReadingStrings::default(),
        ts(now),
        &utc(),
        GRACE,
    )
    .unwrap()
}

#[test]
fn the_desktop_sends_on_time_drops_what_is_late_and_writes_only_when_a_slot_passes() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T19:00:00Z");
    read(&conn, "a", "2030-01-03", 30, "2030-01-03T19:00:00Z");
    let mut state = ReadingState::default();
    // The first sweep marks where this device starts.
    let first = sweep_at(&conn, &mut state, "2030-01-02T12:00:00Z");
    assert!(first.changed && first.due.is_none());
    assert_eq!(first.next_at, Some(ts("2030-01-02T21:00:00Z")));
    // Quiet until the slot: nothing to write.
    let quiet = sweep_at(&conn, &mut state, "2030-01-02T20:59:00Z");
    assert!(!quiet.changed && quiet.due.is_none());
    // Two minutes late still sends.
    let on_time = sweep_at(&conn, &mut state, "2030-01-02T21:02:00Z");
    assert!(on_time.changed);
    assert_eq!(on_time.due.unwrap().kind, Kind::Daily);
    assert_eq!(on_time.next_at, Some(ts("2030-01-03T21:00:00Z")));
    // Sent once only.
    assert!(sweep_at(&conn, &mut state, "2030-01-02T21:05:00Z")
        .due
        .is_none());
    // Asleep over the next slot: dropped, but the sweep moves past it.
    let late = sweep_at(&conn, &mut state, "2030-01-03T22:00:00Z");
    assert!(late.changed && late.due.is_none());
    assert!(!sweep_at(&conn, &mut state, "2030-01-03T22:01:00Z").changed);
}

#[test]
fn a_slot_before_the_settings_changed_never_comes() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T19:00:00Z");
    let mut state = ReadingState::default();
    sweep_at(&conn, &mut state, "2030-01-02T12:00:00Z");
    // The reader moves the time to 20:55 at 20:58: today's 20:55 has passed.
    let mut moved = settings();
    moved.time = Time::constant(20, 55, 0, 0);
    let at = |now: &str, state: &mut ReadingState| {
        sweep(
            &conn,
            state,
            Some(&moved),
            &ReadingStrings::default(),
            ts(now),
            &utc(),
            GRACE,
        )
        .unwrap()
    };
    let changed = at("2030-01-02T20:58:00Z", &mut state);
    assert!(changed.changed && changed.due.is_none());
    assert_eq!(changed.next_at, Some(ts("2030-01-03T20:55:00Z")));
    // Turned off: nothing; the settings are forgotten once, then nothing
    // to write.
    let off = |now: &str, state: &mut ReadingState| {
        sweep(
            &conn,
            state,
            None,
            &ReadingStrings::default(),
            ts(now),
            &utc(),
            GRACE,
        )
        .unwrap()
    };
    let first_off = off("2030-01-03T20:56:00Z", &mut state);
    assert!(first_off.changed && first_off.due.is_none());
    assert_eq!(state.settings, None);
    assert_eq!(
        off("2030-01-03T20:57:00Z", &mut state),
        ReadingSweep::default()
    );
    // Back on with the same settings inside the grace of the 20:55 slot: it
    // counts as a change, so that slot still never comes.
    let back = at("2030-01-03T20:58:00Z", &mut state);
    assert!(back.changed && back.due.is_none());
    assert_eq!(back.next_at, Some(ts("2030-01-04T20:55:00Z")));
}

#[test]
fn a_day_has_one_notice_even_when_the_time_moves_later() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T16:00:00Z");
    let mut state = ReadingState::default();
    let at = |time: Time, now: &str, state: &mut ReadingState| {
        let mut moved = settings();
        moved.time = time;
        sweep(
            &conn,
            state,
            Some(&moved),
            &ReadingStrings::default(),
            ts(now),
            &utc(),
            GRACE,
        )
        .unwrap()
    };
    let five = Time::constant(17, 0, 0, 0);
    at(five, "2030-01-02T12:00:00Z", &mut state);
    assert_eq!(
        at(five, "2030-01-02T17:00:00Z", &mut state)
            .due
            .unwrap()
            .kind,
        Kind::Daily
    );
    assert_eq!(state.sent_on.as_deref(), Some("2030-01-02"));
    // Moved to 21:00 after the 17:00 one came: today's 21:00 stays quiet…
    let nine = Time::constant(21, 0, 0, 0);
    at(nine, "2030-01-02T17:05:00Z", &mut state);
    assert!(at(nine, "2030-01-02T21:00:00Z", &mut state).due.is_none());
    // …and tomorrow's comes as usual.
    read(&conn, "a", "2030-01-03", 10, "2030-01-03T16:00:00Z");
    assert_eq!(
        at(nine, "2030-01-03T21:00:00Z", &mut state)
            .due
            .unwrap()
            .kind,
        Kind::Daily
    );
    assert_eq!(state.sent_on.as_deref(), Some("2030-01-03"));
}

#[test]
fn a_moved_time_still_sends_on_a_day_that_had_none() {
    // The other side: nothing came today, so the later time does.
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 64.0, "reading");
    read(&conn, "a", "2030-01-02", 30, "2030-01-02T16:00:00Z");
    let mut state = ReadingState {
        sent_on: Some("2030-01-01".into()),
        ..ReadingState::default()
    };
    sweep_at(&conn, &mut state, "2030-01-02T12:00:00Z");
    assert_eq!(
        sweep_at(&conn, &mut state, "2030-01-02T21:00:00Z")
            .due
            .unwrap()
            .kind,
        Kind::Daily
    );
}

// ── Mobile plan ─────────────────────────────────────────────────────────────

#[test]
fn the_mobile_plan_holds_what_is_still_to_come_as_it_reads_now() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 41.6, "reading");
    // Thursday evening, before 21:00, after some reading today.
    read(&conn, "a", "2030-01-03", 30, "2030-01-03T19:00:00Z");
    let mut no_review = settings();
    no_review.weekly = false;
    let plan = upcoming(
        &conn,
        &ReadingState::default(),
        Some(&no_review),
        &ReadingStrings::default(),
        ts("2030-01-03T20:00:00Z"),
        &utc(),
    )
    .unwrap();
    let kinds: Vec<_> = plan
        .iter()
        .map(|notice| (notice.kind, notice.date.to_string()))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (Kind::Daily, "2030-01-03".into()),
            (Kind::Idle, "2030-01-06".into()),
            (Kind::IdleAgain, "2030-01-17".into()),
        ]
    );
    // With the review on, Sunday brings the week instead of the nudge.
    let plan = upcoming(
        &conn,
        &ReadingState::default(),
        Some(&settings()),
        &ReadingStrings::default(),
        ts("2030-01-03T21:30:00Z"),
        &utc(),
    )
    .unwrap();
    let kinds: Vec<_> = plan.iter().map(|notice| notice.kind).collect();
    assert_eq!(kinds, vec![Kind::Weekly, Kind::IdleAgain]);
    assert!(upcoming(
        &conn,
        &ReadingState::default(),
        None,
        &ReadingStrings::default(),
        ts("2030-01-03T20:00:00Z"),
        &utc()
    )
    .unwrap()
    .is_empty());
}

#[test]
fn what_the_os_showed_keeps_its_day_out_of_the_next_plan() {
    let conn = conn();
    add_book(&conn, "a", "Sapiens", 41.6, "reading");
    read(&conn, "a", "2030-01-03", 30, "2030-01-03T16:00:00Z");
    let mut five = settings();
    five.weekly = false;
    five.time = Time::constant(17, 0, 0, 0);
    let mut state = ReadingState::default();
    let plan = upcoming(
        &conn,
        &state,
        Some(&five),
        &ReadingStrings::default(),
        ts("2030-01-03T16:30:00Z"),
        &utc(),
    )
    .unwrap();
    assert_eq!(plan[0].date, day("2030-01-03"));
    state.plan_accepted("first".into(), &plan);
    // Before 17:00 nothing has been shown.
    assert!(!state.settle_planned(ts("2030-01-03T16:59:00Z")));
    assert_eq!(state.sent_on, None);
    // After it, the time moves to 21:00: today is done, the plan starts at
    // the next nudge.
    assert!(state.settle_planned(ts("2030-01-03T17:05:00Z")));
    assert!(!state.settle_planned(ts("2030-01-03T17:06:00Z")));
    assert_eq!(state.sent_on.as_deref(), Some("2030-01-03"));
    let mut nine = five.clone();
    nine.time = Time::constant(21, 0, 0, 0);
    let plan = upcoming(
        &conn,
        &state,
        Some(&nine),
        &ReadingStrings::default(),
        ts("2030-01-03T17:05:00Z"),
        &utc(),
    )
    .unwrap();
    let kinds: Vec<_> = plan
        .iter()
        .map(|notice| (notice.kind, notice.date.to_string()))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (Kind::Idle, "2030-01-06".into()),
            (Kind::IdleAgain, "2030-01-17".into())
        ]
    );
    // Had nothing been shown yet, 21:00 today would be in it.
    let fresh = upcoming(
        &conn,
        &ReadingState::default(),
        Some(&nine),
        &ReadingStrings::default(),
        ts("2030-01-03T17:05:00Z"),
        &utc(),
    )
    .unwrap();
    assert_eq!(fresh[0].date, day("2030-01-03"));
}

/// The zh-Hans templates exactly as the webview publishes them.
fn zh_hans() -> ReadingStrings {
    serde_json::from_str(
        r#"{"channel":"阅读","minutes":"{n}分钟","hours":"{n}小时","hoursMinutes":"{hours}{minutes}","percent":"{n}%",
        "sentenceSeparator":"","dailyTitle":"今天读了 {duration}",
        "progressFinished":"《{book}》已经读完了。","progressStarted":"刚开始读《{book}》。",
        "progressAt":"《{book}》读到了 {percent}。","dailyAlso":"还翻了《{book}》。",
        "dailyAlsoMore":"还翻了《{book}》等几本。","weeklyTitle":"这一周读了 {duration}",
        "weeklyDays":["这周有 1 天在读书。","这周有 2 天在读书。","这周有 3 天在读书。",
            "这周有 4 天在读书。","这周有 5 天在读书。","这周有 6 天在读书。","这周每天都在读书。"],
        "weeklyTop":"读得最多的是《{book}》。","idleTitle":"接着读《{book}》？",
        "idleInvite":"今天翻几页？","idleNextTitle":"下一本读什么？",
        "idlePickNew":"去书架挑一本新的吧。","idleLaterTitle":"得空时，翻几页书",
        "idleLaterInvite":"随时可以接着读。","idleShelf":"书架上的书都在，随时可以翻开。"}"#,
    )
    .unwrap()
}

#[test]
fn chinese_copy_reads_as_written() {
    let conn = conn();
    add_book(&conn, "a", "卡拉马佐夫兄弟", 26.4, "reading");
    add_book(&conn, "b", "少数派", 3.0, "reading");
    read(&conn, "a", "2030-01-02", 25, "2030-01-02T19:00:00Z");
    read(&conn, "b", "2030-01-02", 8, "2030-01-02T19:30:00Z");
    read(&conn, "a", "2030-01-05", 70, "2030-01-05T19:00:00Z");
    let strings = zh_hans();
    let notice = |date: &str| {
        notice_on(&conn, &settings(), &strings, &utc(), day(date))
            .unwrap()
            .unwrap()
    };
    let daily = notice("2030-01-02");
    assert_eq!(daily.title, "今天读了 33分钟");
    assert_eq!(
        daily.body,
        "《卡拉马佐夫兄弟》读到了 26%。还翻了《少数派》。"
    );
    let weekly = notice("2030-01-06");
    assert_eq!(weekly.title, "这一周读了 1小时43分钟");
    assert_eq!(
        weekly.body,
        "这周有 2 天在读书。读得最多的是《卡拉马佐夫兄弟》。"
    );
    let idle = notice("2030-01-08");
    assert_eq!(idle.title, "接着读《卡拉马佐夫兄弟》？");
    assert_eq!(idle.body, "《卡拉马佐夫兄弟》读到了 26%。今天翻几页？");
    let later = notice("2030-01-19");
    assert_eq!(later.title, "得空时，翻几页书");
    assert_eq!(later.body, "《卡拉马佐夫兄弟》读到了 26%。随时可以接着读。");
}

#[test]
fn reading_ids_keep_to_their_own_range() {
    let notice = |kind, date: &str| Notice {
        kind,
        date: day(date),
        at: ts("2030-01-03T21:00:00Z"),
        title: String::new(),
        body: String::new(),
        open: Open::Stats,
    };
    for n in 0..500 {
        let date = day("2030-01-01")
            .checked_add((n as i64).days())
            .unwrap()
            .to_string();
        for kind in [Kind::Daily, Kind::Weekly, Kind::Idle, Kind::IdleAgain] {
            let id = reading_request_id(&notice(kind, &date));
            assert!(
                is_reading_request_id(id) && !is_reminder_request_id(id),
                "{id}"
            );
        }
        let reminder = request_id(&format!("reminder-{n}"), "once");
        assert!(is_reminder_request_id(reminder) && !is_reading_request_id(reminder));
        let plugin = plugin_notification_id("p", &format!("n-{n}"));
        assert!(!is_reading_request_id(plugin) && !is_reminder_request_id(plugin));
    }
    // The same kind and day keeps its id; another day does not.
    assert_eq!(
        reading_request_id(&notice(Kind::Daily, "2030-01-03")),
        reading_request_id(&notice(Kind::Daily, "2030-01-03"))
    );
    assert_ne!(
        reading_request_id(&notice(Kind::Daily, "2030-01-03")),
        reading_request_id(&notice(Kind::Daily, "2030-01-04"))
    );
}

#[test]
fn ios_gets_each_notice_at_its_instant_with_what_a_tap_opens() {
    use crate::reminder_delivery::{native_notifications, NativeNotification};
    let notice = |open, body: &str| Notice {
        kind: Kind::Idle,
        date: day("2030-01-06"),
        at: ts("2030-01-06T13:00:00Z"),
        title: "Back".into(),
        body: body.into(),
        open,
    };
    let book = NativeNotification::reading(&notice(Open::Book("b1".into()), "Pages"));
    let stats = NativeNotification::reading(&notice(Open::Stats, ""));
    let json: serde_json::Value =
        serde_json::from_str(&native_notifications(&[book.clone(), stats])).unwrap();
    // The instant, not a wall-clock time a zone could misread.
    assert_eq!(json[0]["at"], ts("2030-01-06T13:00:00Z").as_millisecond());
    assert_eq!(json[0]["id"], book.id);
    assert!(is_reading_request_id(book.id));
    assert_eq!(json[0]["body"], "Pages");
    assert_eq!(
        json[0]["extra"],
        serde_json::json!({"reading": "book", "bookId": "b1"})
    );
    assert!(json[1].get("body").is_none());
    assert_eq!(json[1]["extra"], serde_json::json!({"reading": "stats"}));
}

#[test]
fn the_native_plan_carries_instants_titles_and_links() {
    let notices = vec![
        Notice {
            kind: Kind::Daily,
            date: day("2030-01-03"),
            at: ts("2030-01-03T21:00:00Z"),
            title: "Today".into(),
            body: String::new(),
            open: Open::Stats,
        },
        Notice {
            kind: Kind::Idle,
            date: day("2030-01-06"),
            at: ts("2030-01-06T21:00:00Z"),
            title: "Back".into(),
            body: "Pages".into(),
            open: Open::Book("book 1/ü".into()),
        },
    ];
    let plan: serde_json::Value =
        serde_json::from_str(&native_reading_plan(&notices, "Reading", "readaware")).unwrap();
    assert_eq!(plan["channel"], "Reading");
    assert_eq!(
        plan["notices"][0]["at"],
        ts("2030-01-03T21:00:00Z").as_millisecond()
    );
    assert_eq!(plan["notices"][0]["link"], "readaware://reading/stats");
    assert!(plan["notices"][0].get("body").is_none());
    assert_eq!(plan["notices"][1]["body"], "Pages");
    assert_eq!(
        plan["notices"][1]["link"],
        "readaware://reading/book/book%201%2F%C3%BC"
    );
    assert_eq!(
        reading_link("ra-dev", &Open::Shelf),
        "ra-dev://reading/shelf"
    );
    // A change of wording re-plans; the same plan does not.
    let same = reading_plan_fingerprint(&notices, "granted");
    assert_eq!(same, reading_plan_fingerprint(&notices, "granted"));
    let mut reworded = notices.clone();
    reworded[0].title = "Today, more".into();
    assert_ne!(same, reading_plan_fingerprint(&reworded, "granted"));
    assert_ne!(same, reading_plan_fingerprint(&notices, "denied"));
}
