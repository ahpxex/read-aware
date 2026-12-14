//! The general-preferences record the desktop host publishes to the OS
//! (launch at startup, file associations). Pure model: parsing only; the OS
//! side effects stay in the desktop app.
use crate::error::CommandError;

pub const GENERAL_KEY: &str = "read-aware-general-settings";
/// When reading notifications come unless the reader picks another time.
pub const DEFAULT_READING_NOTIFICATION_TIME: &str = "21:00";

#[derive(serde::Deserialize, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct DesktopPreferences {
    pub launch_at_startup: bool,
    pub file_associations: bool,
    /// Whether this device rings reminders (reminder_delivery.rs).
    pub receive_reminders: bool,
    /// Desktop: closing the window keeps the app running in the menu bar /
    /// system tray, so reminders still ring.
    pub keep_running_in_background: bool,
    /// Reading notifications on this device (reading_notifications.rs): the
    /// switch for all of them, then each kind, and the local time they come.
    pub reading_notifications: bool,
    pub reading_daily_summary: bool,
    pub reading_weekly_review: bool,
    pub reading_idle_nudge: bool,
    /// `HH:MM`; an unreadable value falls back to the default.
    pub reading_notification_time: String,
}

impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            launch_at_startup: false,
            file_associations: true,
            receive_reminders: true,
            keep_running_in_background: false,
            reading_notifications: true,
            reading_daily_summary: true,
            reading_weekly_review: true,
            reading_idle_nudge: true,
            reading_notification_time: DEFAULT_READING_NOTIFICATION_TIME.into(),
        }
    }
}

pub fn parse(value: Option<&str>) -> Result<DesktopPreferences, CommandError> {
    value.map_or_else(
        || Ok(DesktopPreferences::default()),
        |value| {
            let parsed: serde_json::Value = serde_json::from_str(value).map_err(|error| {
                CommandError::new(
                    "plugin/invalid-argument",
                    format!("Invalid general settings: {error}"),
                )
            })?;
            if !parsed.is_object() {
                return Err(CommandError::new(
                    "plugin/invalid-argument",
                    "General settings must be an object",
                ));
            }
            serde_json::from_value(parsed).map_err(|error| {
                CommandError::new(
                    "plugin/invalid-argument",
                    format!("Invalid desktop preferences: {error}"),
                )
            })
        },
    )
}
