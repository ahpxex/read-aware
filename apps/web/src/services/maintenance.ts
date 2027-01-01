import { softwareUpdater } from "../features/update/lib/software-update-runtime";
import { HostMaintenanceService } from "./maintenance-controller";
import { workspace } from "./workspace";
import { AppError, type BackupAction } from "@read-aware/core";
import { HostActionFlow } from "./host-action-flow";
import { isTauri } from "../platform/environment";
import { unavailableMaintenanceSurface } from "../platform/maintenance-surfaces";

export const hostConnectionTestFlows = new HostActionFlow<{ action: "test" }, "responded" | "empty">({
  navigate: async (signal, origin) => {
    if (!isTauri()) throw new AppError("ui/unavailable", "Connection testing requires the desktop app");
    await workspace.navigate({ surface: "settings", section: "ai" }, undefined, signal, false, undefined, origin);
  },
  normalize: (input) => {
    if (input?.action !== "test") throw new AppError("ui/invalid-target", "Invalid connection test request");
    return { action: "test" };
  },
  completion: (_action, result) => {
    if (typeof result !== "string") throw new AppError("internal", "Invalid connection test completion");
    return result.trim() ? "responded" : "empty";
  },
});
export const hostBackupFlows = new HostActionFlow<{ action: BackupAction }, "imported" | "exported">({
  navigate: async (signal, origin) => {
    if (!isTauri()) throw new AppError("ui/unavailable", "Backup requires the desktop app");
    await workspace.navigate({ surface: "settings", section: "dataSync" }, undefined, signal, false, undefined, origin);
  },
  normalize: (input) => {
    if (!input || (input.action !== "import" && input.action !== "export"))
      throw new AppError("ui/invalid-target", "Invalid backup action");
    return { action: input.action };
  },
  completion: (action, result) => {
    if (action === "export" && typeof result === "boolean") return result ? "exported" : "cancelled";
    if (action === "import" && result === null) return "cancelled";
    if (action === "import" && result && typeof result === "object") {
      const full = result as Record<string, unknown>;
      if (
        full.format === 2 &&
        typeof full.restoreId === "string" &&
        /^[a-f0-9-]{36}$/.test(full.restoreId) &&
        typeof full.cleanupPending === "boolean" &&
        ["domainRows", "files", "plugins", "credentials"].every(
          (key) => Number.isSafeInteger(full[key]) && (full[key] as number) >= 0,
        )
      )
        return "imported";
    }
    throw new AppError("internal", "Invalid native backup completion");
  },
});
export const hostMaintenance = new HostMaintenanceService({
  requestConnectionTest: (signal, origin) => hostConnectionTestFlows.request({ action: "test" }, signal, origin),
  requestBackup: (action, signal, origin) => hostBackupFlows.request({ action }, signal, origin),
  snapshot: () => softwareUpdater.snapshot(),
  check: (signal, origin) => softwareUpdater.checkForUpdates(signal, origin),
  navigate: (section, signal, origin) =>
    workspace.navigate({ surface: "settings", section }, undefined, signal, false, undefined, origin),
  unavailable: unavailableMaintenanceSurface,
});
