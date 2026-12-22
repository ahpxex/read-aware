import { AppError } from "@read-aware/core";
import { PluginPreferencePublication } from "./plugin-preference-publication";
import { durableWrites } from "./write-settlement";

/** External settings participate in per-plugin migration admission. Runtime
 * writes have a separate completion set: migration must still be allowed to
 * write its own namespace, while whole-store backup excludes both sources. */
type State = {
  revision: object;
  writers: Set<Promise<void>>;
  update?: PluginDataUpdate;
  watchers: Set<() => void>;
};
export type PluginDataUpdate = { readonly pluginId: string; readonly done: Promise<void> };
const states = new Map<string, State>();
const runtimeWriters = new Set<Promise<void>>();
let backup: { done: Promise<void>; writesPaused: boolean } | undefined;
function state(id: string): State {
  let value = states.get(id);
  if (!value) {
    value = { revision: {}, writers: new Set(), watchers: new Set() };
    states.set(id, value);
  }
  return value;
}

export function pluginDataRevision(id: string): object {
  return state(id).revision;
}

/** Tell an open settings form that the revision it captured was replaced, so
 * it rebuilds from fresh storage under the new one instead of staying stale
 * until it is reopened. A plugin's activation replaces the revision too, so a
 * form opened while the app is still starting its plugins relies on this. */
export function subscribePluginDataRevision(id: string, listener: () => void): () => void {
  const { watchers } = state(id);
  watchers.add(listener);
  return () => {
    watchers.delete(listener);
  };
}

/** Whether the plugin's data is being migrated, updated or reactivated right
 * now. Settings writes are refused for that time; it starts and ends with a
 * revision change, so `subscribePluginDataRevision` reports both edges. */
export function isPluginDataUpdating(id: string): boolean {
  return Boolean(state(id).update);
}

function revise(owner: State): void {
  owner.revision = {};
  for (const listener of [...owner.watchers]) listener();
}

/** Host-owned runtime data commands only. Reads (including requestBackup) do
 * not join this completion set. Reserve before invoking any persistence code;
 * keep the original result/error and release only after physical completion. */
export async function withPluginRuntimeDataWrite<T>(operation: () => Promise<T>): Promise<T> {
  if (backup?.writesPaused) throw new AppError("backup/busy", "Plugin data is participating in a backup operation");
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  runtimeWriters.add(done);
  try {
    return await operation();
  } finally {
    runtimeWriters.delete(done);
    finish();
  }
}

export async function withPluginDataWrites<T>(
  ids: readonly string[],
  operation: () => T | Promise<T>,
  expected?: ReadonlyMap<string, object>,
): Promise<T> {
  const owners = [...new Set(ids)].map((id) => [id, state(id)] as const);
  if (backup?.writesPaused && owners.length)
    throw new AppError("plugin/data-busy", "Plugin data is participating in a backup operation");
  // Admit the entire settings batch synchronously, before any read or side effect.
  for (const [id, owner] of owners) {
    if (owner.update) throw new AppError("plugin/data-busy", "Plugin data is being updated");
    PluginPreferencePublication.assertWritable(id);
    if (expected?.has(id) && expected.get(id) !== owner.revision) {
      throw new AppError("plugin/settings-stale", "Reopen plugin settings after an update");
    }
  }
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  for (const [, owner] of owners) owner.writers.add(done);
  try {
    return await operation();
  } finally {
    for (const [, owner] of owners) owner.writers.delete(done);
    finish();
  }
}

/**
 * The plugin's settings and credential writes under way, as one promise that
 * settles once they and any admitted meanwhile have finished; null when there
 * are none, so a caller with nothing to wait for keeps its synchronous path.
 * Each writer reports its own failure; this only waits for the writes to end.
 */
export function pendingPluginDataWrites(id: string): Promise<void> | null {
  const owner = state(id);
  if (!owner.writers.size) return null;
  return (async () => {
    while (owner.writers.size) await Promise.all([...owner.writers]);
  })();
}

/** Roaming retries from a fresh projection after this barrier, not a saved row. */
export async function waitForPluginDataUpdates(ids: readonly string[]): Promise<void> {
  while (true) {
    const pending = [...new Set(ids)].flatMap((id) => state(id).update?.done ?? []);
    if (backup && ids.length) pending.push(backup.done);
    if (!pending.length) return;
    await Promise.all(pending);
  }
}

export async function withPluginDataUpdate<T>(
  id: string,
  operation: (scope: PluginDataUpdate) => Promise<T>,
  existing?: PluginDataUpdate,
): Promise<T> {
  const owner = state(id);
  if (existing) {
    if (existing.pluginId !== id || owner.update !== existing)
      throw new AppError("plugin/data-busy", "Plugin update scope is no longer current");
    return operation(existing);
  }
  if (backup) throw new AppError("plugin/data-busy", "Plugin data is participating in a backup operation");
  if (owner.update) throw new AppError("plugin/data-busy", "Plugin data is already being updated");
  PluginPreferencePublication.assertAvailable(id);
  let finish!: () => void;
  const scope = {
    pluginId: id,
    done: new Promise<void>((resolve) => {
      finish = resolve;
    }),
  };
  owner.update = scope;
  revise(owner); // Previously opened forms must not replay a whole old-schema object.
  try {
    await Promise.all([...owner.writers]);
    return await operation(scope);
  } finally {
    owner.update = undefined;
    revise(owner); // Also invalidate forms opened while migration was in progress.
    finish();
  }
}

/** How long a backup waits for plugin updates under way before it gives up. */
export const PLUGIN_UPDATE_WAIT_MS = 15_000;

/** Every plugin update under way has ended. A plugin's activation is one, so a
 * backup asked for while the app is still starting its plugins finds several.
 * One that does not end in time fails the backup before any read or write. */
async function pluginUpdatesEnd(signal?: AbortSignal): Promise<void> {
  const under = () => [...states.values()].flatMap((owner) => owner.update?.done ?? []);
  const given = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => given.reject(new AppError("plugin/data-busy", "A plugin update is still under way")),
    PLUGIN_UPDATE_WAIT_MS,
  );
  const cancel = () => given.reject(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (under().length) await Promise.race([Promise.all(under()), given.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

/** Host-only exclusion between whole-store backup IO and plugin migrations.
 * Waits for the updates under way, then reserves synchronously, including
 * owners first encountered after reservation. With none under way it reserves
 * before returning. Another backup fails it at once.
 * Runtime data commands share exclusion without stopping the initiating Worker.
 * This is not a cross-domain transaction or a pause of autonomous pipelines. */
export async function withPluginDataBackup<T>(
  mode: "export" | "import",
  operation: () => Promise<T>,
  signal?: AbortSignal,
  prepare?: () => Promise<void>,
): Promise<T> {
  signal?.throwIfAborted();
  const assertNoBackup = () => {
    if (backup) throw new AppError("plugin/data-busy", "Another backup operation is already active");
  };
  assertNoBackup();
  if ([...states.values()].some((owner) => owner.update)) {
    await pluginUpdatesEnd(signal);
    assertNoBackup(); // Another backup may have waited for the same update.
  }
  PluginPreferencePublication.assertBackupAvailable();
  let finish!: () => void;
  const scope = {
    done: new Promise<void>((resolve) => {
      finish = resolve;
    }),
    writesPaused: !prepare,
  };
  backup = scope;
  if (mode === "import") for (const owner of states.values()) revise(owner);
  try {
    // A transport may refresh its private token while preparing source files.
    // Keep program migrations excluded, then fence writers BEFORE capturing.
    let preparationFailure: { error: unknown } | undefined;
    if (prepare) {
      try {
        await prepare();
      } catch (error) {
        preparationFailure = { error };
      }
      scope.writesPaused = true;
    }
    // Accepted external settings writes retain their real completion. Closing
    // admission first prevents later settings or roaming batches from racing IO.
    await Promise.all([...new Set([...states.values()].flatMap((owner) => [...owner.writers])), ...runtimeWriters]);
    // Successful KV writes can dispatch roaming events from commit observers.
    // Do not let cancellation release those already-dispatched effects early.
    await durableWrites.settle();
    if (preparationFailure) throw preparationFailure.error;
    signal?.throwIfAborted();
    PluginPreferencePublication.assertBackupAvailable();
    return await operation();
  } finally {
    if (mode === "import") for (const owner of states.values()) revise(owner);
    backup = undefined;
    finish();
  }
}
