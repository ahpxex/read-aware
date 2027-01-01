import type { SettingsPort } from "@read-aware/agent";
import { createSettingsDomain } from "@/domain/settings/domain";

/** Agent adapter over the product-owned Settings Domain. */
export function createSettingsPort(): SettingsPort {
  const settings = createSettingsDomain("agent");
  return {
    getSettings: settings.queries.snapshot,
    getSettingOptions: settings.queries.options,
    updateSettings: settings.commands.update,
    resetReading: settings.commands.resetReading,
  };
}
