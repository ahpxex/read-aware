//! Mobile reminder delivery: the OS rings the plan with the app closed
//! (reminders.rs decides when the plan changed).
//!
//! An alarm reminder rings as a real alarm where the platform allows the app
//! to set one; without that permission, or past the platform's limit, it
//! rings as an ordinary reminder notification instead.
//!
//! - Android: `ReminderAlarms.kt` schedules every reminder. Alarms use
//!   `AlarmManager.setAlarmClock` (exact, through Doze, ringing on the alarm
//!   stream until stopped or snoozed); plain reminders post a notification,
//!   exact unless the reader turned exact alarms off (only Android 12 lets
//!   them: 13+ holds `USE_EXACT_ALARM`). It keeps the plan it was handed
//!   and re-arms it after a reboot, an update or a clock change and works out
//!   each repeat itself, with the app not running. (The notification plugin's
//!   scheduled requests survive none of that: it records only batches, so a
//!   reboot drops them and its `pending()` cannot list them to withdraw.)
//! - iOS: AlarmKit (iOS 26, `ReminderAlarms.swift`) rings alarms; the
//!   notification plugin schedules the rest, which iOS keeps across reboots.
//!   What the plugin cannot do there, `ReminderAlarms.swift` does: list the
//!   pending requests (the plugin's listing fails to decode as soon as there
//!   is one) and present and open the app's notifications (the plugin's
//!   delegate crashes on any scheduled before launch and drops the extras a
//!   tap needs).
//!
//! Reading notifications are scheduled apart from reminders, each at one
//! instant with its text baked in: `ReadingNotifications.kt` on Android (on a
//! channel of their own), `ReminderAlarms.swift` on iOS, which schedules every
//! notification that comes once (the plugin reads its instant as local time).
use crate::error::CommandError;
use crate::reminders::ShellStrings;
use read_aware_store::reading_notifications::Notice;
#[cfg(target_os = "android")]
use read_aware_store::reminder_delivery::native_reading_plan;
#[cfg(target_os = "ios")]
use read_aware_store::reminder_delivery::{
    is_reading_request_id, native_notifications, NativeNotification,
};
#[cfg(target_os = "ios")]
use read_aware_store::reminder_delivery::{is_reminder_request_id, sunday_first_weekday, Trigger};
use read_aware_store::reminder_delivery::{
    native_alarm_answer, native_alarm_plan, AlarmLabels, OsRequest,
};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;
#[cfg(target_os = "ios")]
use tauri_plugin_notification::{Schedule, ScheduleInterval};

/// Whether this device lets the app set alarms: the reader's answer, or
/// `Unsupported` where there is nothing to ask (iOS before 26).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlarmAccess {
    Granted,
    Prompt,
    Denied,
    Unsupported,
}

impl AlarmAccess {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Granted => "granted",
            Self::Prompt => "prompt",
            Self::Denied => "denied",
            Self::Unsupported => "unsupported",
        }
    }

    fn from_code(code: i32) -> Self {
        match code {
            2 => Self::Granted,
            1 => Self::Denied,
            0 => Self::Prompt,
            _ => Self::Unsupported,
        }
    }
}

/// What the OS may be handed now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Delivery {
    /// The app may post notifications.
    pub notifications: bool,
    /// Alarm reminders can ring as real alarms.
    pub alarms: bool,
}

impl Delivery {
    pub fn read(app: &AppHandle) -> Self {
        use tauri_plugin_notification::PermissionState;
        let notifications = matches!(
            app.notification().permission_state(),
            Ok(PermissionState::Granted)
        );
        let access = match alarm_access(app, false) {
            Ok(access) => access,
            Err(error) => {
                log::warn!("alarm permission unreadable; alarms ring as notifications: {error}");
                AlarmAccess::Unsupported
            }
        };
        // Android rings its alarm through a notification of its own.
        let alarms = access == AlarmAccess::Granted && (cfg!(target_os = "ios") || notifications);
        Self {
            notifications,
            alarms,
        }
    }

    /// Whether anything can ring here at all.
    pub fn any(self) -> bool {
        self.notifications || self.alarms
    }

    /// What the plan was made under, for its fingerprint: a permission
    /// granted in system settings or another language re-plans.
    pub fn context(self, strings: &ShellStrings) -> String {
        format!(
            "notifications={};alarms={};{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
            self.notifications,
            self.alarms,
            strings.alarm_stop,
            strings.alarm_snooze,
            strings.alarm_snooze_minutes,
            strings.alarm_channel,
            strings.reminder_channel,
        )
    }
}

/// This build's app-link scheme, from the deep-link plugin's mobile config
/// (the dev build registers its own, so links never reach the release app).
fn app_link_scheme(app: &AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("deep-link")
        .and_then(|config| config["mobile"][0]["scheme"][0].as_str())
        .unwrap_or("readaware")
        .to_owned()
}

/// A one-off reminder for iOS's own scheduler.
#[cfg(target_os = "ios")]
fn native_reminder(request: &OsRequest, at: jiff::Timestamp) -> NativeNotification {
    let mut extra = std::collections::BTreeMap::new();
    extra.insert("reminderId".to_owned(), request.reminder_id.clone());
    if let Some(book_id) = &request.book_id {
        extra.insert("bookId".to_owned(), book_id.clone());
    }
    NativeNotification {
        id: request.id,
        at: at.as_millisecond(),
        title: request.title.clone(),
        body: request.body.clone(),
        extra,
    }
}

fn labels(strings: &ShellStrings) -> AlarmLabels {
    AlarmLabels {
        stop: strings.alarm_stop.clone(),
        snooze: strings.alarm_snooze.clone(),
        snooze_minutes: strings.alarm_snooze_minutes,
        channel: strings.alarm_channel.clone(),
        reminder_channel: strings.reminder_channel.clone(),
    }
}

/// Replace everything this app has scheduled with `plan`, under `delivery`.
#[cfg(target_os = "android")]
pub fn schedule(
    app: &AppHandle,
    plan: &[OsRequest],
    delivery: Delivery,
    strings: &ShellStrings,
) -> Result<(), CommandError> {
    // Every reminder rings through a notification here, alarms included; the
    // native side arms each as an alarm or a plain reminder by the alarm
    // permission it has when arming. An empty list clears them all.
    let requests: Vec<&OsRequest> = if delivery.notifications {
        plan.iter().collect()
    } else {
        Vec::new()
    };
    let payload = native_alarm_plan(
        &requests,
        &labels(strings),
        &format!("{}://reminder", app_link_scheme(app)),
    );
    let fallback = replace_alarms(app, &payload)?;
    let alarms = requests
        .iter()
        .filter(|request| request.alarm && delivery.alarms && !fallback.contains(&request.id))
        .count();
    log::info!(
        "scheduled {} reminder(s) with the OS, {alarms} as alarms",
        requests.len()
    );
    Ok(())
}

/// Replace the reading notifications scheduled on Android with `notices`
/// (none when notifications are not allowed).
#[cfg(target_os = "android")]
pub fn schedule_reading(
    app: &AppHandle,
    notices: &[Notice],
    delivery: Delivery,
    strings: &ShellStrings,
) -> Result<(), CommandError> {
    let notices = if delivery.notifications { notices } else { &[] };
    let payload = native_reading_plan(notices, &strings.reading.channel, &app_link_scheme(app));
    native_alarm_answer(&call_activity("replaceReadingNotifications", &payload)?)?;
    log::info!(
        "scheduled {} reading notification(s) with the OS",
        notices.len()
    );
    Ok(())
}

/// Replace the reading notifications iOS holds with `notices` (none when
/// notifications are not allowed). Only the reading range is withdrawn:
/// reminders and plugins' notifications stay.
#[cfg(target_os = "ios")]
pub fn schedule_reading(
    app: &AppHandle,
    notices: &[Notice],
    delivery: Delivery,
    _strings: &ShellStrings,
) -> Result<(), CommandError> {
    let stale: Vec<i32> = pending_ids()?
        .into_iter()
        .filter(|id| is_reading_request_id(*id))
        .collect();
    if !stale.is_empty() {
        app.notification()
            .cancel(stale)
            .map_err(|error| CommandError::new("reminders/schedule-failed", error.to_string()))?;
    }
    if !delivery.notifications {
        return Ok(());
    }
    let notices: Vec<NativeNotification> =
        notices.iter().map(NativeNotification::reading).collect();
    schedule_native(&notices)?;
    log::info!(
        "scheduled {} reading notification(s) with the OS",
        notices.len()
    );
    Ok(())
}

/// Replace everything this app has scheduled with `plan`, under `delivery`.
#[cfg(target_os = "ios")]
pub fn schedule(
    app: &AppHandle,
    plan: &[OsRequest],
    delivery: Delivery,
    strings: &ShellStrings,
) -> Result<(), CommandError> {
    use std::collections::HashSet;
    // Alarms first; what AlarmKit does not take rings as a notification. An
    // empty list still clears the ones set before.
    let alarms: Vec<&OsRequest> = if delivery.alarms {
        plan.iter().filter(|request| request.alarm).collect()
    } else {
        Vec::new()
    };
    let payload = native_alarm_plan(
        &alarms,
        &labels(strings),
        &format!("{}://reminder", app_link_scheme(app)),
    );
    let as_alarms: HashSet<i32> = match replace_alarms(app, &payload) {
        Ok(fallback) => {
            if !fallback.is_empty() {
                log::warn!(
                    "{} alarm(s) could not be set; they ring as notifications",
                    fallback.len()
                );
            }
            alarms
                .iter()
                .map(|request| request.id)
                .filter(|id| !fallback.contains(id))
                .collect()
        }
        Err(error) => {
            log::error!("alarms could not be set; they ring as notifications: {error}");
            HashSet::new()
        }
    };

    let notifications = app.notification();
    let failed = |error: tauri_plugin_notification::Error| {
        CommandError::new("reminders/schedule-failed", error.to_string())
    };
    // Withdraw the reminder requests iOS still holds, by id: a plugin's
    // notifications are in their own id range and stay, and delivered ones are
    // not pending. (The plugin's `cancel_all` sends no arguments, which its iOS
    // side rejects, and its `pending()` cannot be read there: see
    // `pending_ids`.)
    let stale: Vec<i32> = pending_ids()?
        .into_iter()
        .filter(|id| is_reminder_request_id(*id))
        .collect();
    if !stale.is_empty() {
        notifications.cancel(stale).map_err(failed)?;
    }
    if !delivery.notifications {
        log::info!(
            "set {} alarm(s); notifications are not allowed",
            as_alarms.len()
        );
        return Ok(());
    }
    let mut posted = 0;
    // A one-off goes to the app's own scheduler, which keeps its instant
    // (`schedule_native`); a repeating one to the plugin's calendar trigger.
    let mut once = Vec::new();
    for request in plan
        .iter()
        .filter(|request| !as_alarms.contains(&request.id))
    {
        let (weekday, hour, minute) = match request.trigger {
            Trigger::At(at) => {
                once.push(native_reminder(request, at));
                continue;
            }
            Trigger::Repeating {
                weekday,
                hour,
                minute,
            } => (weekday, hour, minute),
        };
        let mut builder = notifications
            .builder()
            .id(request.id)
            .title(&request.title)
            .extra("reminderId", &request.reminder_id)
            .schedule(Schedule::Interval {
                interval: ScheduleInterval {
                    weekday: weekday.map(sunday_first_weekday),
                    hour: Some(hour as u8),
                    minute: Some(minute as u8),
                    second: Some(0),
                    ..ScheduleInterval::default()
                },
                allow_while_idle: true,
            });
        if let Some(body) = &request.body {
            builder = builder.body(body);
        }
        if let Some(book_id) = &request.book_id {
            builder = builder.extra("bookId", book_id);
        }
        builder.show().map_err(failed)?;
        posted += 1;
    }
    schedule_native(&once)?;
    posted += once.len();
    log::info!(
        "scheduled {posted} reminder notification(s) and {} alarm(s) with the OS",
        as_alarms.len()
    );
    Ok(())
}

// ── Android ─────────────────────────────────────────────────────────────────

/// This device's alarm permission; with `request`, opens the system screen
/// where the reader allows it (only Android 12 can be without it) and
/// answers what it is now. It blocks on JNI: call it off the async runtime.
#[cfg(target_os = "android")]
pub fn alarm_access(_app: &AppHandle, request: bool) -> Result<AlarmAccess, CommandError> {
    let method = if request {
        "requestReminderAlarmPermission"
    } else {
        "reminderAlarmPermission"
    };
    let unavailable =
        |detail: String| CommandError::new("reminders/permission-unavailable", detail);
    crate::android_jni::with_activity(|env, activity| {
        Some(
            env.call_method(activity, method, "()I", &[])
                .and_then(|value| value.i())
                .map_err(|error| unavailable(crate::android_jni::take_failure(env, error))),
        )
    })
    .unwrap_or_else(|| Err(unavailable("The Android activity is not reachable".into())))
    .map(AlarmAccess::from_code)
}

#[cfg(target_os = "android")]
fn replace_alarms(_app: &AppHandle, payload: &str) -> Result<Vec<i32>, CommandError> {
    native_alarm_answer(&call_activity("replaceReminderAlarms", payload)?)
}

/// Calls one of MainActivity's `(String) -> String` scheduler methods with a
/// plan and answers what it returned. It blocks on JNI.
#[cfg(target_os = "android")]
fn call_activity(method: &str, payload: &str) -> Result<String, CommandError> {
    let failed = |detail: String| CommandError::new("reminders/schedule-failed", detail);
    crate::android_jni::with_activity(|env, activity| {
        let answer = (|| {
            let payload = env.new_string(payload)?;
            let answer = env
                .call_method(
                    activity,
                    method,
                    "(Ljava/lang/String;)Ljava/lang/String;",
                    &[jni::objects::JValue::Object(&payload)],
                )?
                .l()?;
            Ok(String::from(
                env.get_string(&jni::objects::JString::from(answer))?,
            ))
        })();
        Some(answer.map_err(|error| failed(crate::android_jni::take_failure(env, error))))
    })
    .unwrap_or_else(|| Err(failed("The Android activity is not reachable".into())))
}

// ── iOS ─────────────────────────────────────────────────────────────────────

/// The AlarmKit bridge (`ReminderAlarms.swift`), registered at load time by
/// `ReminderAlarmBridge.m`: release builds strip the export table a runtime
/// symbol lookup would need, as with the other bridges.
#[cfg(target_os = "ios")]
struct AlarmBridge {
    /// -1 unsupported, 0 not asked, 1 denied, 2 authorized; `true` asks first.
    access: extern "C" fn(bool) -> i32,
    /// Takes the plan's JSON; answers `{"fallback":[…]}` or `{"error":…}`.
    replace: extern "C" fn(*const std::ffi::c_char) -> *mut std::ffi::c_char,
    /// Releases what `replace` and `pending` answered.
    free: extern "C" fn(*mut std::ffi::c_char),
    /// The ids of the app's pending notification requests, a JSON array.
    pending: extern "C" fn() -> *mut std::ffi::c_char,
    /// Takes `native_notifications`; answers `{"scheduled":n}` or `{"error":…}`.
    schedule: extern "C" fn(*const std::ffi::c_char) -> *mut std::ffi::c_char,
    /// Makes the app the notification center's delegate, handing each tap's
    /// extras (JSON) to the function given.
    route: extern "C" fn(NotificationOpened),
}

#[cfg(target_os = "ios")]
type NotificationOpened = extern "C" fn(*const std::ffi::c_char);

#[cfg(target_os = "ios")]
static ALARM_BRIDGE: std::sync::OnceLock<AlarmBridge> = std::sync::OnceLock::new();

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn ra_register_alarm_bridge(
    access: extern "C" fn(bool) -> i32,
    replace: extern "C" fn(*const std::ffi::c_char) -> *mut std::ffi::c_char,
    free: extern "C" fn(*mut std::ffi::c_char),
    pending: extern "C" fn() -> *mut std::ffi::c_char,
    schedule: extern "C" fn(*const std::ffi::c_char) -> *mut std::ffi::c_char,
    route: extern "C" fn(NotificationOpened),
) {
    let _ = ALARM_BRIDGE.set(AlarmBridge {
        access,
        replace,
        free,
        pending,
        schedule,
        route,
    });
}

/// What the bridge answered, released.
#[cfg(target_os = "ios")]
fn bridge_answer(
    bridge: &AlarmBridge,
    answer: *mut std::ffi::c_char,
    what: &str,
) -> Result<String, CommandError> {
    if answer.is_null() {
        return Err(CommandError::new(
            "reminders/schedule-failed",
            format!("The alarm bridge gave no answer for {what}"),
        ));
    }
    let text = unsafe { std::ffi::CStr::from_ptr(answer) }
        .to_string_lossy()
        .into_owned();
    (bridge.free)(answer);
    Ok(text)
}

/// The ids of the notification requests iOS still holds for the app. Not the
/// plugin's `pending()`: its iOS side leaves out the `schedule` its Rust
/// side requires, so it fails whenever anything is pending.
#[cfg(target_os = "ios")]
fn pending_ids() -> Result<Vec<i32>, CommandError> {
    let bridge = ALARM_BRIDGE.get().ok_or_else(|| {
        CommandError::new(
            "reminders/schedule-failed",
            "The alarm bridge is not linked",
        )
    })?;
    let text = bridge_answer(bridge, (bridge.pending)(), "the pending notifications")?;
    let ids: Vec<i64> = serde_json::from_str(&text).map_err(|error| {
        CommandError::new(
            "reminders/schedule-failed",
            format!("unreadable pending notifications: {error}"),
        )
    })?;
    // Another id cannot be one of the app's ranges.
    Ok(ids
        .into_iter()
        .filter_map(|id| i32::try_from(id).ok())
        .collect())
}

/// Schedule notifications that each come once, at their instant, through
/// the app's own scheduler: the plugin's `Schedule::At` reads the instant's
/// UTC time as local time, so a notice came hours early or was refused.
#[cfg(target_os = "ios")]
fn schedule_native(notifications: &[NativeNotification]) -> Result<(), CommandError> {
    if notifications.is_empty() {
        return Ok(());
    }
    let bridge = ALARM_BRIDGE.get().ok_or_else(|| {
        CommandError::new(
            "reminders/schedule-failed",
            "The alarm bridge is not linked",
        )
    })?;
    let payload = std::ffi::CString::new(native_notifications(notifications))
        .map_err(|error| CommandError::internal(error.to_string()))?;
    let text = bridge_answer(
        bridge,
        (bridge.schedule)(payload.as_ptr()),
        "the notifications",
    )?;
    let answer: serde_json::Value = serde_json::from_str(&text).map_err(|error| {
        CommandError::new(
            "reminders/schedule-failed",
            format!("unreadable scheduler answer: {error}"),
        )
    })?;
    match answer.get("error").and_then(|error| error.as_str()) {
        Some(error) => Err(CommandError::new("reminders/schedule-failed", error)),
        None => Ok(()),
    }
}

#[cfg(target_os = "ios")]
static TAP_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// Open what the app's notifications point to when tapped (iOS). Call it
/// from setup, after the notification plugin loaded: it takes over the
/// notification center's delegate, which launch must have set for a tap that
/// launched the app.
#[cfg(target_os = "ios")]
pub fn route_taps(app: &AppHandle) {
    let _ = TAP_APP.set(app.clone());
    match ALARM_BRIDGE.get() {
        Some(bridge) => (bridge.route)(notification_opened),
        None => log::warn!("the alarm bridge is not linked; notification taps will not open"),
    }
}

#[cfg(target_os = "ios")]
extern "C" fn notification_opened(extra: *const std::ffi::c_char) {
    if extra.is_null() {
        return;
    }
    let text = unsafe { std::ffi::CStr::from_ptr(extra) }.to_string_lossy();
    let extra: std::collections::HashMap<String, serde_json::Value> =
        match serde_json::from_str(&text) {
            Ok(extra) => extra,
            Err(error) => {
                log::warn!("a tapped notification's extras are unreadable: {error}");
                return;
            }
        };
    let (Some(app), Some(opened)) = (TAP_APP.get(), crate::reminders::opened_from_extra(&extra))
    else {
        return;
    };
    crate::reminders::park_opened(app, opened);
}

/// AlarmKit's authorization; with `request`, asks the reader first. It waits
/// for their answer: call it off the async runtime and the main thread.
#[cfg(target_os = "ios")]
pub fn alarm_access(_app: &AppHandle, request: bool) -> Result<AlarmAccess, CommandError> {
    Ok(ALARM_BRIDGE
        .get()
        .map_or(AlarmAccess::Unsupported, |bridge| {
            AlarmAccess::from_code((bridge.access)(request))
        }))
}

#[cfg(target_os = "ios")]
fn replace_alarms(_app: &AppHandle, payload: &str) -> Result<Vec<i32>, CommandError> {
    let Some(bridge) = ALARM_BRIDGE.get() else {
        return Err(CommandError::new(
            "reminders/schedule-failed",
            "The alarm bridge is not linked",
        ));
    };
    let payload = std::ffi::CString::new(payload)
        .map_err(|error| CommandError::internal(error.to_string()))?;
    let text = bridge_answer(bridge, (bridge.replace)(payload.as_ptr()), "the alarms")?;
    native_alarm_answer(&text)
}
