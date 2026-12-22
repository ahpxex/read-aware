//! Delivers reminders on this device (`read_aware_store::reminder_delivery`
//! holds the model; this is the clock and the OS side).
//!
//! One worker thread owns delivery. It wakes when the database commits (a
//! SQLite commit hook on the app's connection: local edits, sync pulls,
//! rebuilds, restores and settings writes all pass through it), when another
//! process commits (`store_watch`), and when the next occurrence is due.
//!
//! - **Desktop**: the worker is the clock. It sweeps, rings what is due and
//!   records what the app missed while it was not running. Alarms also raise
//!   the window, where the webview rings until stopped or snoozed.
//! - **Mobile**: the OS is the clock. The worker hands it the plan and
//!   re-plans only when the plan changed; delivery happens with the app
//!   closed.
//!
//! The same worker sends this device's reading notifications
//! (`read_aware_store::reading_notifications`): on desktop it sends each when
//! its time comes, worded from the reading recorded by then; on mobile it
//! hands the OS the ones still to come, re-worded whenever reading changes
//! them.
//!
//! The worker never runs in the webview: a hidden or occluded WKWebView
//! suspends its timers, exactly when a reminder must still ring.
use crate::error::CommandError;
use crate::storage::Db;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use read_aware_store::desktop_preferences::{
    parse as parse_preferences, parse_reminders_provided, DesktopPreferences, GENERAL_KEY,
    REMINDERS_PROVIDER_KEY,
};
use read_aware_store::reading_notifications::{self as reading, ReadingStrings};
use read_aware_store::reminder_delivery::{self as model, DeliveredOccurrence, DeliveryState};
use read_aware_store::storage::{get_kv_inner, reminders_list_inner, ReminderRow};
use rusqlite::Connection;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

/// Localized strings the shell shows itself, published by the webview (the
/// one place translations live) under this app_kv key: the missed summary and
/// tray menu on desktop, the native alarm's buttons on mobile, and the
/// reading notifications' copy.
pub const SHELL_STRINGS_KEY: &str = "device:shell-strings";
/// Emitted when an alarm rings on desktop: the webview rings until the reader
/// stops or snoozes it.
#[cfg(desktop)]
pub const ALARM_EVENT: &str = "reminder-alarm";
/// Emitted when the reader opened the app from a reminder notification.
pub const OPENED_EVENT: &str = "reminder-opened";

/// The longest the worker sleeps between wall-clock checks. Its waits run on
/// the monotonic clock, which stops while the machine sleeps; a bounded wait
/// notices a wall-clock jump (sleep, a clock or zone change) within this.
#[cfg(desktop)]
const MAX_WAIT: Duration = Duration::from_secs(30);
/// iOS keeps at most 64 pending notifications per app.
#[cfg(mobile)]
const OS_PLAN_LIMIT: usize = 64;

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ShellStrings {
    /// "Reminders you missed"; the body lists their titles.
    pub missed_title: String,
    /// What joins those titles: ", " / "、".
    pub list_separator: String,
    /// The background-mode tray menu (background.rs).
    pub tray_open: String,
    pub tray_quit: String,
    /// A ringing alarm's buttons on mobile, where the OS shows it.
    pub alarm_stop: String,
    pub alarm_snooze: String,
    /// How long the snooze button waits; its label says so.
    pub alarm_snooze_minutes: u32,
    /// Android's notification channel the alarms ring on, as Settings lists it.
    pub alarm_channel: String,
    /// Android's notification channel plain reminders ring on.
    pub reminder_channel: String,
    /// The reading notifications' copy and channel.
    pub reading: ReadingStrings,
}

impl Default for ShellStrings {
    fn default() -> Self {
        Self {
            missed_title: "Reminders you missed".into(),
            list_separator: ", ".into(),
            tray_open: "Open ReadAware".into(),
            tray_quit: "Quit ReadAware".into(),
            alarm_stop: "Stop".into(),
            alarm_snooze: "Snooze 10 min".into(),
            alarm_snooze_minutes: 10,
            alarm_channel: "Alarms".into(),
            reminder_channel: "Reminders".into(),
            reading: ReadingStrings::default(),
        }
    }
}

#[cfg(desktop)]
/// The titles a "missed" notification lists, each once, the first few only.
fn missed_titles(missed: &[DeliveredOccurrence], separator: &str) -> String {
    const SHOWN: usize = 4;
    let mut titles: Vec<&str> = Vec::new();
    for occurrence in missed {
        if !titles.contains(&occurrence.title.as_str()) {
            titles.push(&occurrence.title);
        }
    }
    let mut body = titles[..titles.len().min(SHOWN)].join(separator);
    if titles.len() > SHOWN {
        body.push_str(separator);
        body.push('…');
    }
    body
}

impl ShellStrings {
    pub fn read(conn: &Connection) -> Self {
        match get_kv_inner(conn, SHELL_STRINGS_KEY) {
            Ok(value) => Self::parse(value.as_deref()),
            Err(error) => {
                log::warn!("shell strings could not be read, using English: {error}");
                Self::default()
            }
        }
    }

    /// The stored record; English when absent or unreadable.
    pub fn parse(json: Option<&str>) -> Self {
        json.map_or_else(Self::default, |json| {
            serde_json::from_str(json).unwrap_or_else(|error| {
                log::warn!("shell strings unreadable, using English: {error}");
                Self::default()
            })
        })
    }
}

/// What a tapped notification asks the app to open: a reminder's, the
/// missed-reminders summary, a reading notification's, or one a plugin posted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OpenedNotification {
    /// Absent for the missed-reminders summary and plugin notifications.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminder_id: Option<String>,
    /// The plugin that posted it; a tap without a book opens its settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_id: Option<String>,
    /// The summary of missed reminders, not one reminder.
    #[serde(default)]
    pub missed: bool,
    /// A reading notification's target: `stats`, `book` (with `book_id`) or
    /// `shelf`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading: Option<String>,
}

/// An alarm ringing on desktop, as the webview receives it.
#[derive(Debug, Clone, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RingingAlarm {
    pub reminder_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub book_id: Option<String>,
    pub at: String,
}

#[derive(Default)]
struct Wake {
    dirty: Mutex<bool>,
    signal: Condvar,
}

impl Wake {
    fn poke(&self) {
        match self.dirty.lock() {
            Ok(mut dirty) => *dirty = true,
            Err(poisoned) => *poisoned.into_inner() = true,
        }
        self.signal.notify_one();
    }

    /// Wait until poked or `timeout` passes (None: until poked).
    fn wait(&self, timeout: Option<Duration>) {
        let guard = self.dirty.lock().unwrap_or_else(|p| p.into_inner());
        let mut guard = match timeout {
            Some(timeout) => {
                self.signal
                    .wait_timeout_while(guard, timeout, |dirty| !*dirty)
                    .unwrap_or_else(|p| p.into_inner())
                    .0
            }
            None => self
                .signal
                .wait_while(guard, |dirty| !*dirty)
                .unwrap_or_else(|p| p.into_inner()),
        };
        *guard = false;
    }
}

/// Managed state: the worker's wake-up, and what waits for the webview — the
/// notification tap, and the alarms ringing until stopped or snoozed. Both
/// are parked here because the page may not be listening when they happen
/// (a cold start, a reload).
pub struct ReminderDelivery {
    wake: Arc<Wake>,
    opened: Mutex<Option<OpenedNotification>>,
    ringing: Mutex<Vec<RingingAlarm>>,
}

impl ReminderDelivery {
    pub fn poke(&self) {
        self.wake.poke();
    }

    fn ringing(&self) -> std::sync::MutexGuard<'_, Vec<RingingAlarm>> {
        self.ringing.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// Before the connection is shared: every commit wakes the worker. The hook
/// runs inside the commit and must not touch the connection; the worker reads
/// once the committing caller releases the lock.
pub fn install(app: &AppHandle, conn: &Connection) {
    let wake = Arc::new(Wake::default());
    let hooked = Arc::clone(&wake);
    conn.commit_hook(Some(move || {
        hooked.poke();
        false
    }));
    app.manage(ReminderDelivery {
        wake,
        opened: Mutex::new(None),
        ringing: Mutex::new(Vec::new()),
    });
}

/// After `Db` is managed: start the worker and listen for notification taps.
pub fn start(app: AppHandle) {
    let tap_app = app.clone();
    if let Err(error) = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let extra = performed
            .notification()
            .map(|n| n.extra().clone())
            .unwrap_or_default();
        if let Some(opened) = opened_from_extra(&extra) {
            park_opened(&tap_app, opened);
        }
    }) {
        log::warn!("reminder notification taps will not open the app: {error}");
    }
    // iOS taps come through the app's own delegate (the plugin's drops the
    // extras read above).
    #[cfg(target_os = "ios")]
    crate::reminders_mobile::route_taps(&app);
    let spawned = std::thread::Builder::new()
        .name("reminders".into())
        .spawn(move || run(app));
    if let Err(error) = spawned {
        log::error!("reminder delivery thread failed to start; reminders will not ring: {error}");
    }
}

/// What a tapped notification the app posted points to, from the extras it
/// was posted with; None for one it did not post.
pub(crate) fn opened_from_extra(
    extra: &std::collections::HashMap<String, serde_json::Value>,
) -> Option<OpenedNotification> {
    let text = |key: &str| extra.get(key).and_then(|v| v.as_str()).map(str::to_owned);
    let opened = OpenedNotification {
        reminder_id: text("reminderId"),
        plugin_id: text("pluginId"),
        book_id: text("bookId"),
        missed: extra
            .get("missed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        reading: text("reading"),
    };
    let posted = opened.reminder_id.is_some()
        || opened.plugin_id.is_some()
        || opened.missed
        || opened.reading.is_some();
    posted.then_some(opened)
}

/// Hand a tapped notification to the webview: parked until taken, so a tap
/// that launched the app waits for the page to load.
pub(crate) fn park_opened<R: tauri::Runtime>(app: &AppHandle<R>, opened: OpenedNotification) {
    let Some(delivery) = app.try_state::<ReminderDelivery>() else {
        return;
    };
    *delivery.opened.lock().unwrap_or_else(|p| p.into_inner()) = Some(opened.clone());
    show_main_window(app);
    if let Err(error) = app.emit(OPENED_EVENT, opened) {
        log::warn!("reminder tap could not reach the webview: {error}");
    }
}

pub(crate) fn show_main_window<R: tauri::Runtime>(app: &AppHandle<R>) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    // Mobile: tapping the notification already brought the app forward.
    #[cfg(mobile)]
    let _ = app;
}

/// This device's settings as delivery applies them; the defaults when
/// unreadable, so reminders keep ringing. With no plugin providing reminders
/// (`REMINDERS_PROVIDER_KEY`), neither reminders nor reading notifications go out.
fn preferences(conn: &Connection) -> DesktopPreferences {
    let preferences = match get_kv_inner(conn, GENERAL_KEY)
        .and_then(|value| parse_preferences(value.as_deref()))
    {
        Ok(preferences) => preferences,
        Err(error) => {
            log::warn!("general settings unreadable; using the defaults: {error}");
            DesktopPreferences::default()
        }
    };
    let provided = match get_kv_inner(conn, REMINDERS_PROVIDER_KEY) {
        Ok(value) => parse_reminders_provided(value.as_deref()),
        Err(error) => {
            log::warn!("reminders provider unreadable; delivering as before: {error}");
            true
        }
    };
    preferences.with_reminders_provided(provided)
}

fn run(app: AppHandle) {
    let delivery = app.state::<ReminderDelivery>();
    let wake = Arc::clone(&delivery.wake);
    loop {
        let timeout = match tick(&app) {
            Ok(timeout) => timeout,
            Err(error) => {
                log::error!("reminder delivery failed; retrying on the next change: {error}");
                #[cfg(desktop)]
                {
                    Some(MAX_WAIT)
                }
                #[cfg(mobile)]
                {
                    None
                }
            }
        };
        wake.wait(timeout);
    }
}

/// One pass. Returns how long to wait before the next unprompted pass.
#[cfg(desktop)]
fn tick(app: &AppHandle) -> Result<Option<Duration>, CommandError> {
    let tz = TimeZone::system();
    let now = Timestamp::now();
    let (sweep, reading_sweep, strings) = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        let preferences = preferences(&conn);
        let strings = ShellStrings::read(&conn);
        let mut state = DeliveryState::read(&conn)?;
        let sweep = model::sweep(&conn, &mut state, now, &tz, preferences.receive_reminders)?;
        let reading_sweep = reading::sweep(
            &conn,
            &mut state.reading,
            reading::Settings::from_preferences(&preferences).as_ref(),
            &strings.reading,
            now,
            &tz,
            model::GRACE,
        )?;
        if sweep.changed || reading_sweep.changed {
            state.write(&conn)?;
        }
        (sweep, reading_sweep, strings)
    };
    for (reminder, at) in &sweep.due {
        ring(app, reminder, *at);
    }
    if !sweep.missed.is_empty() {
        announce_missed(app, &sweep.missed, &strings);
    }
    if let Some(notice) = &reading_sweep.due {
        send_reading(app, notice);
    }
    let wait = [sweep.next_at, reading_sweep.next_at]
        .into_iter()
        .flatten()
        .min()
        .map(|next| {
            let ms = (next.as_millisecond() - Timestamp::now().as_millisecond()).max(0);
            Duration::from_millis(ms as u64).min(MAX_WAIT)
        })
        .unwrap_or(MAX_WAIT);
    Ok(Some(wait))
}

#[cfg(desktop)]
fn ring(app: &AppHandle, reminder: &ReminderRow, at: Timestamp) {
    let mut builder = app
        .notification()
        .builder()
        .title(&reminder.title)
        .extra("reminderId", &reminder.id)
        .sound("default");
    if let Some(note) = &reminder.note {
        builder = builder.body(note);
    }
    if let Some(book_id) = &reminder.book_id {
        builder = builder.extra("bookId", book_id);
    }
    if let Err(error) = builder.show() {
        log::error!("reminder notification could not be shown: {error}");
    }
    if reminder.alarm {
        show_main_window(app);
        let alarm = RingingAlarm {
            reminder_id: reminder.id.clone(),
            title: reminder.title.clone(),
            note: reminder.note.clone(),
            book_id: reminder.book_id.clone(),
            at: model_instant(at),
        };
        if let Some(delivery) = app.try_state::<ReminderDelivery>() {
            let mut ringing = delivery.ringing();
            if !ringing.contains(&alarm) {
                ringing.push(alarm.clone());
            }
        }
        // A nudge: the page reads the parked alarms, on load as well.
        if let Err(error) = app.emit(ALARM_EVENT, alarm) {
            log::warn!(
                "alarm nudge could not reach the window; it reads the alarm when it loads: {error}"
            );
        }
    }
}

#[cfg(desktop)]
fn announce_missed(app: &AppHandle, missed: &[DeliveredOccurrence], strings: &ShellStrings) {
    let body = missed_titles(missed, &strings.list_separator);
    if let Err(error) = app
        .notification()
        .builder()
        .title(&strings.missed_title)
        .body(body)
        .extra("missed", true)
        .show()
    {
        log::error!("missed-reminders notification could not be shown: {error}");
    }
}

#[cfg(desktop)]
fn send_reading(app: &AppHandle, notice: &reading::Notice) {
    let mut builder = app
        .notification()
        .builder()
        .title(&notice.title)
        .extra("reading", notice.open.target());
    if !notice.body.is_empty() {
        builder = builder.body(&notice.body);
    }
    if let Some(book_id) = notice.open.book_id() {
        builder = builder.extra("bookId", book_id);
    }
    match builder.show() {
        Ok(()) => log::info!("sent the {} reading notification", notice.kind.as_str()),
        Err(error) => log::error!("reading notification could not be shown: {error}"),
    }
}

fn model_instant(at: Timestamp) -> String {
    read_aware_store::storage::reminders::format_instant(at)
}

/// One pass on mobile: hand the OS the plans that changed — the reminders',
/// and apart from them the reading notifications, which reading re-words.
#[cfg(mobile)]
fn tick(app: &AppHandle) -> Result<Option<Duration>, CommandError> {
    use crate::reminders_mobile::Delivery;
    let tz = TimeZone::system();
    let now = Timestamp::now();
    // A permission the reader grants or revokes in system settings commits
    // nothing; the app's resume pokes the worker, and the fingerprints below
    // re-plan only when they changed.
    let delivery = Delivery::read(app);
    let (plan, notices, strings, fingerprint, reading_fingerprint, state) = {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        let preferences = preferences(&conn);
        let mut state = DeliveryState::read(&conn)?;
        // What the OS has shown since the last plan keeps its day from
        // coming again; recorded with the next plan.
        state.reading.settle_planned(now);
        let strings = ShellStrings::read(&conn);
        let plan = if preferences.receive_reminders && delivery.any() {
            model::os_plan(&conn, &state, now, &tz, OS_PLAN_LIMIT)?
        } else {
            Vec::new()
        };
        let notices = if delivery.notifications {
            reading::upcoming(
                &conn,
                &state.reading,
                reading::Settings::from_preferences(&preferences).as_ref(),
                &strings.reading,
                now,
                &tz,
            )?
        } else {
            Vec::new()
        };
        let fingerprint = model::plan_fingerprint(&plan, &tz, &delivery.context(&strings));
        let reading_fingerprint = model::reading_plan_fingerprint(
            &notices,
            &format!(
                "notifications={};channel={}",
                delivery.notifications, strings.reading.channel
            ),
        );
        (
            plan,
            notices,
            strings,
            fingerprint,
            reading_fingerprint,
            state,
        )
    };
    let reminders_stale = state.os_plan.as_deref() != Some(fingerprint.as_str());
    let reading_stale = state.reading.os_plan.as_deref() != Some(reading_fingerprint.as_str());
    if !reminders_stale && !reading_stale {
        return Ok(None);
    }
    // Each plan is recorded only once the OS took it: one that failed is
    // tried again on the next change, and never holds the other back.
    let reminders_result = if reminders_stale {
        crate::reminders_mobile::schedule(app, &plan, delivery, &strings)
    } else {
        Ok(())
    };
    let reading_result = if reading_stale {
        crate::reminders_mobile::schedule_reading(app, &notices, delivery, &strings)
    } else {
        Ok(())
    };
    let db = app.state::<Db>();
    let conn = db.0.lock()?;
    // Re-read: a snooze may have landed while the OS was being re-planned.
    let current = DeliveryState::read(&conn)?;
    let reminders_taken = (reminders_stale && reminders_result.is_ok()).then_some(fingerprint);
    let reading_taken = (reading_stale && reading_result.is_ok())
        .then_some((reading_fingerprint, notices.as_slice()));
    // Nothing to write after a refused plan: a write would wake this worker
    // and retry it at once, over and over.
    if let Some(next) = model::after_os_plans(&current, reminders_taken, reading_taken, now) {
        next.write(&conn)?;
    }
    reminders_result?;
    reading_result?;
    Ok(None)
}

// ── Commands ────────────────────────────────────────────────────────────────

/// Every reminder, with when it next rings on this device.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_list(app: AppHandle) -> Result<Vec<ReminderRow>, CommandError> {
    crate::storage::blocking("reminders_list", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        reminders_list_inner(&conn, Timestamp::now(), &TimeZone::system())
    })
    .await
}

/// Occurrences this device missed (it was not running or was asleep), oldest
/// first.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_missed(app: AppHandle) -> Result<Vec<DeliveredOccurrence>, CommandError> {
    crate::storage::blocking("reminders_missed", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        Ok(DeliveryState::read(&conn)?.missed)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_missed_clear(app: AppHandle) -> Result<(), CommandError> {
    crate::storage::blocking("reminders_missed_clear", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        let mut state = DeliveryState::read(&conn)?;
        if state.missed.is_empty() {
            return Ok(());
        }
        state.missed.clear();
        state.write(&conn)
    })
    .await
}

/// Ring this alarm again in `minutes` (1..=60), on this device only.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_snooze(
    app: AppHandle,
    reminder_id: String,
    minutes: u32,
) -> Result<String, CommandError> {
    if !(1..=60).contains(&minutes) {
        return Err(CommandError::new(
            "reminders/invalid-input",
            "Snooze must be 1 to 60 minutes",
        ));
    }
    crate::storage::blocking("reminders_snooze", move || {
        let db = app.state::<Db>();
        let conn = db.0.lock()?;
        if read_aware_store::storage::reminder_get_inner(&conn, &reminder_id)?.is_none() {
            return Err(CommandError::new(
                "reminders/not-found",
                "Reminder not found",
            ));
        }
        let at = Timestamp::now() + jiff::SignedDuration::from_mins(i64::from(minutes));
        let mut state = DeliveryState::read(&conn)?;
        model::snooze(&mut state, &reminder_id, at);
        state.write(&conn)?;
        stop_ringing(&app, &reminder_id);
        Ok(model_instant(at))
    })
    .await
}

fn stop_ringing<R: tauri::Runtime>(app: &AppHandle<R>, reminder_id: &str) {
    if let Some(delivery) = app.try_state::<ReminderDelivery>() {
        delivery
            .ringing()
            .retain(|alarm| alarm.reminder_id != reminder_id);
    }
}

/// The alarms ringing on this device, earliest first, until stopped or snoozed.
#[crate::ipc::contract]
#[tauri::command]
pub fn reminders_ringing<R: tauri::Runtime>(app: AppHandle<R>) -> Vec<RingingAlarm> {
    let mut ringing = app
        .try_state::<ReminderDelivery>()
        .map(|delivery| delivery.ringing().clone())
        .unwrap_or_default();
    ringing.sort_by(|a, b| a.at.cmp(&b.at));
    ringing
}

/// Stop this reminder's ringing alarm.
#[crate::ipc::contract]
#[tauri::command]
pub fn reminders_alarm_stop<R: tauri::Runtime>(app: AppHandle<R>, reminder_id: String) {
    stop_ringing(&app, &reminder_id);
}

/// The notification the app was opened from, once.
#[crate::ipc::contract]
#[tauri::command]
pub fn reminders_take_opened<R: tauri::Runtime>(app: AppHandle<R>) -> Option<OpenedNotification> {
    app.try_state::<ReminderDelivery>().and_then(|delivery| {
        delivery
            .opened
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
    })
}

/// A notification a plugin posts now (`service:notifications`). The webview
/// host checks the plugin's permission, book grant and rate, and names the
/// plugin in the title ("<plugin>: <title>", from its installed manifest) so
/// no plugin passes as the app; this re-checks the shape and the OS
/// permission, and never prompts on a plugin's behalf.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PluginNotification {
    pub plugin_id: String,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub book_id: Option<String>,
}

/// The plugin's own title (120) plus the plugin name the host prefixes.
const NOTIFICATION_TITLE_MAX: usize = 240;
const NOTIFICATION_BODY_MAX: usize = 1000;

/// The title and body to post, trimmed; an absent or blank body is none.
fn checked_notification(
    notification: &PluginNotification,
) -> Result<(String, Option<String>), CommandError> {
    let invalid =
        |detail: &str| CommandError::new("plugin/notification-invalid", detail.to_owned());
    let title = notification.title.trim();
    let utf16 = |text: &str| text.encode_utf16().count();
    if notification.plugin_id.trim().is_empty() {
        return Err(invalid("A plugin notification names its plugin"));
    }
    if title.is_empty() || utf16(title) > NOTIFICATION_TITLE_MAX {
        return Err(invalid("A notification title is 1 to 240 characters"));
    }
    let body = notification
        .body
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty());
    if body.is_some_and(|body| utf16(body) > NOTIFICATION_BODY_MAX) {
        return Err(invalid("A notification body is at most 1000 characters"));
    }
    Ok((title.to_owned(), body.map(str::to_owned)))
}

/// Posts a plugin's notification: `sent`, or `not-permitted` when this device
/// does not allow the app's notifications.
#[crate::ipc::contract]
#[tauri::command]
pub async fn notifications_send(
    app: AppHandle,
    notification: PluginNotification,
) -> Result<String, CommandError> {
    use tauri_plugin_notification::PermissionState;
    let (title, body) = checked_notification(&notification)?;
    // The plugin's calls block: on mobile they wait for the main thread's
    // answer, so they run on the pool.
    crate::storage::blocking("notifications_send", move || {
        let unavailable = |error: tauri_plugin_notification::Error| {
            CommandError::new("plugin/notification-unavailable", error.to_string())
        };
        let notifications = app.notification();
        if notifications.permission_state().map_err(unavailable)? != PermissionState::Granted {
            return Ok("not-permitted".into());
        }
        let mut builder = notifications
            .builder()
            .id(model::plugin_notification_id(
                &notification.plugin_id,
                &uuid::Uuid::new_v4().to_string(),
            ))
            .title(title)
            .extra("pluginId", &notification.plugin_id);
        if let Some(body) = body {
            builder = builder.body(body);
        }
        if let Some(book_id) = notification.book_id.as_deref().filter(|id| !id.is_empty()) {
            builder = builder.extra("bookId", book_id);
        }
        builder.show().map_err(unavailable)?;
        Ok("sent".into())
    })
    .await
}

/// This device's permission to show notifications: `granted`, `denied` or
/// `prompt`. With `request`, asks the user when the OS still can.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_permission(app: AppHandle, request: bool) -> Result<String, CommandError> {
    use tauri_plugin_notification::PermissionState;
    // On mobile the plugin waits for the main thread's answer, and a request
    // waits for the user to answer the system prompt: the pool, not the runtime.
    crate::storage::blocking("reminders_permission", move || {
        let notifications = app.notification();
        let state = if request {
            notifications.request_permission()
        } else {
            notifications.permission_state()
        }
        .map_err(|error| {
            CommandError::new("reminders/permission-unavailable", error.to_string())
        })?;
        if request {
            // A grant changes what the OS can be handed.
            if let Some(delivery) = app.try_state::<ReminderDelivery>() {
                delivery.poke();
            }
        }
        Ok(match state {
            PermissionState::Granted => "granted",
            PermissionState::Denied => "denied",
            _ => "prompt",
        }
        .into())
    })
    .await
}

/// This device's permission to ring alarm reminders as real alarms:
/// `granted`, `denied`, `prompt` or `unsupported` (desktop, which rings them
/// in its window, and iOS before 26). With `request`, asks the reader: iOS
/// shows its prompt, Android opens the screen where they allow it.
#[crate::ipc::contract]
#[tauri::command]
pub async fn reminders_alarm_permission(
    app: AppHandle,
    request: bool,
) -> Result<String, CommandError> {
    #[cfg(mobile)]
    {
        // JNI on Android, and a wait for the reader's answer on iOS: the pool.
        crate::storage::blocking("reminders_alarm_permission", move || {
            let access = crate::reminders_mobile::alarm_access(&app, request)?;
            if request {
                if let Some(delivery) = app.try_state::<ReminderDelivery>() {
                    delivery.poke();
                }
            }
            Ok(access.as_str().to_owned())
        })
        .await
    }
    #[cfg(desktop)]
    {
        let _ = (app, request);
        Ok("unsupported".into())
    }
}

/// The app came back to the foreground: a permission changed in system
/// settings meanwhile reaches the plan, which nothing else re-plans because
/// nothing was committed.
#[cfg(mobile)]
pub fn on_resumed(app: &AppHandle) {
    if let Some(delivery) = app.try_state::<ReminderDelivery>() {
        delivery.poke();
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    fn missed(title: &str) -> DeliveredOccurrence {
        DeliveredOccurrence {
            reminder_id: title.into(),
            title: title.into(),
            book_id: None,
            at: "2030-01-01T08:00:00.000Z".into(),
        }
    }

    #[test]
    fn missed_notification_lists_each_title_once_and_the_first_few() {
        let some = [missed("Read"), missed("Walk"), missed("Read")];
        assert_eq!(missed_titles(&some, ", "), "Read, Walk");
        let many: Vec<_> = ["a", "b", "c", "d", "e"].into_iter().map(missed).collect();
        assert_eq!(missed_titles(&many, "、"), "a、b、c、d、…");
    }

    #[test]
    fn a_plugin_posts_a_short_titled_notification_or_none() {
        let posted = |plugin: &str, title: &str, body: Option<&str>| {
            checked_notification(&PluginNotification {
                plugin_id: plugin.into(),
                title: title.into(),
                body: body.map(str::to_owned),
                book_id: None,
            })
            .map_err(|error| error.code)
        };
        assert_eq!(
            posted("tts", "  Done ", Some(" All read \n")),
            Ok(("Done".into(), Some("All read".into())))
        );
        assert_eq!(posted("tts", "Done", Some(" ")), Ok(("Done".into(), None)));
        // Counted as the page counts them, in UTF-16 units.
        assert!(posted("tts", &"📖".repeat(120), Some(&"字".repeat(1000))).is_ok());
        for (plugin, title, body) in [
            (" ", "Done", None),
            ("tts", " ", None),
            ("tts", &*("📖".repeat(120) + "."), None),
            ("tts", "Done", Some(&*"字".repeat(1001))),
        ] {
            assert_eq!(
                posted(plugin, title, body),
                Err("plugin/notification-invalid".into())
            );
        }
    }

    #[test]
    fn a_tap_opens_only_what_the_app_posted_and_waits_for_the_page_once() {
        use crate::test_shell::Shell;
        use serde_json::json;
        let opened =
            |extra: serde_json::Value| opened_from_extra(&serde_json::from_value(extra).unwrap());
        for foreign in [
            json!({}),
            json!({ "bookId": "b" }),
            json!({ "missed": false }),
        ] {
            assert_eq!(opened(foreign), None);
        }
        assert!(opened(json!({ "missed": true })).unwrap().missed);
        assert!(opened(json!({ "reading": "stats" })).is_some());
        assert!(opened(json!({ "pluginId": "tts" })).is_some());
        let tap = opened(json!({ "reminderId": "r", "bookId": "b", "missed": "yes" })).unwrap();
        assert!(!tap.missed);

        let shell = Shell::new();
        let take = || shell.call("reminders_take_opened", json!({})).unwrap();
        assert_eq!(take(), json!(null), "delivery has not started");
        park_opened(shell.app(), tap.clone());
        assert_eq!(take(), json!(null));
        shell.app().manage(ReminderDelivery {
            wake: Default::default(),
            opened: Default::default(),
            ringing: Default::default(),
        });
        park_opened(shell.app(), tap);
        assert_eq!(
            take(),
            json!({ "reminderId": "r", "bookId": "b", "missed": false })
        );
        assert_eq!(take(), json!(null));

        let delivery = shell.app().state::<ReminderDelivery>();
        for (id, at) in [("late", "2030-01-02"), ("early", "2030-01-01")] {
            delivery.ringing().push(RingingAlarm {
                reminder_id: id.into(),
                title: id.into(),
                note: None,
                book_id: None,
                at: at.into(),
            });
        }
        let ringing = || {
            let alarms = shell.call("reminders_ringing", json!({})).unwrap();
            let alarms = alarms.as_array().unwrap().iter();
            alarms
                .map(|alarm| alarm["reminderId"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(ringing(), ["early", "late"]);
        shell
            .call("reminders_alarm_stop", json!({ "reminderId": "early" }))
            .unwrap();
        assert_eq!(ringing(), ["late"]);
    }
}
