/**
 * This device's reading notifications (`general.reading*`, device settings
 * the native shell reads), written through the settings domain. Turning one
 * on asks for the permission to notify while the OS still can.
 */
import { useState } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { createSettingsDomain } from "../../../domain/settings/domain";
import { describeError } from "../../../i18n/describe-error";
import { createLogger } from "../../../platform/logger";
import { generalSettingsAtom } from "../../../state/ui";
import { askToNotify } from "../lib/ask-to-notify";

const settings = createSettingsDomain("user");
const log = createLogger("reminders");

/** The switches: all of them, then each kind. */
export type ReadingNotificationSwitch =
  | "readingNotifications"
  | "readingDailySummary"
  | "readingWeeklyReview"
  | "readingIdleNudge";

export function useReadingNotifications() {
  const general = useAtomValue(generalSettingsAtom);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const save = async (path: string, value: boolean | string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await settings.commands.update([{ path, value }]);
      return true;
    } catch (error) {
      log.error("Saving a reading notification setting failed", error);
      toast({ variant: "destructive", description: describeError(error).body });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const enabled = general.readingNotifications;
  return {
    enabled,
    daily: general.readingDailySummary,
    weekly: general.readingWeeklyReview,
    idle: general.readingIdleNudge,
    time: general.readingNotificationTime,
    /** Something would be sent here: it needs the permission to notify. */
    active: enabled && (general.readingDailySummary || general.readingWeeklyReview || general.readingIdleNudge),
    busy,
    async set(name: ReadingNotificationSwitch, value: boolean): Promise<void> {
      if ((await save(`general.${name}`, value)) && value) await askToNotify();
    },
    async setTime(time: string): Promise<void> {
      await save("general.readingNotificationTime", time);
    },
  };
}
