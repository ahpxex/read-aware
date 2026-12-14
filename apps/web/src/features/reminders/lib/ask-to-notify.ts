/**
 * Ask for the permission to notify the first time it would matter — saving a
 * reminder, turning a reading notification on — never at launch, and only
 * while the OS still can ask. The panel shows the answer either way.
 */
import { createLogger } from "../../../platform/logger";
import { reminderDelivery } from "../../../platform/reminder-delivery";
import { refreshReminders } from "./reminders-store";

const log = createLogger("reminders");

export async function askToNotify(): Promise<void> {
  try {
    if ((await reminderDelivery.permission()) === "prompt") await reminderDelivery.permission(true);
  } catch (error) {
    // What asked is saved either way; the panel shows the permission state.
    log.warn("Asking for notification permission failed", error);
  }
  await refreshReminders();
}
