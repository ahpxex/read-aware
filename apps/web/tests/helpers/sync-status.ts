/**
 * The sync scheduler's status as an integration test drives it. The scheduler
 * (`platform/sync/sync-scheduler`) is a module singleton that only a running
 * relay or transport moves; a test about the surfaces that read it states the
 * snapshot instead, and publishes each change the way the scheduler does:
 * every `subscribeSyncStatus` listener hears it, inside `act()`.
 *
 * `relay` stands in for the relay client the surfaces ask directly (the
 * account, its devices): the test hands the methods the flow calls.
 */
import { spyOn } from "bun:test";
import { act } from "react";
import * as scheduler from "@/platform/sync/sync-scheduler";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { snapshot } from "@/features/sync/components/sync.fixtures";

export type SyncStatusDriver = {
  /** The snapshot the surfaces read now. */
  readonly current: SyncStatusSnapshot;
  /** A new snapshot (patched onto the current one), published to every listener. */
  publish(patch: Partial<SyncStatusSnapshot>): Promise<void>;
  /** A cycle that reached the remote ended: idle, with a later `lastSyncAt`. */
  completeCycle(patch?: Partial<SyncStatusSnapshot>): Promise<void>;
  /** How many listeners follow the status now. */
  readonly listeners: number;
  restore(): void;
};

let connection = 9_000_000;

/**
 * Takes over the scheduler's status (and, with `relay`, its relay client and
 * connection generation) until `restore()`.
 */
export function driveSyncStatus(
  initial: Partial<SyncStatusSnapshot> = {},
  relay?: Partial<ReturnType<typeof scheduler.syncRelayClient>>,
): SyncStatusDriver {
  let status = snapshot(initial);
  const listeners = new Set<(source: object) => void>();
  // A connection of this driver's own: what another suite read for its
  // connection never counts as this one's.
  const generation = ++connection;
  const spies = [
    spyOn(scheduler, "getSyncStatusSnapshot").mockImplementation(() => status),
    spyOn(scheduler, "subscribeSyncStatus").mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    spyOn(scheduler, "getSyncConnectionGeneration").mockImplementation(() => generation),
    ...(relay ? [spyOn(scheduler, "syncRelayClient").mockImplementation(() => relay as never)] : []),
  ];

  const driver: SyncStatusDriver = {
    get current() {
      return status;
    },
    async publish(patch) {
      status = { ...status, ...patch };
      await act(async () => {
        for (const listener of [...listeners]) listener(status);
      });
    },
    completeCycle(patch = {}) {
      return driver.publish({
        state: "idle",
        progress: null,
        cycleTotals: null,
        lastErrorCode: null,
        lastSyncAt: (status.lastSyncAt ?? 0) + 1_000,
        ...patch,
      });
    },
    get listeners() {
      return listeners.size;
    },
    restore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
  return driver;
}
