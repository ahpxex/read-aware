/**
 * RemindersPort — the agent's view of the reader's reminders, over the host
 * reminders domain with origin "agent".
 */
import type { RemindersPort } from "@read-aware/agent";
import {
  createReminder,
  listReminders,
  removeReminder,
  setReminderEnabled,
  updateReminder,
} from "../../../../domain/reminders";

export function createRemindersPort(): RemindersPort {
  return {
    list: () => listReminders(),
    create: (fields) => createReminder(fields, "agent"),
    update: (id, fields) => updateReminder(String(id), fields, "agent"),
    setEnabled: (id, enabled) => setReminderEnabled(String(id), enabled, "agent"),
    remove: (id) => removeReminder(String(id), "agent"),
  };
}
