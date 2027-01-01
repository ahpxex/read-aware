import { causalActor, type DomainActor } from "../platform/domain-actor";
import { AppError } from "@read-aware/core";
import { BookImportTaskOwner } from "../features/library/lib/book-import-tasks";
import { ResourceOwner } from "../services/resource-owner";
import { agentResources } from "../services/resources";
import { createLogger } from "../platform/logger";
import { importResourceBook } from "./library-resource-import";

const log = createLogger("import-tasks");
export function createBookImportTasks(
  resources: ResourceOwner,
  origin: DomainActor,
  lifetime = resources.signal,
  trackCleanup?: (work: Promise<void>) => void,
) {
  const signal = lifetime === resources.signal ? lifetime : AbortSignal.any([resources.signal, lifetime]);
  const owner = new BookImportTaskOwner((error) => log.warn("Import task failed", error), signal);
  if (!signal.aborted && trackCleanup)
    signal.addEventListener("abort", () => trackCleanup(owner.drain()), { once: true });
  return {
    async start(resourceId: string, callerSignal?: AbortSignal, actor: DomainActor = origin) {
      actor = causalActor(actor);
      callerSignal?.throwIfAborted();
      signal.throwIfAborted();
      const ref = await resources.stat(resourceId, callerSignal);
      if (ref.state !== "ready" || ref.source === "context")
        throw new AppError("ui/invalid-target", "Import requires a sealed book resource");
      callerSignal?.throwIfAborted();
      signal.throwIfAborted();
      return owner.start(
        ref.name,
        (taskSignal, progress) => importResourceBook(resources, resourceId, actor, taskSignal, progress),
        actor,
      );
    },
    get: (id: string) => owner.get(id),
    list: () => owner.list(),
    cancel: (id: string, actor: DomainActor = origin) => owner.cancel(id, actor),
    wait: (id: string, waitMs?: number, callerSignal?: AbortSignal) => owner.wait(id, waitMs, callerSignal),
    drain: () => owner.drain(),
  };
}

const agentImports = new WeakMap<ResourceOwner, ReturnType<typeof createBookImportTasks>>();
export function agentBookImportTasks(threadKey: string) {
  const resources = agentResources(threadKey);
  let tasks = agentImports.get(resources);
  if (!tasks) {
    tasks = createBookImportTasks(resources, "agent");
    agentImports.set(resources, tasks);
  }
  return tasks;
}
