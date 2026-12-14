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
//!
//! Reading notifications are scheduled apart from reminders, each at one
//! instant with its text baked in: `ReadingNotifications.kt` on Android (on a
//! channel of their own), the notification plugin on iOS.
use crate::error::CommandError;
use crate::reminders::ShellStrings;
use read_aware_store::reading_notifications::Notice;
#[cfg(target_os = "android")]
use read_aware_store::reminder_delivery::native_reading_plan;
#[cfg(target_os = "ios")]
use read_aware_store::reminder_delivery::{is_reading_request_id, reading_request_id};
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

#[cfg(target_os = "ios")]
fn trigger(request: &OsRequest) -> Result<Schedule, CommandError> {
    Ok(match request.trigger {
        Trigger::At(at) => Schedule::At {
            date: time::OffsetDateTime::from_unix_timestamp_nanos(at.as_nanosecond())
                .map_err(|error| CommandError::new("reminders/invalid-input", error.to_string()))?,
            repeating: false,
            allow_while_idle: true,
        },
        Trigger::Repeating {
            weekday,
            hour,
            minute,
        } => Schedule::Interval {
            interval: ScheduleInterval {
                weekday: weekday.map(sunday_first_weekday),
                hour: Some(hour as u8),
                minute: Some(minute as u8),
                second: Some(0),
                ..ScheduleInterval::default()
            },
            allow_while_idle: true,
        },
    })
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
    let notifications = app.notification();
    let failed = |error: tauri_plugin_notification::Error| {
        CommandError::new("reminders/schedule-failed", error.to_string())
    };
    let stale: Vec<i32> = notifications
        .pending()
        .map_err(failed)?
        .iter()
        .map(|pending| pending.id())
        .filter(|id| is_reading_request_id(*id))
        .collect();
    if !stale.is_empty() {
        notifications.cancel(stale).map_err(failed)?;
    }
    if !delivery.notifications {
        return Ok(());
    }
    for notice in notices {
        let date = time::OffsetDateTime::from_unix_timestamp_nanos(notice.at.as_nanosecond())
            .map_err(|error| CommandError::new("reminders/invalid-input", error.to_string()))?;
        let mut builder = notifications
            .builder()
            .id(reading_request_id(notice))
            .title(&notice.title)
            .extra("reading", notice.open.target())
            .schedule(Schedule::At {
                date,
                repeating: false,
                allow_while_idle: true,
            });
        if !notice.body.is_empty() {
            builder = builder.body(&notice.body);
        }
        if let Some(book_id) = notice.open.book_id() {
            builder = builder.extra("bookId", book_id);
        }
        builder.show().map_err(failed)?;
    }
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
    // side rejects.)
    let stale: Vec<i32> = notifications
        .pending()
        .map_err(failed)?
        .iter()
        .map(|pending| pending.id())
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
    for request in plan
        .iter()
        .filter(|request| !as_alarms.contains(&request.id))
    {
        let mut builder = notifications
            .builder()
            .id(request.id)
            .title(&request.title)
            .extra("reminderId", &request.reminder_id)
            .schedule(trigger(request)?);
        if let Some(body) = &request.body {
            builder = builder.body(body);
        }
        if let Some(book_id) = &request.book_id {
            builder = builder.extra("bookId", book_id);
        }
        builder.show().map_err(failed)?;
        posted += 1;
    }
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
    free: extern "C" fn(*mut std::ffi::c_char),
}

#[cfg(target_os = "ios")]
static ALARM_BRIDGE: std::sync::OnceLock<AlarmBridge> = std::sync::OnceLock::new();

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn ra_register_alarm_bridge(
    access: extern "C" fn(bool) -> i32,
    replace: extern "C" fn(*const std::ffi::c_char) -> *mut std::ffi::c_char,
    free: extern "C" fn(*mut std::ffi::c_char),
) {
    let _ = ALARM_BRIDGE.set(AlarmBridge {
        access,
        replace,
        free,
    });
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
    let answer = (bridge.replace)(payload.as_ptr());
    if answer.is_null() {
        return Err(CommandError::new(
            "reminders/schedule-failed",
            "The alarm bridge gave no answer",
        ));
    }
    let text = unsafe { std::ffi::CStr::from_ptr(answer) }
        .to_string_lossy()
        .into_owned();
    (bridge.free)(answer);
    native_alarm_answer(&text)
}
