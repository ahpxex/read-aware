import { normalizeEntityQuery, type EntityPage, type EntityQuery } from "@read-aware/core";
import { invoke } from "../platform/ipc";

/** Native SQLite owns the registry and how names resolve to one entity. */
export async function queryEntities(input?: EntityQuery, signal?: AbortSignal): Promise<EntityPage> {
  const query = normalizeEntityQuery(input);
  signal?.throwIfAborted();
  const page = await invoke<EntityPage>("entity_query", { query });
  signal?.throwIfAborted();
  return page;
}
