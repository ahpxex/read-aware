/** Saving and restoring a full backup from Settings, as the reader goes through them. */
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, StrictMode } from "react";
import { AppError } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { BackupExportDialog } from "../components/BackupExportDialog";
import { BackupImportDialog } from "../components/BackupImportDialog";
import * as fullBackup from "../lib/full-backup-export";
import type { FullBackupProgress } from "../lib/full-backup-export-task";
import * as fullImport from "../lib/full-backup-import";
import type { FullBackupReview } from "../lib/full-backup-import-task";
import * as programMigration from "../lib/full-backup-program-migration";
import * as programReview from "../lib/full-backup-program-review";
import * as reviewModel from "../lib/full-backup-review-model";
import { useBackupActions } from "./useBackupActions";

const PASSWORD = "private backup password";
let app: AppDom;
let flow: ReturnType<typeof useBackupActions>;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("plugin:app|version", "1.0.0");
});
afterEach(async () => {
  mock.restore();
  await app.cleanup();
});

function Backups() {
  flow = useBackupActions();
  return (
    <>
      <button type="button" onClick={() => void flow.run("export")}>
        Back up
      </button>
      <button type="button" onClick={() => void flow.run("import")}>
        Bring back
      </button>
      <BackupExportDialog flow={flow.exportDialog} />
      <BackupImportDialog flow={flow.importDialog} />
    </>
  );
}
const mount = () =>
  app.render(
    <StrictMode>
      <Backups />
    </StrictMode>,
  );
const press = (name: string) => app.user.click(app.screen.getByRole("button", { name }));
const shown = () => app.document.body.textContent;
async function openExport(password = PASSWORD, confirmation = password) {
  await press("Back up");
  await app.user.type(app.screen.getByLabelText("Backup password"), password);
  await app.user.type(app.screen.getByLabelText("Confirm password"), confirmation);
  await press("Choose where to save…");
}
async function openImport() {
  await press("Bring back");
  await app.user.type(app.screen.getByLabelText("Backup password"), PASSWORD);
  await press("Choose backup file");
}

test("a backup is written once both passwords agree, and saving it is told apart from closing the panel", async () => {
  const save = spyOn(fullBackup, "exportFullBackup").mockResolvedValue(false);
  await mount();
  await openExport(PASSWORD, "another password");
  expect(save).not.toHaveBeenCalled();
  expect(shown()).toContain("The passwords do not match.");
  await press("Cancel");
  expect(flow.busy).toBe(false);

  await openExport();
  expect(save.mock.calls.map(([password]) => password)).toEqual([PASSWORD]);
  expect(shown()).not.toContain("Complete encrypted backup saved.");
  save.mockResolvedValue(true);
  await openExport();
  expect(shown()).toContain("Complete encrypted backup saved.");
  expect(shown()).not.toContain(PASSWORD);
  expect(flow.busy).toBe(false);
});

test("a running backup shows how far it is, and cancelling waits until the work really stopped", async () => {
  const work = Promise.withResolvers<boolean>();
  let signal!: AbortSignal, notify!: (progress: FullBackupProgress) => void;
  spyOn(fullBackup, "exportFullBackup").mockImplementation((_password, given, progress) => {
    signal = given!;
    notify = progress!;
    return work.promise;
  });
  await mount();
  await openExport();
  expect(app.screen.queryByLabelText("Backup password")).toBeNull();
  await act(async () => notify({ phase: "database", remainingPages: 1, totalPages: 4 }));
  expect(app.screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("75");
  await press("Cancel");
  expect(signal.aborted).toBe(true);
  expect(shown()).toContain("Cancelling…");
  expect(flow.busy).toBe(true);
  await act(async () => work.reject(new DOMException("Aborted", "AbortError")));
  expect(flow.busy).toBe(false);
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
});

test("a backup that was saved before the cancel reached it is still a saved backup", async () => {
  const work = Promise.withResolvers<boolean>();
  spyOn(fullBackup, "exportFullBackup").mockImplementation(() => work.promise);
  await mount();
  await openExport();
  await press("Cancel");
  await act(async () => work.resolve(true));
  expect(shown()).toContain("Complete encrypted backup saved.");
});

test("leaving Settings stops the backup, and coming back finds no half-filled form", async () => {
  const work = Promise.withResolvers<boolean>();
  let signal!: AbortSignal;
  spyOn(fullBackup, "exportFullBackup").mockImplementation((_password, given) => {
    signal = given!;
    return work.promise;
  });
  await mount();
  await openExport();
  await app.render(<p>Another page</p>);
  expect(signal.aborted).toBe(true);
  await act(async () => work.reject(new DOMException("Aborted", "AbortError")));
  await mount();
  expect(app.screen.queryByRole("dialog")).toBeNull();
  expect(flow.busy).toBe(false);
});

test("a file that cannot be opened is explained in the form, which stays open", async () => {
  const open = spyOn(fullImport, "prepareFullBackupImport");
  const common = await Bun.file(new URL("../../../i18n/locales/en/common.json", import.meta.url)).json();
  await mount();
  for (const [code, key] of [
    ["plugin/data-busy", "pluginDataBusy"],
    ["backup/legacy-format", "backupLegacyFormat"],
  ] as const) {
    open.mockRejectedValueOnce(new AppError(code, "PRIVATE RAW SOURCE TEXT"));
    await openImport();
    expect(shown()).toContain(common.errors[key]);
    expect(shown()).not.toContain("PRIVATE RAW SOURCE TEXT");
    expect(flow.importDialog.view?.step).toBe("form");
    await press("Cancel");
    expect(flow.busy).toBe(false);
  }
});

test("a restored library keeps the other actions closed until the app reloads", async () => {
  const receipt = {
    format: 2 as const,
    restoreId: "00000000-0000-4000-8000-000000000000",
    domainRows: 1,
    files: 2,
    plugins: 0,
    credentials: 0,
    cleanupPending: false,
  };
  const review = {
    source: { format: 2, schemaVersion: 1, tables: {}, events: 0, blobs: 0, credentials: 0, pluginPrograms: 0 },
    plan: {
      newEvents: 1,
      existingEvents: 0,
      conflictingEvents: 0,
      tables: {},
      files: { sourceOnly: 0, targetOnly: 0, same: 0, different: 0, unavailable: 0 },
      pluginPrograms: 0,
    },
    disposed: false,
    read: async () => ({ kind: "rowIssues", revision: "rows", entries: [], nextAfter: null }),
    checkRows: async () => ({ revision: "rows", selectedSourceRows: 1, issues: 0, constraintsPassed: true }),
    apply: async () => receipt,
    dispose: async () => {},
  } as unknown as FullBackupReview;
  spyOn(fullImport, "prepareFullBackupImport").mockResolvedValue(review);
  spyOn(reviewModel, "loadBackupReviewModel").mockResolvedValue({
    files: [],
    programs: [],
    credentials: [],
    fileChoices: {},
    programChoices: {},
    credentialChoices: {},
  });
  spyOn(programReview, "reviewFullBackupPrograms").mockResolvedValue([]);
  spyOn(programMigration, "migrateFullBackupPrograms").mockResolvedValue({});
  await mount();
  await openImport();
  expect(flow.importDialog.view?.step).toBe("review");
  await press("Merge into this library");
  expect(shown()).toContain("Reload to see the restored library.");
  expect(flow.busy).toBe(true);
});
