import { runDomainWrite } from "../../../../platform/domain-write-gate";
import { planMemoryMaintenance, type MemoryChange } from "@read-aware/agent";
import { AppError, type MemorySnapshot } from "@read-aware/core";
import { invoke } from "../../../../platform/ipc";
import { isTauri } from "../../../../platform/environment";
import { broadcastDomainEventDrafts, dispatchMinted, type DomainEventDraft } from "../../../../platform/domain-events";

function assertAllowed(signal?: AbortSignal) {
  if (!isTauri()) throw new AppError("memory/unavailable", "Memory maintenance requires desktop storage");
  if (signal?.aborted) throw new AppError("memory/cancelled", "Memory maintenance cancelled");
}
/** With a query: one ranked page of it. Without: every active memory, read in id-ordered pages,
 * each its own short read so a large store never holds the database for one long transaction. */
export async function snapshotMemories(query?: import("@read-aware/core").MemoryQuery): Promise<MemorySnapshot[]> {
  assertAllowed();
  if (query) return invoke("memories_snapshot", { query });
  const all: MemorySnapshot[] = [];
  let after: string | undefined;
  do {
    const page: { items: MemorySnapshot[]; nextAfter: string | null } = await invoke("memories_snapshot_page", {
      query: after === undefined ? {} : { after },
    });
    all.push(...page.items);
    after = page.nextAfter ?? undefined;
  } while (after !== undefined);
  return all;
}
async function commitMaintenance(
  conditions: { memoryId: string; revision: string }[],
  drafts: DomainEventDraft[],
  signal?: AbortSignal,
) {
  assertAllowed(signal);
  if (!drafts.length) return [];
  return runDomainWrite(async () => {
    const committed = await dispatchMinted(drafts, (events) => {
      assertAllowed(signal);
      return invoke<MemorySnapshot[]>("memory_maintenance_commit", { conditions, events });
    });
    broadcastDomainEventDrafts(drafts);
    return committed;
  });
}
export async function applyMemoryChanges(changes: MemoryChange[], snapshots: MemorySnapshot[], signal?: AbortSignal) {
  assertAllowed(signal);
  const plan = planMemoryMaintenance(changes, snapshots);
  if (!plan.events.length) return structuredClone(snapshots);
  return commitMaintenance(
    plan.conditions,
    plan.events.map((event) => ({ ...event, origin: "agent" })),
    signal,
  );
}
export async function reinforceMemory(snapshot: MemorySnapshot, signal?: AbortSignal) {
  const { memory, revision } = structuredClone(snapshot);
  await commitMaintenance(
    [{ memoryId: memory.id, revision }],
    [
      {
        type: "memory.revised",
        origin: "agent",
        payload: {
          memoryId: memory.id,
          importance: Math.min(1, memory.importance + 0.15),
          evidenceCount: memory.evidenceCount + 1,
        },
      },
    ],
    signal,
  );
}
