import { causalActor, stampEventCause, type DomainActor } from "../../../platform/domain-actor";
import { errorCode } from "@read-aware/core";
import { Channel, invoke } from "../../../platform/ipc";
import { createLogger } from "../../../platform/logger";
import type { BackupProgramChoice } from "../../plugins/runtime/backup-program-review";
import type { BackupProgramResult } from "./full-backup-program-migration";
import type { FullBackupImportProgress } from "./full-backup-import-task";

export type BackupCredentialChoice = "sourceLocal" | "sourceRoaming" | "targetLocal" | "targetRoaming";
export type FullBackupRestoreRequest = {
  files: Record<string, "source" | "target">;
  programs: Record<string, BackupProgramChoice>;
  programResults: Record<string, BackupProgramResult>;
  credentials: Record<string, BackupCredentialChoice>;
};
export type FullBackupRestoreReceipt = {
  format: 2;
  restoreId: string;
  domainRows: number;
  files: number;
  plugins: number;
  credentials: number;
  cleanupPending: boolean;
};
export type FullBackupApplyReceipt = FullBackupRestoreReceipt & { taskId: string };

/** Runs inside the import's target reservation (see backup-target-reservation),
 * which a committed restore never releases: every mounted store is now stale,
 * so writes stay paused until this document reloads, while the result dialog
 * reports the physical decision. An unfinished rollback (`backup/recovery-required`)
 * needs the same protection until startup recovery. Either way the plugins
 * stop now; cancellation cannot reopen old actors. */
export async function applyFullBackup(
  taskId: string,
  request: FullBackupRestoreRequest,
  onProgress: (progress: FullBackupImportProgress) => void,
  origin: DomainActor = "user",
): Promise<FullBackupApplyReceipt> {
  origin = causalActor(origin);
  const progress = new Channel<FullBackupImportProgress>();
  progress.onmessage = onProgress;
  let receipt: FullBackupApplyReceipt;
  try {
    receipt = await invoke<FullBackupApplyReceipt>("backup_import_apply", { taskId, request, progress });
  } catch (error) {
    if (errorCode(error) === "backup/recovery-required") stopPlugins(origin);
    throw error;
  }
  stopPlugins(origin);
  return stampEventCause(receipt, origin);
}

/** Not awaited: the caller reports the restore's decision while the plugins
 * wind down. A failed shutdown is logged; writes stay paused until reload. */
function stopPlugins(origin: DomainActor): void {
  void import("../../plugins/runtime/plugin-host")
    .then(({ shutdownPlugins }) => shutdownPlugins(undefined, origin))
    .catch((error: unknown) => {
      createLogger("backup-import").error("Plugin shutdown failed; writes remain paused until reload", error);
    });
}
