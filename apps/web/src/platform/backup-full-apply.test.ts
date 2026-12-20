import { expect, test } from "bun:test";

const scenarios = ["reviewed", "committed", "backup/changed", "backup/recovery-required"] as const;
const scenario = process.env.FULL_APPLY_PROOF as (typeof scenarios)[number] | undefined;
if (scenario) {
  const { AppError } = await import("@read-aware/core");
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const receipt = (taskId: string) => ({
    taskId,
    format: 2 as const,
    restoreId: "ed90d315-9313-4e89-80b2-973052a756c6",
    domainRows: 3,
    files: 2,
    plugins: 1,
    credentials: 1,
    cleanupPending: false,
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setTimeout,
      clearTimeout,
      addEventListener() {},
      removeEventListener() {},
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (command: string, args: any) => {
          if (command === "plugin:dialog|open") return "/synthetic/source.age";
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
          if (command === "backup_import_apply") {
            entered.resolve();
            await release.promise;
            if (scenario !== "committed") throw new AppError(scenario!, "Synthetic restore failure");
            return receipt(args.taskId);
          }
          if (command === "local_device_get")
            return { deviceId: "apply-proof", lastHlcWallMs: null, lastHlcCounter: null };
          if (
            [
              "reading_sessions_pending",
              "backup_close_reading_sessions",
              "secret_keys",
              "restored_credentials_pending",
            ].includes(command)
          )
            return [];
        },
      },
    },
  });
  const { prepareFullBackupImport } = await import("../features/settings/lib/full-backup-import");
  const { runDomainWrite } = await import("./domain-write-gate");
  const request = { files: {}, programs: {}, programResults: {}, credentials: {} };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  test(`production restore reservation: ${scenario}`, async () => {
    const controller = new AbortController();
    const review = (await prepareFullBackupImport("a synthetic backup password", controller.signal))!;
    // The target stays reserved from planning through review: a background
    // write here would otherwise make the planned target stale.
    await tick();
    await expect(runDomainWrite(() => true)).rejects.toMatchObject({ code: "backup/busy" });
    if (scenario === "reviewed") {
      await review.dispose();
      expect(await runDomainWrite(() => true)).toBe(true);
      return;
    }
    const settled = review.apply(request).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await entered.promise;
    await expect(runDomainWrite(() => true)).rejects.toMatchObject({ code: "backup/busy" });
    release.resolve();
    const outcome = await settled;
    if (scenario === "committed") expect(outcome).toMatchObject({ value: { format: 2, domainRows: 3 } });
    else expect(outcome).toMatchObject({ error: { code: scenario } });
    controller.abort();
    await review.dispose();
    await tick();
    // An ordinary failure changed nothing and gives the app back; a committed
    // restore, or one whose rollback awaits startup recovery, holds until reload.
    if (scenario === "backup/changed") expect(await runDomainWrite(() => true)).toBe(true);
    else await expect(runDomainWrite(() => true)).rejects.toMatchObject({ code: "backup/busy" });
  });
} else {
  for (const value of scenarios) {
    test(`isolated production restore: ${value}`, async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: { ...process.env, FULL_APPLY_PROOF: value },
        stdout: "ignore",
        stderr: "pipe",
      });
      const output = await new Response(child.stderr).text();
      expect(await child.exited, output).toBe(0);
      expect(output).toContain("1 pass");
    }, 30_000);
  }
}
