//! Mobile reminder delivery: the OS scheduler rings the plan with the app
//! closed (reminders.rs decides when the plan changed).
use crate::error::CommandError;
use read_aware_store::reminder_delivery::{sunday_first_weekday, OsRequest, Trigger};
use tauri::AppHandle;
use tauri_plugin_notification::{NotificationExt, Schedule, ScheduleInterval};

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

/// Replace every pending reminder request with `plan`.
pub fn schedule(app: &AppHandle, plan: &[OsRequest]) -> Result<(), CommandError> {
    let notifications = app.notification();
    let failed = |error: tauri_plugin_notification::Error| {
        CommandError::new("reminders/schedule-failed", error.to_string())
    };
    // Reminders are the only notifications this app schedules ahead; shown
    // ones (a plugin's) are not pending and stay.
    notifications.cancel_all().map_err(failed)?;
    for request in plan {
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
    }
    log::info!("scheduled {} reminder request(s) with the OS", plan.len());
    Ok(())
}
