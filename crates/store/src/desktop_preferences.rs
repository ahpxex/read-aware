//! The general-preferences record the desktop host publishes to the OS
//! (launch at startup, file associations). Pure model: parsing only; the OS
//! side effects stay in the desktop app.
use crate::error::CommandError;

pub const GENERAL_KEY: &str = "read-aware-general-settings";
/// Whether a running plugin provides reminders on this device (`true` or
/// `false`, written by the webview as plugins start and stop). Reminders and
/// reading notifications are a plugin's feature: without one running, this
/// device neither rings reminders nor sends reading notifications.
pub const REMINDERS_PROVIDER_KEY: &str = "device:reminders-provider";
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

impl DesktopPreferences {
    /// These preferences as delivery applies them: with no plugin providing
    /// reminders, nothing rings and no reading notification is sent.
    #[must_use]
    pub fn with_reminders_provided(mut self, provided: bool) -> Self {
        if !provided {
            self.receive_reminders = false;
            self.reading_notifications = false;
        }
        self
    }
}

/// The `REMINDERS_PROVIDER_KEY` value. Absent or unreadable reads as provided,
/// so a device keeps ringing until the webview has said otherwise (an install
/// from before the key existed, or a first launch before plugins start).
#[must_use]
pub fn parse_reminders_provided(value: Option<&str>) -> bool {
    value.is_none_or(|value| value.trim() != "false")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reminders_are_provided_until_the_webview_says_otherwise() {
        assert!(parse_reminders_provided(None));
        assert!(parse_reminders_provided(Some("true")));
        assert!(parse_reminders_provided(Some("not json")));
        assert!(!parse_reminders_provided(Some("false")));
        assert!(!parse_reminders_provided(Some(" false\n")));
    }

    #[test]
    fn without_a_provider_nothing_rings_and_no_reading_notification_goes_out() {
        let off = DesktopPreferences::default().with_reminders_provided(false);
        assert!(!off.receive_reminders);
        assert!(!off.reading_notifications);
        // What the reader chose for each kind is kept for when a provider returns.
        assert!(off.reading_daily_summary);
        let on = DesktopPreferences::default().with_reminders_provided(true);
        assert!(on.receive_reminders);
        assert!(on.reading_notifications);
    }
}
