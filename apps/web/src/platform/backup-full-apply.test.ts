import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

const scenarios = ["reviewed", "committed", "backup/changed", "backup/recovery-required"] as const;
const scenario = process.env.FULL_APPLY_PROOF as (typeof scenarios)[number] | undefined;
if (scenario) {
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
    writable: true,
    value: { crypto, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} },
  });
  const native = installNativeShell()
    .answer("plugin:dialog|open", "/synthetic/source.age")
    .answer("backup_import_open", (args: any) => ({
      taskId: args.taskId,
      format: 2,
      schemaVersion: 1,
      tables: {},
      events: 0,
      blobs: 0,
      credentials: 0,
      pluginPrograms: 0,
    }))
    .answer("backup_import_plan", (args: any) => ({
      taskId: args.taskId,
      newEvents: 0,
      existingEvents: 0,
      conflictingEvents: 0,
      tables: {},
      files: { sourceOnly: 0, targetOnly: 0, same: 0, different: 0, unavailable: 0 },
      pluginPrograms: 0,
    }))
    .answer("backup_import_apply", async (args: any) => {
      entered.resolve();
      await release.promise;
      // The native side's own failure, as the Rust command sends it.
      if (scenario !== "committed") throw { code: scenario, message: "Synthetic restore failure" };
      return receipt(args.taskId);
    })
    .answer("backup_import_cancel", null)
    .answer("local_device_get", { deviceId: "apply-proof", lastHlcWallMs: null, lastHlcCounter: null });
  for (const command of [
    "reading_sessions_pending",
    "backup_close_reading_sessions",
    "secret_keys",
    "restored_credentials_pending",
  ])
    native.answer(command, []);
  afterAll(() => native.restore());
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
