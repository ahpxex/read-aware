import { withPluginDataBackup } from "../../../platform/plugin-data-access";
import { withSyncBackup } from "../../../platform/sync/sync-scheduler";
import { withBackupCapture } from "./backup-capture";

export type BackupTargetReservation = {
  /** Ends the reservation. Resolves once every scope has let go, including
   * the native work those scopes still owned. */
  release(): Promise<void>;
};

/** Sync, plugin-data and capture exclusion held as one window that outlives a
 * single native call. A restore is planned against this device's data and
 * applied to the same data after the reader has reviewed it. Releasing between
 * the two lets an ordinary background write (a sync cycle, a plugin update
 * check's bookkeeping) change the target, and the restore then fails its
 * revision check. Resolves once every scope is held. A reservation that is
 * never released lasts until the document reloads, which is how a committed
 * restore keeps the old actors from writing over it. */
export function reserveBackupTarget(signal?: AbortSignal): Promise<BackupTargetReservation> {
  return new Promise((resolve, reject) => {
    const released = Promise.withResolvers<void>();
    const held = withSyncBackup(
      () =>
        withPluginDataBackup(
          "import",
          () =>
            withBackupCapture(async () => {
              resolve({
                release: () => {
                  released.resolve();
                  return held;
                },
              });
              await released.promise;
            }, signal),
          signal,
        ),
      signal,
    );
    // Before acquisition this is the caller's failure; afterwards release()
    // returns the same promise, so its owner sees a late failure there.
    held.catch(reject);
  });
}
