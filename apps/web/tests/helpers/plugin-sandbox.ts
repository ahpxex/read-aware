/**
 * Plugins' sandbox Workers, stood in for at the host's seam
 * (`startPluginWorker`), for integration tests of the plugin host's
 * orchestration: installing, updating, enabling and disabling, book access.
 * Everything above the seam runs as in the app (the lifecycle, the
 * blue-green update, the plugin store and its device-local writes); what a
 * plugin's own code would do inside its Worker is not run. Sandboxed code
 * itself is covered by `test:desktop-contracts`.
 *
 * A started sandbox is healthy and has no data migration. A test can hold a
 * start (an activation still running) and make a termination fail (a Worker
 * whose end was never confirmed). `restore()` puts the real seam back.
 */
import { spyOn } from "bun:test";
import type { PluginBookAccess, PluginManifest } from "@/features/plugins/lib/plugin-types";
import * as workerHost from "@/features/plugins/runtime/plugin-worker-host";
import type { SandboxedPlugin } from "@/features/plugins/runtime/plugin-worker-host";

/** One sandbox the host started: which plugin and version, under which book grant. */
export type SandboxStart = { id: string; version: string; bookAccess: PluginBookAccess | undefined };

export type PluginSandboxes = {
  /** Every sandbox the host started, in order. */
  readonly starts: readonly SandboxStart[];
  /** The plugin ids whose sandbox the host terminated, in order. */
  readonly terminated: readonly string[];
  /** Whether a sandbox of `id` is running: started, promoted, and not terminated since. */
  running(id: string): boolean;
  /** The next start of `id` waits (as a slow activation does) until the returned function is called. */
  holdStart(id: string): () => void;
  /** The next termination of `id` waits (as a Worker draining its writes does) until the returned function is called. */
  holdTerminate(id: string): () => void;
  /** Terminating `id` from now on fails with `error`, as a Worker whose end was never confirmed. */
  failTerminate(id: string, error: unknown): void;
  /** Puts the host's real Worker seam back. */
  restore(): void;
};

export function standInPluginSandboxes(): PluginSandboxes {
  const starts: SandboxStart[] = [];
  const terminated: string[] = [];
  const live = new Map<string, number>();
  const held = new Map<string, Promise<void>>();
  const heldTerminations = new Map<string, Promise<void>>();
  const terminateFailures = new Map<string, unknown>();

  const spy = spyOn(workerHost, "startPluginWorker").mockImplementation(
    async (manifest: PluginManifest, _appVersion, _disposables, options = {}) => {
      starts.push({ id: manifest.id, version: manifest.version, bookAccess: options.bookAccess });
      const hold = held.get(manifest.id);
      if (hold) {
        held.delete(manifest.id);
        await hold;
      }
      const staged: Array<{ dispose(): void }> = [];
      const pending: Array<() => { dispose(): void }> = [];
      let promoted = false;
      let ended = false;
      const sandbox: SandboxedPlugin = {
        manifest,
        hasMigration: false,
        checkHealth: async () => {},
        migrate: async () => {},
        stageHostContribution(factory) {
          pending.push(() => factory("system"));
        },
        promote() {
          for (const register of pending.splice(0)) staged.push(register());
          promoted = true;
          live.set(manifest.id, (live.get(manifest.id) ?? 0) + 1);
        },
        async terminate() {
          const hold = heldTerminations.get(manifest.id);
          if (hold) {
            heldTerminations.delete(manifest.id);
            await hold;
          }
          const failure = terminateFailures.get(manifest.id);
          if (failure !== undefined) throw failure;
          if (ended) return;
          ended = true;
          for (const registration of staged.splice(0).reverse()) registration.dispose();
          terminated.push(manifest.id);
          if (promoted) live.set(manifest.id, (live.get(manifest.id) ?? 1) - 1);
        },
      };
      return sandbox;
    },
  );

  return {
    starts,
    terminated,
    running: (id) => (live.get(id) ?? 0) > 0,
    holdStart: (id) => gate(held, id),
    holdTerminate: (id) => gate(heldTerminations, id),
    failTerminate(id, error) {
      terminateFailures.set(id, error);
    },
    restore: () => spy.mockRestore(),
  };
}

/** Puts a pending gate for `id` into `gates`; returns what opens it. */
function gate(gates: Map<string, Promise<void>>, id: string): () => void {
  let release!: () => void;
  gates.set(
    id,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return release;
}
