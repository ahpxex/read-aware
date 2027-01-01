import { softwareUpdater } from "../features/update/lib/software-update-runtime";
import { HostMaintenanceService } from "./maintenance-controller";
import { workspace } from "./workspace";
import { unavailableMaintenanceSurface } from "../platform/maintenance-surfaces";

export const hostMaintenance = new HostMaintenanceService({
  snapshot: () => softwareUpdater.snapshot(),
  check: (signal, origin) => softwareUpdater.checkForUpdates(signal, origin),
  navigate: (section, signal, origin) =>
    workspace.navigate({ surface: "settings", section }, undefined, signal, false, undefined, origin),
  unavailable: unavailableMaintenanceSurface,
});
