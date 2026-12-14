import { errorCode, type MemoryCandidateOutcome, type MemoryScope } from "@read-aware/core";
import type { MemoryBuildOperation } from "../memory/build-policy";
import type { ExternalMemoryCandidate, RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { externalMemoryCandidateContents, normalizeExternalMemoryCandidates } from "./extension-context";

export async function persistExtensionMemory(input: {
  scope: ThreadScope;
  sourceThreadKey: string;
  candidates: ExternalMemoryCandidate[];
  memory: RuntimeDeps["memory"];
  operation: MemoryBuildOperation;
  log: RuntimeDeps["log"];
}): Promise<void> {
  if (!input.candidates.length) return;
  const report = (candidate: ExternalMemoryCandidate, outcome: MemoryCandidateOutcome) => {
    try {
      candidate.report?.(outcome);
    } catch (error) {
      input.log?.warn("Plugin memory outcome callback failed", error);
    }
  };
  let accepted = input.candidates;
  const settled = new Set<ExternalMemoryCandidate>();
  const settle = (candidate: ExternalMemoryCandidate, outcome: MemoryCandidateOutcome) => {
    if (settled.has(candidate)) return;
    settled.add(candidate);
    report(candidate, outcome);
  };
  const save = input.operation.commit(async (candidate: ExternalMemoryCandidate) => {
    try {
      // Report the actual write before the policy guard can discard its return
      // value on cancellation. A committed write is not a cancelled write.
      await input.memory.saveMemory({
        scope: candidate.scope,
        kind: candidate.kind,
        content: candidate.content,
        origin: "plugin",
        sourceThreadKey: input.sourceThreadKey,
      });
      settle(candidate, { status: "saved" });
    } catch (error) {
      settle(candidate, { status: "failed", errorCode: errorCode(error) ?? "ipc/unknown" });
      if (errorCode(error) !== "memory/forgotten-suppressed") throw error;
    }
  });
  try {
    // Prompt retrieval is truncated. Deduplicate against current active memory,
    // including extraction writes from this turn, without consulting other books:
    // an indexed lookup of these few texts, however large the visible scopes are.
    const visibleScopes: MemoryScope[] = [
      "user",
      "global",
      ...(input.scope.kind === "book" ? ([`book:${input.scope.bookId}`] as const) : []),
    ];
    const contents = externalMemoryCandidateContents(input.candidates);
    const existing = contents.length
      ? await input.operation.guard(() => input.memory.findMemoriesByContent({ scopes: visibleScopes, contents }))()
      : [];
    accepted = normalizeExternalMemoryCandidates({
      ...input,
      existing,
      onReject: (candidate, reason) => report(candidate, { status: "rejected", reason }),
    });
    for (const candidate of accepted) {
      input.operation.assertAllowed();
      if (candidate.available && !candidate.available()) {
        settle(candidate, { status: "skipped", reason: "provider-unavailable" });
        continue;
      }
      await save(candidate);
    }
  } finally {
    for (const candidate of accepted)
      if (!settled.has(candidate)) {
        settle(candidate, {
          status: "skipped",
          reason: input.operation.signal.aborted ? "cancelled" : "prior-failure",
        });
      }
  }
}
