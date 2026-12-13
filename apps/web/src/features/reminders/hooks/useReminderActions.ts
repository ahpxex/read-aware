/**
 * The reader's reminder commands, each reporting its own failure: a toast
 * with the localized reason, the raw error in the log. Saving asks for the
 * permission to notify the first time it would matter, not at launch.
 */
import { useToast } from "@read-aware/ui";
import type { Reminder, ReminderFields } from "@read-aware/core";
import { createReminder, removeReminder, setReminderEnabled, updateReminder } from "../../../domain/reminders";
import { describeError } from "../../../i18n/describe-error";
import { createLogger } from "../../../platform/logger";
import { reminderDelivery } from "../../../platform/reminder-delivery";
import { refreshReminders } from "../lib/reminders-store";

const log = createLogger("reminders");

export function useReminderActions() {
  const { toast } = useToast();

  const fail = (what: string, error: unknown) => {
    log.error(`${what} failed`, error);
    toast({ variant: "destructive", description: describeError(error).body });
  };

  const askToNotify = async () => {
    try {
      if ((await reminderDelivery.permission()) === "prompt") await reminderDelivery.permission(true);
    } catch (error) {
      // The reminder is saved either way; the panel shows the permission state.
      log.warn("Asking for notification permission failed", error);
    }
    await refreshReminders();
  };

  return {
    /** Create (no `id`) or update; resolves to the saved reminder, or null after reporting why not. */
    async save(fields: ReminderFields, id?: string): Promise<Reminder | null> {
      try {
        const saved = id ? await updateReminder(id, fields) : await createReminder(fields);
        await askToNotify();
        return saved;
      } catch (error) {
        fail(id ? "Updating a reminder" : "Creating a reminder", error);
        return null;
      }
    },
    async setEnabled(id: string, enabled: boolean): Promise<void> {
      try {
        await setReminderEnabled(id, enabled);
        if (enabled) await askToNotify();
      } catch (error) {
        fail("Switching a reminder", error);
      }
    },
    async remove(id: string): Promise<boolean> {
      try {
        await removeReminder(id);
        return true;
      } catch (error) {
        fail("Removing a reminder", error);
        return false;
      }
    },
    async clearMissed(): Promise<void> {
      try {
        await reminderDelivery.clearMissed();
        await refreshReminders();
      } catch (error) {
        fail("Clearing missed reminders", error);
      }
    },
    async requestPermission(): Promise<void> {
      try {
        await reminderDelivery.permission(true);
      } catch (error) {
        fail("Asking for notification permission", error);
      }
      await refreshReminders();
    },
    /** iOS asks in place; Android opens its settings, and the answer shows
     * when the reader comes back (the store re-reads on focus). */
    async requestAlarmPermission(): Promise<void> {
      try {
        await reminderDelivery.alarmPermission(true);
      } catch (error) {
        fail("Asking for alarm permission", error);
      }
      await refreshReminders();
    },
  };
}
