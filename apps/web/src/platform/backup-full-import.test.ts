import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.FULL_IMPORT_PROOF === "1") {
  const opening = Promise.withResolvers<void>(),
    releaseOpen = Promise.withResolvers<void>();
  const planning = Promise.withResolvers<void>(),
    releasePlan = Promise.withResolvers<void>();
  const checkingRows = Promise.withResolvers<void>(),
    releaseCheck = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const native = installNativeShell()
    .answer("plugin:dialog|open", "/synthetic/source.age")
    .answer("backup_import_open", async (args: any) => {
      expect(args.source).toBe("/synthetic/source.age");
      expect(args.password).toBe("synthetic import password");
      opening.resolve();
      await releaseOpen.promise;
      return {
        taskId: args.taskId,
        format: 2,
        schemaVersion: 42,
        tables: {},
        events: 0,
        blobs: 0,
        credentials: 0,
        pluginPrograms: 0,
      };
    })
    .answer("backup_import_plan", async (args: any) => {
      expect(args.password).toBeUndefined();
      expect(args.source).toBeUndefined();
      planning.resolve();
      await releasePlan.promise;
      return {
        taskId: args.taskId,
        newEvents: 0,
        existingEvents: 0,
        conflictingEvents: 0,
        tables: {},
        files: { sourceOnly: 0, targetOnly: 0, same: 0, different: 0, unavailable: 0 },
        pluginPrograms: 0,
      };
    })
    .answer("backup_import_check_rows", async (args: any) => {
      expect(Object.keys(args).sort()).toEqual(["expectedRevision", "taskId"]);
      expect(args.expectedRevision).toBe("updated-revision");
      checkingRows.resolve();
      await releaseCheck.promise;
      return { revision: "updated-revision", selectedSourceRows: 1, issues: 0, constraintsPassed: true };
    })
    .answer("backup_import_choose_rows", (args: any) => {
      expect(Object.keys(args).sort()).toEqual(["request", "taskId"]);
      expect(args.request.expectedRevision).toBe("fixed-revision");
      return { revision: "updated-revision", changed: 1 };
    })
    .answer("backup_import_review", (args: any) => {
      expect(Object.keys(args).sort()).toEqual(["query", "taskId"]);
      return { kind: args.query.kind, entries: [], nextAfter: null };
    })
    .answer("backup_import_cancel", null)
    .answer("set_kv", null);
  for (const command of ["reading_sessions_pending", "backup_close_reading_sessions", "secret_keys"])
    native.answer(command, []);
  afterAll(() => native.restore());
  const commands = () => native.calls.map((call) => call.command);
  const { prepareFullBackupImport } = await import("../features/settings/lib/full-backup-import");
  const { localKV, flushLocalKV } = await import("./local-store");
  const { onAppEvent } = await import("./app-events");
  test("production import decrypts before fences, closes reading once, and holds them until the review is disposed", async () => {
    const pending = prepareFullBackupImport("synthetic import password");
    await opening.promise;
    await localKV.setItemAsync("import-proof", "before-plan");
    expect(commands()).not.toContain("backup_close_reading_sessions");
    releaseOpen.resolve();
    await planning.promise;
    expect(commands().indexOf("backup_close_reading_sessions")).toBeLessThan(commands().indexOf("backup_import_plan"));
    await expect(localKV.setItemAsync("import-proof", "denied")).rejects.toMatchObject({ code: "backup/busy" });
    releasePlan.resolve();
    const review = (await pending)!;
    // The restore applies to the target it planned against, so nothing may
    // write to it while the reader reviews the plan.
    await expect(localKV.setItemAsync("import-proof", "after-plan")).rejects.toMatchObject({ code: "backup/busy" });
    expect(commands()).not.toContain("backup_import_cancel");
    expect(review.disposed).toBe(false);
    const before = commands().filter((command) => command === "backup_close_reading_sessions").length;
    expect(await review.read({ kind: "programs", limit: 10 })).toEqual({
      kind: "programs",
      entries: [],
      nextAfter: null,
    });
    expect(commands().filter((command) => command === "backup_close_reading_sessions")).toHaveLength(before);
    await expect(localKV.setItemAsync("import-proof", "during-review")).rejects.toMatchObject({
      code: "backup/busy",
    });
    // The app's own bookkeeping waits for the review instead of being reported
    // as a failed save.
    const failures: unknown[] = [];
    const stopListening = onAppEvent("local-write-failed", (failure) => failures.push(failure));
    localKV.setItemAfterBackup("import-proof-bookkeeping", "after the review");
    await Bun.sleep(0);
    expect(localKV.getItem("import-proof-bookkeeping")).toBeNull();
    await review.dispose();
    await flushLocalKV();
    expect(localKV.getItem("import-proof-bookkeeping")).toBe("after the review");
    expect(failures).toEqual([]);
    stopListening();
    // The review's native task is retired before the waiting write lands.
    expect(commands().lastIndexOf("backup_import_cancel")).toBeLessThan(commands().lastIndexOf("set_kv"));
    await localKV.setItemAsync("import-proof", "after-review");
  });
} else {
  test("isolated production full import preparation", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, FULL_IMPORT_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("1 pass");
  }, 30_000);
}
