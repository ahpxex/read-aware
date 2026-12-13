/**
 * Whether this device rings reminders (`general.receiveReminders`, a device
 * setting the native shell reads), written through the settings domain.
 */
import { useState } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { createSettingsDomain } from "../../../domain/settings/domain";
import { describeError } from "../../../i18n/describe-error";
import { createLogger } from "../../../platform/logger";
import { generalSettingsAtom } from "../../../state/ui";

const settings = createSettingsDomain("user");
const log = createLogger("reminders");

export function useReceiveReminders() {
  const receive = useAtomValue(generalSettingsAtom).receiveReminders;
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const set = async (value: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await settings.commands.update([{ path: "general.receiveReminders", value }]);
    } catch (error) {
      log.error("Saving whether this device rings reminders failed", error);
      toast({ variant: "destructive", description: describeError(error).body });
    } finally {
      setBusy(false);
    }
  };

  return { receive, busy, set };
}
