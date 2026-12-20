import { open } from "../../../platform/native-dialog";
import { Channel, invoke } from "../../../platform/ipc";
import { createLogger } from "../../../platform/logger";
import { reserveBackupTarget } from "./backup-target-reservation";
import {
  createFullBackupImport,
  type BackupSourceReceipt,
  type BackupPlanReceipt,
  type FullBackupImportProgress,
} from "./full-backup-import-task";

import { applyFullBackup } from "./full-backup-apply";

const log = createLogger("full-backup-import");
/** Internal preparation entry. UI/domain choices and atomic application must
 * consume the retained review before the existing import action can switch. */
export const prepareFullBackupImport = createFullBackupImport({
  id: () => crypto.randomUUID(),
  selectSource: () => open({ multiple: false, directory: false, filters: [{ name: "AGE", extensions: ["age"] }] }),
  open: (taskId, source, password, onProgress) => {
    const progress = new Channel<FullBackupImportProgress>();
    progress.onmessage = onProgress;
    return invoke<BackupSourceReceipt>("backup_import_open", { taskId, source, password, progress });
  },
  reserve: reserveBackupTarget,
  // Planning reads the target while the reservation is held; reading facts were
  // closed when it was taken, and no source data is applied to the target here.
  plan: (taskId, onProgress) => {
    const progress = new Channel<FullBackupImportProgress>();
    progress.onmessage = onProgress;
    return invoke<BackupPlanReceipt>("backup_import_plan", { taskId, progress });
  },
  read: (taskId, query) => invoke("backup_import_review", { taskId, query }),
  stageProgram: (taskId, request) => invoke("backup_import_stage_program", { taskId, request }),
  stageStorage: (taskId, token, query) => invoke("backup_import_stage_storage", { taskId, token, query }),
  apply: applyFullBackup,
  cancel: (taskId) => invoke("backup_import_cancel", { taskId }),
  warn: (message, error) => log.warn(message, error),
});
