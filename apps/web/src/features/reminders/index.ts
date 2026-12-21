/**
 * The reminders feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Reminders themselves — the
 * list, the editor, reading notifications and the Agent's tools — are the
 * built-in Reminders plugin's (plugins/reminders); what stays in the app is
 * delivery: the window's alarm and following a tapped notification.
 */

// App-level: a desktop alarm rings in the window; a tapped notification opens its book or the reminders.
export { AlarmRinger } from "./components/AlarmRinger";
export { useReminderShell } from "./hooks/useReminderShell";
