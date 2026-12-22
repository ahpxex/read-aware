import { afterAll, expect, spyOn, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";

if (process.env.PLUGIN_BACKUP_DATA_PROOF === "1") {
  type Pending = { command: string; resolve(value?: unknown): void; reject(error: unknown): void };
  const pending: Pending[] = [];
  let hold = true;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { crypto: globalThis.crypto, addEventListener() {}, removeEventListener() {} },
  });
  const native = installNativeShell()
    .answer("local_device_get", { deviceId: "plugin-backup", lastHlcWallMs: null, lastHlcCounter: null })
    // No saved jobs. An unreadable answer would fail each plugin's job
    // recovery, whose error log then lands among the counted commands
    // at whatever moment the recovery settles.
    .answer("durable_job_list", []);
  /** A write the store holds while `hold` is set, until the test settles it. */
  for (const command of ["set_kv_batch", "secret_set", "secret_delete", "plugin_docs_put", "plugin_docs_apply"])
    native.answer(command, () => {
      const settled = command === "plugin_docs_apply" ? { status: "applied", documents: [] } : null;
      if (!hold) return settled;
      return new Promise((resolve, reject) => pending.push({ command, resolve, reject }));
    });
  afterAll(() => native.restore());
  const commands = () => native.calls.map((call) => call.command);
  const { buildPluginContext } = await import("./plugin-context");
  const { withPluginDataBackup, withPluginDataUpdate } = await import("@/platform/plugin-data-access");
  const { hostMaintenance } = await import("@/services/maintenance");
  await import("@/platform/roaming-preferences");
  const create = (id: string) =>
    buildPluginContext(
      { id, name: "Backup data proof", version: "1", schemaVersion: 1, requires: {}, permissions: [] },
      "0.5.4",
      [],
    );

  test("the initiating plugin's backup read excludes private writes without joining its own request", async () => {
    const runtime = create("backup-data"),
      late = create("backup-late");
    runtime.lifecycle.promote();
    const { storage, secrets, maintenance } = runtime.context.services;
    const saved = [
      storage.set("state", { accepted: true }),
      storage.collection("notes").put("one", { text: "synthetic" }),
      storage.applyDocuments([
        { kind: "put", collection: "notes", id: "two", expectedRevision: null, data: "synthetic" },
      ]),
      secrets.set("token", "synthetic"),
    ];
    const io = Promise.withResolvers<void>();
    let entered = false;
    const request = spyOn(hostMaintenance, "requestBackup").mockImplementation((action, signal) =>
      withPluginDataBackup(
        action,
        async () => {
          entered = true;
          await io.promise;
          return { action, status: "exported" as const };
        },
        signal,
      ),
    );
    const backup = maintenance.requestBackup("export");
    await Bun.sleep(0);
    expect(entered).toBe(false);
    expect(pending).toHaveLength(4);
    late.lifecycle.promote();
    const count = commands().length;
    const rejected = [
      storage.set("later", 1),
      storage.remove("state"),
      storage.collection("notes").put("later", 1),
      storage.collection("notes").delete("one"),
      storage.applyDocuments([{ kind: "delete", collection: "notes", id: "one", expectedRevision: null }]),
      secrets.set("token", "later"),
      secrets.remove("token"),
      late.context.services.storage.set("new", 1),
    ];
    for (const write of rejected) await expect(write).rejects.toMatchObject({ code: "backup/busy" });
    expect(commands()).toHaveLength(count);
    for (const work of pending.splice(0))
      work.resolve(work.command === "plugin_docs_apply" ? { status: "applied", documents: [] } : null);
    // The roaming preference event committed inside the same KV transaction.
    await Promise.all(saved);
    await Bun.sleep(0);
    expect(pending).toEqual([]);
    expect(commands()).not.toContain("commit_events");
    expect(entered).toBe(true);
    expect(runtime.lifecycle.phase).toBe("active");
    io.resolve();
    expect(await backup).toEqual({ action: "export", status: "exported" });
    hold = false;
    await storage.set("after", true);
    await secrets.remove("token");
    request.mockRestore();
    runtime.lifecycle.stop();
    late.lifecycle.stop();
    await runtime.lifecycle.drainStorageWrites();
    await runtime.lifecycle.drainCleanups();
    expect(pending).toHaveLength(0);
  });

  test("migration may write its own namespace but cannot overlap backup or gain secret access", async () => {
    hold = false;
    const runtime = create("backup-migration");
    runtime.lifecycle.beginMigration();
    const overlap = new AbortController();
    await withPluginDataUpdate("backup-migration", async () => {
      await runtime.context.services.storage.set("schema-data", { migrated: true });
      await runtime.context.services.storage.collection("notes").put("migrated", true);
      let captured = false;
      const backup = withPluginDataBackup("export", async () => void (captured = true), overlap.signal);
      await Bun.sleep(0);
      expect(captured).toBe(false);
      overlap.abort();
      await expect(backup).rejects.toMatchObject({ name: "AbortError" });
      await expect(runtime.context.services.secrets.set("token", "forbidden")).rejects.toThrow();
    });
    runtime.lifecycle.finishMigration();
    runtime.lifecycle.promote();
    await withPluginDataBackup("export", async () => {});
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainStorageWrites();
  });

  test("stopped-runtime secret writes retain real failure and cancelled backup cannot escape their completion", async () => {
    hold = true;
    const runtime = create("backup-stopped");
    runtime.lifecycle.promote();
    const write = runtime.context.services.secrets.set("token", "synthetic").catch((error) => error);
    const controller = new AbortController();
    let entered = false,
      finished = false,
      drained = false;
    const backup = withPluginDataBackup(
      "import",
      async () => {
        entered = true;
      },
      controller.signal,
    ).catch((error) => {
      finished = true;
      return error;
    });
    runtime.lifecycle.stop();
    const drain = runtime.lifecycle
      .drainStorageWrites()
      .catch((error) => error)
      .finally(() => {
        drained = true;
      });
    controller.abort(new Error("cancelled"));
    await Bun.sleep(0);
    expect(finished).toBe(false);
    expect(drained).toBe(false);
    expect(pending).toHaveLength(1);
    pending.shift()!.reject({ code: "db/locked", message: "database is locked" });
    expect((await write).code).toBe("db/locked");
    expect((await drain).code).toBe("db/locked");
    expect((await backup).message).toBe("cancelled");
    expect(entered).toBe(false);
    hold = false;
    await withPluginDataBackup("export", async () => {});
  });
} else {
  test("isolated private data and initiating-plugin backup chain", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, PLUGIN_BACKUP_DATA_PROOF: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("3 pass");
  });
}
