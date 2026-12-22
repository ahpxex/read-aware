import { expect, jest, test } from "bun:test";
import {
  isPluginDataUpdating,
  PLUGIN_UPDATE_WAIT_MS,
  pluginDataRevision,
  subscribePluginDataRevision,
  waitForPluginDataUpdates,
  withPluginDataBackup,
  withPluginDataUpdate,
  withPluginDataWrites,
  withPluginRuntimeDataWrite,
} from "./plugin-data-access";
import { runPluginUpdateTransaction } from "../features/plugins/runtime/plugin-update-transaction";
const gate = () => {
  let resolve!: () => void;
  return {
    promise: new Promise<void>((r) => {
      resolve = r;
    }),
    release: () => resolve(),
  };
};
const tick = () => Bun.sleep(0);

test("an update closes admission immediately and waits for accepted external writes even on failure", async () => {
  const pending = gate();
  const migration = gate();
  const events: string[] = [];
  const write = withPluginDataWrites(["isolate-a"], async () => {
    await pending.promise;
    events.push("saved");
    throw new Error("save failed");
  }).catch((e) => e);
  const update = withPluginDataUpdate("isolate-a", async () => {
    events.push("snapshot");
    await migration.promise;
  });
  await expect(withPluginDataWrites(["isolate-b", "isolate-a"], () => events.push("bad batch"))).rejects.toMatchObject({
    code: "plugin/data-busy",
  });
  await withPluginDataWrites(["isolate-b"], () => events.push("other plugin"));
  await expect(withPluginDataUpdate("isolate-a", async () => {})).rejects.toMatchObject({ code: "plugin/data-busy" });
  expect(events).toEqual(["other plugin"]);
  pending.release();
  await write;
  await tick();
  expect(events).toEqual(["other plugin", "saved", "snapshot"]);
  migration.release();
  await update;
  await withPluginDataWrites(["isolate-a"], () => events.push("after"));
});

test("both pre-update and during-update forms become stale, and scopes cannot escape or cross owners", async () => {
  const old = new Map([["isolate-form", pluginDataRevision("isolate-form")]]);
  let middle!: Map<string, object>;
  let retained!: Parameters<Parameters<typeof withPluginDataUpdate>[1]>[0];
  await expect(
    withPluginDataUpdate("isolate-form", async (scope) => {
      retained = scope;
      middle = new Map([["isolate-form", pluginDataRevision("isolate-form")]]);
      await withPluginDataUpdate(
        "isolate-form",
        async (same) => {
          expect(same).toBe(scope);
        },
        scope,
      );
      await expect(withPluginDataUpdate("different", async () => {}, scope)).rejects.toMatchObject({
        code: "plugin/data-busy",
      });
      throw new Error("rolled back");
    }),
  ).rejects.toThrow("rolled back");
  for (const expected of [old, middle])
    await expect(withPluginDataWrites(["isolate-form"], () => {}, expected)).rejects.toMatchObject({
      code: "plugin/settings-stale",
    });
  await expect(withPluginDataUpdate("isolate-form", async () => {}, retained)).rejects.toMatchObject({
    code: "plugin/data-busy",
  });
  await withPluginDataWrites(
    ["isolate-form"],
    () => {},
    new Map([["isolate-form", pluginDataRevision("isolate-form")]]),
  );
});

test("update rollback and old-runtime restart retain the external write barrier through cleanup", async () => {
  const cleanup = gate();
  const recovery = gate();
  const log: string[] = [];
  let data = "saved",
    baseline = "";
  const run = withPluginDataUpdate("isolate-rollback", (scope) =>
    runPluginUpdateTransaction({
      startCandidate: async () => ({}),
      verifyCandidate: () => {},
      quiescePrevious: () => {},
      snapshotData: () => {
        baseline = data;
      },
      commitFiles: async () => {},
      verifyCommit: () => {},
      migrateCandidate: () => {
        data = "candidate";
        throw new Error("migration failed");
      },
      promoteCandidate: () => {},
      accept: () => {},
      retirePrevious: () => {},
      cleanupCandidate: () => cleanup.promise,
      rollbackFiles: async () => {},
      restoreData: async () => {
        data = baseline;
        await recovery.promise;
      },
      restartPrevious: () =>
        withPluginDataUpdate(
          "isolate-rollback",
          async () => {
            log.push("restarted");
          },
          scope,
        ),
    }),
  ).catch((e) => e);
  await tick();
  let finished = false;
  const wait = waitForPluginDataUpdates(["isolate-rollback"]).then(() => {
    finished = true;
  });
  await expect(
    withPluginDataWrites(["isolate-rollback"], () => {
      data = "overwritten";
    }),
  ).rejects.toMatchObject({ code: "plugin/data-busy" });
  cleanup.release();
  await tick();
  expect(data).toBe("saved");
  expect(finished).toBe(false);
  recovery.release();
  expect((await run).message).toContain("migration failed");
  await wait;
  expect(log).toEqual(["restarted"]);
  expect(data).toBe("saved");
});

test("backup reservation excludes all update owners and drains admitted saves before IO", async () => {
  const save = gate(),
    io = gate();
  const events: string[] = [];
  const writer = withPluginDataWrites(["backup-save"], async () => {
    await save.promise;
    events.push("saved");
  });
  const operation = withPluginDataBackup("export", async () => {
    events.push("snapshot");
    await io.promise;
  });
  await expect(withPluginDataUpdate("never-seen-before", async () => {})).rejects.toMatchObject({
    code: "plugin/data-busy",
  });
  await expect(withPluginDataWrites(["also-new"], () => {})).rejects.toMatchObject({ code: "plugin/data-busy" });
  await expect(withPluginDataBackup("import", async () => {})).rejects.toMatchObject({ code: "plugin/data-busy" });
  await withPluginDataWrites([], () => events.push("ordinary settings"));
  let roaming = false;
  const waiting = waitForPluginDataUpdates(["backup-save"]).then(() => {
    roaming = true;
  });
  expect(events).toEqual(["ordinary settings"]);
  save.release();
  await writer;
  await tick();
  expect(events.at(-1)).toBe("snapshot");
  expect(roaming).toBe(false);
  io.release();
  await operation;
  await waiting;
  expect(roaming).toBe(true);
  await withPluginDataUpdate("never-seen-before", async () => {});
});

test("a backup waits for a live migration, and gives up on one that does not end", async () => {
  const migration = gate();
  const events: string[] = [];
  const update = withPluginDataUpdate("backup-migration", async () => {
    await migration.promise;
    events.push("migrated");
  });
  const run = async () => void events.push("captured");
  const waiting = withPluginDataBackup("export", run);
  const second = withPluginDataBackup("export", run).catch((error) => error);
  await tick();
  expect(events).toEqual([]);
  migration.release();
  await Promise.all([update, waiting]);
  expect(events).toEqual(["migrated", "captured"]);
  // Two backups that waited for the same update still exclude each other.
  expect(await second).toMatchObject({ code: "plugin/data-busy" });

  const stuck = gate();
  jest.useFakeTimers();
  try {
    const endless = withPluginDataUpdate("backup-stuck", () => stuck.promise);
    const refused = withPluginDataBackup("export", run).catch((error) => error);
    const controller = new AbortController();
    const cancelled = withPluginDataBackup("export", run, controller.signal).catch((error) => error);
    controller.abort();
    expect(await cancelled).toMatchObject({ name: "AbortError" });
    jest.advanceTimersByTime(PLUGIN_UPDATE_WAIT_MS);
    expect(await refused).toMatchObject({ code: "plugin/data-busy" });
    expect(events).toEqual(["migrated", "captured"]);
    stuck.release();
    await endless;
  } finally {
    jest.useRealTimers();
  }
});

test("a failed import invalidates both generations of forms", async () => {
  const before = new Map([["backup-form", pluginDataRevision("backup-form")]]);
  let during!: Map<string, object>;
  await expect(
    withPluginDataBackup("import", async () => {
      during = new Map([["backup-form", pluginDataRevision("backup-form")]]);
      throw new Error("partial import failure");
    }),
  ).rejects.toThrow("partial import failure");
  for (const revision of [before, during])
    await expect(withPluginDataWrites(["backup-form"], () => {}, revision)).rejects.toMatchObject({
      code: "plugin/settings-stale",
    });
  const fresh = new Map([["backup-form", pluginDataRevision("backup-form")]]);
  await withPluginDataBackup("export", async () => {});
  await withPluginDataWrites(["backup-form"], () => {}, fresh);
});

test("cancelled backup admission drains accepted writes but never begins data IO", async () => {
  const saved = gate();
  const controller = new AbortController();
  let calls = 0;
  const writer = withPluginDataWrites(["backup-cancel"], () => saved.promise);
  const result = withPluginDataBackup(
    "import",
    async () => {
      calls++;
    },
    controller.signal,
  ).catch((error) => error);
  controller.abort();
  await expect(withPluginDataUpdate("backup-cancel", async () => {})).rejects.toMatchObject({
    code: "plugin/data-busy",
  });
  saved.release();
  await writer;
  expect(await result).toBeInstanceOf(Error);
  expect(calls).toBe(0);
  await withPluginDataUpdate("backup-cancel", async () => {});
});

test("source preparation allows token/settings writes while excluding migration, then fences capture", async () => {
  const events: string[] = [];
  await withPluginDataBackup(
    "export",
    async () => {
      events.push("capture");
      await expect(withPluginRuntimeDataWrite(async () => {})).rejects.toMatchObject({ code: "backup/busy" });
      await expect(withPluginDataWrites(["prepare"], async () => {})).rejects.toMatchObject({
        code: "plugin/data-busy",
      });
    },
    undefined,
    async () => {
      await withPluginRuntimeDataWrite(async () => {
        events.push("token");
      });
      await withPluginDataWrites(["prepare"], async () => {
        events.push("settings");
      });
      await expect(withPluginDataUpdate("prepare", async () => {})).rejects.toMatchObject({ code: "plugin/data-busy" });
    },
  );
  expect(events).toEqual(["token", "settings", "capture"]);
});

test("failed preparation still drains admitted plugin writes before releasing migration exclusion", async () => {
  const save = gate();
  let write: Promise<void> | undefined,
    finished = false,
    captured = false;
  const backup = withPluginDataBackup(
    "export",
    async () => {
      captured = true;
    },
    undefined,
    async () => {
      write = withPluginRuntimeDataWrite(() => save.promise);
      throw new Error("preparation failed");
    },
  ).catch((error) => {
    finished = true;
    return error;
  });
  await tick();
  expect(finished).toBe(false);
  await expect(withPluginDataUpdate("prepare-failed", async () => {})).rejects.toMatchObject({
    code: "plugin/data-busy",
  });
  await expect(withPluginRuntimeDataWrite(async () => {})).rejects.toMatchObject({ code: "backup/busy" });
  save.release();
  await write;
  expect((await backup).message).toBe("preparation failed");
  expect(captured).toBe(false);
  await withPluginDataUpdate("prepare-failed", async () => {});
});

test("an open form hears every revision replacement and saves under the revision it rebuilds with", async () => {
  const id = "revision-watch";
  let heard = 0;
  let form = new Map([[id, pluginDataRevision(id)]]);
  const stop = subscribePluginDataRevision(id, () => {
    heard++;
    form = new Map([[id, pluginDataRevision(id)]]);
  });
  // Activation runs inside an update scope even when it changes no data.
  await withPluginDataUpdate(id, async () => {
    expect(heard).toBe(1);
  });
  expect(heard).toBe(2);
  await withPluginDataWrites([id], () => {}, form);
  await withPluginDataBackup("import", async () => {});
  expect(heard).toBe(4);
  await withPluginDataWrites([id], () => {}, form);
  stop();
  const unheard = new Map([[id, pluginDataRevision(id)]]);
  await withPluginDataUpdate(id, async () => {});
  expect(heard).toBe(4);
  await expect(withPluginDataWrites([id], () => {}, unheard)).rejects.toMatchObject({ code: "plugin/settings-stale" });
});

test("the update's start and end each reach an open form, which reads whether it may write", async () => {
  const id = "updating-watch";
  const seen: boolean[] = [];
  const stop = subscribePluginDataRevision(id, () => seen.push(isPluginDataUpdating(id)));
  expect(isPluginDataUpdating(id)).toBe(false);
  await withPluginDataUpdate(id, async () => {
    expect(isPluginDataUpdating(id)).toBe(true);
    // The writes such a form would make are refused for this time.
    await expect(withPluginDataWrites([id], () => {})).rejects.toMatchObject({ code: "plugin/data-busy" });
  });
  stop();
  expect(seen).toEqual([true, false]);
  expect(isPluginDataUpdating(id)).toBe(false);
});
