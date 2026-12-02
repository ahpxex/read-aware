import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RuntimeDeps } from "../ports";
import { textResult } from "./tool-result";
import { obj } from "@earendil-works/pi-schema";

export function buildEnvironmentTools(deps: RuntimeDeps): AgentTool[] {
  return [
    {
      name: "get_host_environment",
      label: "Host environment",
      description:
        "Read current app locale, detected platform (macos/windows/linux/android/ios), timezone and UTC offset, runtime shell (desktop, mobile or browser preview), and OS/WebView network hint. This does not probe endpoint reachability, infer account/model readiness, or expose reading state. Versioned snapshots refresh on every query.",
      parameters: obj({}),
      execute: async (_id, _params, signal) => {
        if (signal?.aborted) throw signal.reason;
        const snapshot = await deps.environment.snapshot();
        if (signal?.aborted) throw signal.reason;
        return textResult(snapshot);
      },
    },
  ];
}
