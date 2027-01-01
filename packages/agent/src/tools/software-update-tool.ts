import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RuntimeDeps } from "../ports";
import { textResult } from "./tool-result";
import { bool, obj, opt } from "@earendil-works/pi-schema";

export function buildSoftwareUpdateTool(deps: RuntimeDeps): AgentTool {
  return {
    name: "get_software_update",
    label: "Software update status",
    description:
      "Read the host updater state and selected/last-checked channels without network access. Set check:true only when the user requests a fresh check of the host release feed. A failed check throws; it never means up to date. Unsupported platforms cannot check. Current version can be unknown. No download, install, restart, credentials, logs or custom URL access. Cancellation does not stop another caller's shared check.",
    parameters: obj({ check: opt(bool()) }),
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const result = (params as { check?: boolean }).check
        ? await deps.maintenance.checkForUpdates(signal)
        : await deps.maintenance.snapshot();
      signal?.throwIfAborted();
      return textResult(result);
    },
  };
}
