import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { textResult } from "./tool-result";
import { requestUserInteraction } from "./user-interaction";
import { bool, obj, opt } from "@earendil-works/pi-schema";

export function buildSyncTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  return [
    {
      name: "get_sync_status",
      label: "Sync status",
      description:
        "Read non-sensitive sync availability, progress, last success and local queued counts. includeAccount optionally fetches current relay plan/usage; null means no relay account, not zero usage. No email, account IDs, keys, blob identities or raw cursors. Cycle-start backlog and current backlog are different samples; neither proves every device is up to date.",
      parameters: obj({ includeAccount: opt(bool()) }),
      execute: async (_id, params, signal) => {
        signal?.throwIfAborted();
        const snapshot = await deps.sync.snapshot();
        const backlog = snapshot.supported ? await deps.sync.backlog(signal) : null;
        const account = (params as { includeAccount?: boolean }).includeAccount
          ? await deps.sync.account(signal)
          : undefined;
        signal?.throwIfAborted();
        return textResult({
          snapshot,
          backlog,
          ...(account !== undefined ? { account } : {}),
        });
      },
    },
    {
      name: "sync_now",
      label: "Sync now",
      executionMode: "sequential",
      description:
        "Start a sync cycle when the reader asks for one; the host asks them to approve it. Returns {requested:false} when they decline. started or already-running is not completion: read get_sync_status for the outcome. Signing in, changing the sync backend, plans and deleting an account are the reader's own steps: open them with navigate_app (settings section account or dataSync).",
      parameters: obj({}),
      execute: async (toolCallId, _params, signal, onUpdate) => {
        signal?.throwIfAborted();
        // Nothing to approve where nothing can sync: say so before a card asks the reader.
        if (!(await deps.sync.snapshot()).connected)
          throw new AppError(
            "ui/unavailable",
            "Sync is not set up on this device. The reader sets it up in Settings, which navigate_app opens (section account or dataSync)",
          );
        signal?.throwIfAborted();
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          signal,
          onUpdate,
          request: { kind: "permission", action: "sync-now", subject: "sync" },
        });
        if (answer.cancelled || answer.optionId !== "approve") return { ...textResult({ requested: false }), details };
        return { ...textResult(await deps.sync.requestSync(signal)), details };
      },
    },
  ];
}
