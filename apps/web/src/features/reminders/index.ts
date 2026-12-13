/**
 * The reminders feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// Settings → Reminders.
export { RemindersPanel } from "./components/RemindersPanel";
// App-level: a desktop alarm rings in the window; a tapped notification opens its book or the reminders.
export { AlarmRinger } from "./components/AlarmRinger";
export { useReminderShell } from "./hooks/useReminderShell";
