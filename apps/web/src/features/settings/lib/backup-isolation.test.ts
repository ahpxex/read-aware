import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.BACKUP_ISOLATION_PROOF === "1") {
  const holds = new Map<string, Promise<void>>();
  let captureFailure: unknown;
  // The native side of the backup tasks; each command below is answered by it.
  const host = async (command: string, args: any): Promise<unknown> => {
    await holds.get(command);
    if (command === "backup_export_choose_destination") return "/synthetic/backup.age";
    if (command === "plugin:dialog|open") return "/synthetic/source.age";
    if (command === "backup_export_capture") {
      if (captureFailure) throw captureFailure;
      return { taskId: args.taskId, format: 2 };
    }
    if (command === "backup_import_open")
      return {
        taskId: args.taskId,
        format: 2,
        schemaVersion: 1,
        tables: {},
        events: 0,
        blobs: 0,
        credentials: 0,
        pluginPrograms: 0,
      };
    if (command === "backup_import_plan")
      return {
        taskId: args.taskId,
        newEvents: 0,
        existingEvents: 0,
        conflictingEvents: 0,
        tables: {},
        files: { sourceOnly: 0, targetOnly: 0, same: 0, different: 0, unavailable: 0 },
        pluginPrograms: 0,
      };
    if (command === "local_device_get")
      return { deviceId: "isolation-proof", lastHlcWallMs: null, lastHlcCounter: null };
    if (
      [
        "backup_export_sources",
        "reading_sessions_pending",
        "backup_close_reading_sessions",
        "secret_keys",
        "restored_credentials_pending",
      ].includes(command)
    )
      return [];
    // Retiring a task: nothing to return.
    return null;
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { crypto, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} },
  });
  const native = installNativeShell();
  afterAll(() => native.restore());
  for (const command of [
    "backup_export_choose_destination",
    "plugin:dialog|open",
    "backup_export_capture",
    "backup_import_open",
    "backup_import_plan",
    "local_device_get",
    "backup_export_sources",
    "reading_sessions_pending",
    "backup_close_reading_sessions",
    "secret_keys",
    "restored_credentials_pending",
    "backup_export_cancel",
    "backup_import_cancel",
  ])
    native.answer(command, (args: any) => host(command, args));
  const commands = () => native.calls.map((call) => call.command);
  const { PluginPreferencePublication } = await import("@/platform/plugin-preference-publication");
  const { withPluginDataUpdate } = await import("@/platform/plugin-data-access");
  const { exportFullBackup } = await import("./full-backup-export");
  const { prepareFullBackupImport } = await import("./full-backup-import");
  const password = "a synthetic backup password";
  const gate = () => Promise.withResolvers<void>();
  // A restore's apply runs inside the reservation its preparation took, so
  // preparation is the import's only admission point.
  const entries = (signal?: AbortSignal) => [
    () => exportFullBackup(password, signal),
    () => prepareFullBackupImport(password, signal),
  ];
  const physical = ["backup_export_capture", "backup_import_plan", "backup_import_apply"];

  test("production backup entries wait out a migration and reject quarantined namespaces before any captured data access", async () => {
    const migrating = gate();
    const update = withPluginDataUpdate("backup-proof", () => migrating.promise);
    try {
      for (const kind of [0, 1]) {
        const caller = new AbortController();
        const waiting = entries(caller.signal)[kind]!().catch((error) => error);
        await Bun.sleep(5);
        caller.abort();
        expect(await waiting).toMatchObject({ name: "AbortError" });
      }
      expect(commands().filter((command) => physical.includes(command))).toEqual([]);
    } finally {
      migrating.resolve();
      await update;
    }
    const scope = PluginPreferencePublication.begin("backup-not-in-catalog", {});
    scope.quarantine();
    try {
      for (const run of entries()) await expect(run()).rejects.toMatchObject({ code: "plugin/recovery-required" });
      expect(commands().filter((command) => physical.includes(command))).toEqual([]);
    } finally {
      scope.rollback();
    }
  });

  test("a failed capture keeps plugin exclusion until its native work settles", async () => {
    const pending = gate();
    holds.set("backup_export_capture", pending.promise);
    captureFailure = { code: "db/locked", message: "capture failed" };
    const result = exportFullBackup(password).catch((error) => error);
    try {
      await Bun.sleep(0);
      expect(commands()).toContain("backup_export_capture");
      await expect(withPluginDataUpdate("backup-late-reader", async () => {})).rejects.toMatchObject({
        code: "plugin/data-busy",
      });
      pending.resolve();
      expect(await result).toMatchObject({ code: "db/locked" });
      await withPluginDataUpdate("backup-late-reader", async () => {});
    } finally {
      pending.resolve();
      await result;
      holds.delete("backup_export_capture");
      captureFailure = undefined;
    }
  });

  test("cancelling import planning retains exclusion until the physical plan returns", async () => {
    const planning = gate(),
      controller = new AbortController();
    holds.set("backup_import_plan", planning.promise);
    const result = prepareFullBackupImport(password, controller.signal).catch((error) => error);
    try {
      await Bun.sleep(0);
      expect(commands()).toContain("backup_import_plan");
      controller.abort();
      await expect(withPluginDataUpdate("backup-import-owner", async () => {})).rejects.toMatchObject({
        code: "plugin/data-busy",
      });
      planning.resolve();
      expect(await result).toMatchObject({ name: "AbortError" });
      expect(commands().at(-1)).toBe("backup_import_cancel");
      await withPluginDataUpdate("backup-import-owner", async () => {});
    } finally {
      planning.resolve();
      await result;
      holds.delete("backup_import_plan");
    }
  });

  test("a reviewed import keeps plugin exclusion until the review is disposed", async () => {
    const review = (await prepareFullBackupImport(password))!;
    await expect(withPluginDataUpdate("backup-review-owner", async () => {})).rejects.toMatchObject({
      code: "plugin/data-busy",
    });
    await review.dispose();
    expect(commands().at(-1)).toBe("backup_import_cancel");
    await withPluginDataUpdate("backup-review-owner", async () => {});
  });
} else {
  test("isolated production backup plugin-data admission", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, BACKUP_ISOLATION_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("4 pass");
  });
}
