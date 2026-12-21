import { afterAll, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.FULL_EXPORT_PROOF === "1") {
  let sources: string[] = [];
  let chosenFor: string | undefined;
  let capturing: ReturnType<typeof Promise.withResolvers<void>>;
  let releaseCapture: ReturnType<typeof Promise.withResolvers<void>>;
  let writing: ReturnType<typeof Promise.withResolvers<void>>;
  let releaseWrite: ReturnType<typeof Promise.withResolvers<void>>;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const native = installNativeShell()
    .answer("backup_export_choose_destination", (args: any) => {
      chosenFor = args.taskId;
      return "/synthetic/backup.age";
    })
    .answer("backup_export_sources", () => sources)
    .answer("sync_profile_get", {
      syncEnabled: false,
      remoteAccountId: null,
      encryptionKeyRef: null,
      lastPushAt: null,
      lastPullAt: null,
    })
    .answer("backup_export_capture", async (args: any) => {
      expect(args.password).toBeUndefined();
      expect(args.destination).toBeUndefined();
      capturing.resolve();
      await releaseCapture.promise;
      return { taskId: args.taskId, format: 2 };
    })
    .answer("backup_export_write", async (args: any) => {
      expect(args.password).toBe("a synthetic password");
      // The native grant bound at the dialog carries the destination.
      expect(args.destination).toBeUndefined();
      expect(args.taskId).toBe(chosenFor);
      writing.resolve();
      await releaseWrite.promise;
      return true;
    })
    .answer("backup_export_cancel", null)
    // The write the export lets through while it encrypts.
    .answer("set_kv", null);
  for (const command of ["reading_sessions_pending", "backup_close_reading_sessions", "secret_keys"])
    native.answer(command, []);
  afterAll(() => native.restore());
  const commands = (from = 0) => native.calls.slice(from).map((call) => call.command);
  const { exportFullBackup } = await import("../features/settings/lib/full-backup-export");
  const { localKV } = await import("./local-store");
  const { runDomainWrite } = await import("./domain-write-gate");

  test("production export closes facts and fences capture, then allows writes during encryption", async () => {
    capturing = Promise.withResolvers();
    releaseCapture = Promise.withResolvers();
    writing = Promise.withResolvers();
    releaseWrite = Promise.withResolvers();
    const task = exportFullBackup("a synthetic password");
    await capturing.promise;
    const order = commands();
    expect(order.indexOf("backup_export_choose_destination")).toBeLessThan(order.indexOf("backup_export_sources"));
    expect(order.indexOf("backup_close_reading_sessions")).toBeLessThan(order.indexOf("backup_export_capture"));
    await expect(localKV.setItemAsync("export-proof", "denied")).rejects.toMatchObject({ code: "backup/busy" });
    releaseCapture.resolve();
    await writing.promise;
    await localKV.setItemAsync("export-proof", "accepted");
    expect(localKV.getItem("export-proof")).toBe("accepted");
    releaseWrite.resolve();
    expect(await task).toBe(true);
    expect(commands().at(-1)).toBe("backup_export_cancel");
  });

  test("missing registered files fail preparation without a partial capture or retained write fence", async () => {
    const before = native.calls.length;
    sources = ["booktext:remote-only"];
    await expect(exportFullBackup("a synthetic password")).rejects.toMatchObject({ code: "backup/incomplete" });
    expect(commands(before)).not.toContain("backup_export_capture");
    expect(commands(before)).not.toContain("backup_export_write");
    expect(await runDomainWrite(async () => "released")).toBe("released");
    sources = [];
  });
} else {
  test("isolated production full export gates and source preparation", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, FULL_EXPORT_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("2 pass");
  }, 30_000);
}
