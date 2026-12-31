import { expect, spyOn, test } from "bun:test";
import type { PluginContext, PluginReactionEvent } from "@read-aware/plugin-types";
import { buildPluginContext } from "./plugin-context";
import { actorCause, eventCause, stampEventCause } from "@/platform/domain-actor";
import { readingRuntime } from "@/domain/reading-runtime";
import * as resources from "@/services/resources";
import { installNativeShell } from "@tests/helpers/native-shell";
import { createSettingsDomain } from "@/domain/settings/domain";
import { emitAppEvent } from "@/platform/app-events";
import { deferred } from "@tests/helpers/entity-host";

test("event contexts retain the activation's permissions and resource owner, and stamp real reading commands across await", async () => {
  const makeOwner = resources.createResourceOwner;
  const owner = spyOn(resources, "createResourceOwner").mockImplementation((...args) => makeOwner(...args));
  const runtime = buildPluginContext(
    {
      id: "reaction-context",
      name: "Reaction",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["reading:write"],
    },
    "1",
    [],
  );
  let retained!: PluginContext;
  const session = readingRuntime.begin("b");
  readingRuntime.attach(
    session,
    {
      navigate: async (target) => ({ bookId: "b", contentVersion: "v", cfi: target.cfi ?? "start" }),
      step: async () => ({ bookId: "b", contentVersion: "v", cfi: "step" }),
    },
    { bookId: "b", contentVersion: "v", cfi: "start" },
  );
  try {
    runtime.lifecycle.promote();
    const event = stampEventCause({}),
      root = eventCause(event)!.root;
    await runtime.reactions.deliver({}, event, async (reaction) => {
      retained = runtime.context.withEvent({ reaction });
      expect(retained.domains.library).toBeUndefined();
      expect(retained.grants).toBe(runtime.context.grants);
      expect(retained.lifecycle).toBe(runtime.context.lifecycle);
      await Promise.resolve();
      await retained.domains.reading!.commands!.goTo({ cfi: "from-event" });
      expect(eventCause(readingRuntime.snapshot())!.root).toBe(root);
      expect(readingRuntime.snapshot().change?.origin).toBe("plugin:reaction-context");
      const other = runtime.context.withEvent({ reaction });
      expect(other.services.llm).toBeUndefined();
      expect(owner).toHaveBeenCalledTimes(1);
      expect(() => retained.services.storage.collection("notes")).not.toThrow();
    });
    const before = readingRuntime.snapshot();
    expect(() => retained.domains.reading!.commands!.goTo({ cfi: "expired" })).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    expect(readingRuntime.snapshot()).toEqual(before);
    await runtime.context.domains.reading!.commands!.goTo({ cfi: "user-intent" });
    expect(eventCause(readingRuntime.snapshot())!.root).not.toBe(root);
  } finally {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    readingRuntime.closed();
    owner.mockRestore();
  }
});

test("book-scoped emphasis can clear its own marks through a live reaction and rejects feedback loops", async () => {
  const { readingEmphasis } = await import("@/domain/reading-emphasis");
  const range = { bookId: "b", contentVersion: "v", cfi: "epubcfi(/6/2)" };
  const session = readingRuntime.begin("b");
  const detach = readingRuntime.attach(session, { navigate: async () => range, step: async () => range }, range);
  const unbind = readingEmphasis.bind(session, "b", "v", {
    validate: async () => {},
    put: (_id, ranges) => ({ attached: ranges.length, status: "attached" }),
    remove: () => {},
    observe: () => () => {},
    retire: () => {},
  });
  const make = (id: string, bookId: string) =>
    buildPluginContext(
      { id, name: id, version: "1", schemaVersion: 1, requires: {}, permissions: ["reading:write"] },
      "1",
      [],
      { mode: "book", bookId },
    );
  const runtime = make("emphasis-reaction", "b"),
    foreign = make("emphasis-foreign", "other"),
    done = deferred();
  let failure: unknown,
    cycle = false;
  try {
    runtime.lifecycle.promote();
    foreign.lifecycle.promote();
    const subscription = runtime.context.domains.reading!.events.observeEmphasis(async (marks, delivery) => {
      if (delivery?.reaction?.status === "cycle") {
        cycle = true;
        return;
      }
      if (!marks.length) return;
      try {
        await Promise.resolve();
        await runtime.context
          .withEvent(delivery)
          .domains.reading!.commands!.removeEmphasis({ id: marks[0]!.id, expectedRevision: marks[0]!.revision });
      } catch (error) {
        failure = error;
      } finally {
        done.resolve();
      }
    });
    const receipt = await runtime.context.domains.reading!.commands!.putEmphasis({ ranges: [range] });
    await done.promise;
    expect(failure).toBeUndefined();
    expect(cycle).toBe(true);
    expect(await runtime.context.domains.reading!.queries.emphasis()).toEqual([]);
    await expect(
      foreign.context.domains.reading!.commands!.removeEmphasis({
        id: receipt.emphasis.id,
        expectedRevision: receipt.emphasis.revision,
      }),
    ).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    subscription.dispose();
  } finally {
    unbind();
    detach();
    runtime.lifecycle.stop();
    foreign.lifecycle.stop();
    await Promise.all([runtime.lifecycle.drainCleanups(), foreign.lifecycle.drainCleanups()]);
    readingRuntime.closed();
  }
});

test("scoped reading observation retains its lease across await and rejects its own feedback", async () => {
  const runtime = buildPluginContext(
    {
      id: "session-reaction",
      name: "Session",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["reading:write"],
    },
    "1",
    [],
    { mode: "book", bookId: "b" },
  );
  const session = readingRuntime.begin("b");
  const detach = readingRuntime.attach(
    session,
    {
      navigate: async () => ({ bookId: "b", contentVersion: "v", cfi: "start" }),
      step: async () => ({ bookId: "b", contentVersion: "v", cfi: "step" }),
    },
    { bookId: "b", contentVersion: "v", cfi: "start" },
  );
  const gate = deferred(),
    done = deferred();
  let retained: PluginContext | undefined,
    failed: unknown,
    run = true;
  const statuses: string[] = [];
  try {
    runtime.lifecycle.promote();
    const root = eventCause(readingRuntime.snapshot())!.root;
    const subscription = runtime.context.domains.reading!.events.observeSession(
      async (_snapshot, delivery) => {
        statuses.push(delivery!.reaction!.status);
        if (delivery?.reaction?.status === "cycle" || !run) return;
        run = false;
        try {
          retained = runtime.context.withEvent(delivery);
          await gate.promise;
          await retained.domains.reading!.commands!.step("next", { sessionId: session });
        } catch (error) {
          failed = error;
        } finally {
          done.resolve();
        }
      },
      { ruleId: "session-follow" },
    );
    gate.resolve();
    await done.promise;
    await Promise.resolve();
    expect(failed).toBeUndefined();
    expect(statuses).toContain("cycle");
    expect(eventCause(readingRuntime.snapshot())!.root).toBe(root);
    expect(() => retained!.domains.reading!.commands!.step("next")).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    await runtime.context.domains.reading!.commands!.step("next");
    expect(statuses.at(-1)).toBe("ready");
    expect(eventCause(readingRuntime.snapshot())!.root).not.toBe(root);
    subscription.dispose();
    const replacement = runtime.context.domains.reading!.events.observeSession(() => {}, { ruleId: "session-follow" });
    replacement.dispose();
  } finally {
    gate.resolve();
    detach();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    readingRuntime.closed();
  }
});

test("authorized settings subscriptions preserve provenance and keep the lease live until the returned callback promise settles", async () => {
  const restoreStorage = memoryStorage();
  const path = "appearance.theme";
  const runtime = buildPluginContext(
    {
      id: "reaction-settings",
      name: "Settings",
      version: "1",
      schemaVersion: 1,
      requires: {},
      settingsAccess: { read: [path], write: [path] },
    },
    "1",
    [],
  );
  const settings = createSettingsDomain("user"),
    entered = deferred(),
    gate = deferred(),
    finished = deferred();
  const previous = (await settings.queries.read(path)).value;
  let retained!: PluginContext, root: string | undefined;
  try {
    runtime.lifecycle.promote();
    const subscription = runtime.context.domains.settings.events.subscribe(async (event) => {
      retained = runtime.context.withEvent(event);
      root = actorCause(runtime.reactions.actor(event.reaction!))!.root;
      entered.resolve();
      await gate.promise;
      expect(retained.services.storage.get("unset")).toBeNull();
      finished.resolve();
    });
    await settings.commands.update([{ path, value: previous === "dark" ? "light" : "dark" }]);
    await entered.promise;
    expect(root).toBeString();
    expect(retained.services.storage.get("unset")).toBeNull();
    gate.resolve();
    await finished.promise;
    await Bun.sleep(0);
    expect(() => retained.services.storage.get("unset")).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    subscription.dispose();
  } finally {
    gate.resolve();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    await settings.commands.update([{ path, value: previous }]);
    restoreStorage();
  }
});

function memoryStorage() {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    },
  });
  return () => {
    if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  };
}

test.each(["events", "observations"] as const)(
  "two public plugin settings %s stop A to B to A and preserve a new user's independent root",
  async (mode) => {
    const restoreStorage = memoryStorage(),
      settings = createSettingsDomain("user");
    const theme = (await settings.queries.read("appearance.theme")).value;
    const motion = (await settings.queries.read("appearance.motion")).value;
    const make = (id: string, read: string, write: string) => {
      const runtime = buildPluginContext(
        {
          id,
          name: id,
          version: "1",
          schemaVersion: 1,
          requires: {},
          settingsAccess: { read: [read], write: [write] },
        },
        "1",
        [],
      );
      runtime.lifecycle.promote();
      return runtime;
    };
    const a = make("causal-a", "appearance.theme", "appearance.motion"),
      b = make("causal-b", "appearance.motion", "appearance.theme");
    let done = deferred(),
      cycles = 0,
      motionValue = motion,
      themeValue = theme;
    const roots: string[] = [],
      errors: unknown[] = [];
    const subscribe = (
      runtime: ReturnType<typeof make>,
      path: string,
      handler: (delivery: PluginReactionEvent) => unknown,
    ) => {
      if (mode === "events")
        return runtime.context.domains.settings.events.subscribe((event) => {
          if (event.changes.some((change) => change.path === path)) return handler(event);
        });
      let seen: unknown;
      return runtime.context.domains.settings.queries.observe({}, (snapshot, delivery) => {
        expect("reaction" in snapshot).toBe(false);
        if (snapshot.status !== "ready") return;
        const next = snapshot.snapshot.settings.find((setting) => setting.path === path)?.value;
        const changed = next !== seen;
        seen = next;
        if (snapshot.source !== "initial" && changed) return handler(delivery!);
      });
    };
    try {
      subscribe(a, "appearance.theme", async (event) => {
        if (event.reaction?.status === "cycle") {
          expect(() => a.context.withEvent(event)).toThrow(expect.objectContaining({ code: "plugin/event-cycle" }));
          cycles++;
          done.resolve();
          return;
        }
        const bound = a.context.withEvent(event);
        roots.push(actorCause(a.reactions.actor(event.reaction!))!.root);
        motionValue = motionValue === "reduced" ? "system" : "reduced";
        await Promise.resolve();
        await bound.domains.settings.commands.update([{ path: "appearance.motion", value: motionValue }]);
      });
      subscribe(b, "appearance.motion", async (event) => {
        if (event.reaction?.status === "cycle") {
          errors.push("independent B trigger was classified as a cycle");
          return;
        }
        const bound = b.context.withEvent(event);
        // Undo the user's theme change; this publishes the event back to A.
        await bound.domains.settings.commands.update([{ path: "appearance.theme", value: themeValue }]);
      });
      await Bun.sleep(0);
      for (let i = 0; i < 2; i++) {
        done = deferred();
        themeValue = (await settings.queries.read("appearance.theme")).value;
        await settings.commands.update([{ path: "appearance.theme", value: themeValue === "dark" ? "light" : "dark" }]);
        await done.promise;
        await Promise.all([a.reactions.drain(), b.reactions.drain()]);
        expect((await settings.queries.read("appearance.theme")).value).toBe(themeValue);
      }
      expect(cycles).toBe(2);
      expect(roots).toHaveLength(2);
      expect(roots[0]).not.toBe(roots[1]);
      expect(errors).toEqual([]);
    } finally {
      a.lifecycle.stop();
      b.lifecycle.stop();
      await Promise.all([a.lifecycle.drainCleanups(), b.lifecycle.drainCleanups()]);
      await settings.commands.update([
        { path: "appearance.theme", value: theme },
        { path: "appearance.motion", value: motion },
      ]);
      restoreStorage();
    }
  },
);

test("public document observation follows an event-bound transaction and refuses its repeated write", async () => {
  const runtime = buildPluginContext(
    { id: "document-reaction", name: "Documents", version: "1", schemaVersion: 1, requires: {} },
    "1",
    [],
  );
  let row: object | null = null,
    writes = 0;
  const done = deferred();
  type DocumentArgs = { pluginId: string; id: string; json: string; changes: { id: string; json: string }[] };
  const write = (change: { id: string; json: string }) => {
    row = {
      id: change.id,
      json: change.json,
      bookId: null,
      anchor: null,
      revision: String(++writes).repeat(32),
      updatedAt: "now",
    };
  };
  const native = installNativeShell()
    // A promoted plugin recovers its durable jobs; this one has none.
    .answer("durable_job_list", [])
    .answer("plugin_docs_get", (args: DocumentArgs) => {
      expect(args.pluginId).toBe("document-reaction");
      return row;
    })
    .answer("plugin_docs_put", (args: DocumentArgs) => {
      expect(args.pluginId).toBe("document-reaction");
      write(args);
      return null;
    })
    .answer("plugin_docs_apply", (args: DocumentArgs) => {
      expect(args.pluginId).toBe("document-reaction");
      write(args.changes[0]!);
      return { status: "applied", documents: [] };
    });
  let retained!: PluginContext;
  try {
    runtime.lifecycle.promote();
    runtime.context.services.storage.observeDocuments<number>(
      { kind: "get", collection: "notes", id: "one" },
      async (snapshot, delivery) => {
        if (snapshot.status !== "ready" || snapshot.result.kind !== "get" || !snapshot.result.document) return;
        expect("reaction" in snapshot).toBe(false);
        if (snapshot.result.document.data === 2) {
          expect(delivery?.reaction?.status).toBe("cycle");
          expect(() => runtime.context.withEvent(delivery)).toThrow(
            expect.objectContaining({ code: "plugin/event-cycle" }),
          );
          done.resolve();
          return;
        }
        retained = runtime.context.withEvent(delivery);
        await Promise.resolve();
        expect(
          await retained.services.storage.applyDocuments([
            {
              kind: "put",
              collection: "notes",
              id: "one",
              expectedRevision: snapshot.result.document.revision,
              data: 2,
            },
          ]),
        ).toMatchObject({ status: "applied" });
      },
    );
    await Bun.sleep(0);
    await runtime.context.services.storage.collection("notes").put("one", 1);
    await done.promise;
    expect(writes).toBe(2);
    expect(() => retained.services.storage.collection("notes").put("one", 3)).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    expect(writes).toBe(2);
  } finally {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    native.restore();
  }
});

test("scoped time sampling keeps the public reaction lease until async delivery finishes", async () => {
  const { readingTimeObserver } = await import("@/domain/reading-time");
  const { ReadingTimeObserver } = await import("@/domain/reading-time-observer");
  const errors: unknown[] = [],
    entered = deferred(),
    gate = deferred();
  const observer = new ReadingTimeObserver({
    read: async () => ({
      bookId: "b",
      localDay: null,
      observedAtEpochMs: 1,
      settledMs: 0,
      pendingMs: 0,
      totalMs: 0,
      pendingBucketCount: 0,
      pending: [],
      nextCursor: null,
    }),
    schedule: () => () => {},
    report: (error) => errors.push(error),
  });
  const sample = spyOn(readingTimeObserver, "observe").mockImplementation((...args) => observer.observe(...args));
  const runtime = buildPluginContext(
    { id: "time-reaction", name: "Time", version: "1", schemaVersion: 1, requires: {}, permissions: ["reading:read"] },
    "1",
    [],
    { mode: "book", bookId: "b" },
  );
  let retained: PluginContext | undefined;
  try {
    runtime.lifecycle.promote();
    expect(() => runtime.context.domains.reading!.events.observeTime({ bookId: "other" }, () => {})).toThrow();
    const subscription = runtime.context.domains.reading!.events.observeTime(
      { bookId: "b" },
      async (_event, delivery) => {
        retained = runtime.context.withEvent(delivery);
        entered.resolve();
        await gate.promise;
        retained.services.storage.collection("sample");
      },
      { ruleId: "time-display" },
    );
    await entered.promise;
    expect(() => retained!.services.storage.collection("during")).not.toThrow();
    gate.resolve();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(errors).toEqual([]);
    expect(() => retained!.services.storage.collection("expired")).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    subscription.dispose();
    runtime.context.domains
      .reading!.events.observeTime({ bookId: "b" }, () => {}, { ruleId: "time-display" })
      .dispose();
  } finally {
    gate.resolve();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    sample.mockRestore();
  }
});

test("workspace reactions survive await and retain their cycle on retirement null", async () => {
  const { workspace } = await import("@/services/workspace");
  const runtime = buildPluginContext(
    {
      id: "workspace-reaction",
      name: "Workspace",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:write"],
    },
    "1",
    [],
  );
  const view = {
    surface: "shelf" as "shelf" | "stats",
    collectionId: null,
    settings: { open: false, section: null },
    search: { open: false, query: "" },
    selection: { active: false, bookIds: [] },
  };
  let source: import("@/platform/domain-actor").DomainActor = "system";
  const binding = workspace.bind(
    {
      prepare: async () => {},
      apply: async (_target, _signal, _close, actor) => {
        source = actor;
        view.surface = "stats";
      },
      requestCommit: (token) => {
        binding.publish(stampEventCause({ ...view }, source), token);
        workspace.acknowledge("stats", token);
      },
    },
    view,
  );
  const statuses: string[] = [],
    failures: unknown[] = [];
  let retained: PluginContext | undefined;
  try {
    runtime.lifecycle.promote();
    const subscription = runtime.context.services.ui.workspace!.observe(
      {},
      async (snapshot, delivery) => {
        statuses.push(`${snapshot?.surface ?? "null"}:${delivery?.reaction?.status}`);
        if (delivery?.reaction?.status === "cycle") return;
        try {
          retained = runtime.context.withEvent(delivery);
          await Promise.resolve();
          await retained.services.ui.workspace!.navigate!({ surface: "stats" });
        } catch (error) {
          failures.push(error);
        }
      },
      { ruleId: "workspace-follow" },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).toEqual([]);
    expect(statuses).toEqual(["shelf:ready", "stats:cycle"]);
    expect(() => retained!.services.ui.workspace!.snapshot()).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    binding.dispose(source);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(statuses.at(-1)).toBe("null:cycle");
    subscription.dispose();
  } finally {
    binding.dispose();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  }
});

test("conversation runtime stop feedback retains the public reaction across await", async () => {
  const { conversationRuntime } = await import("@/domain/conversation-control");
  const target = { kind: "global" as const, id: "thread-reaction-proof" };
  const binding = conversationRuntime.bind(target);
  const runtime = buildPluginContext(
    {
      id: "conversation-reaction",
      name: "Conversation",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["conversations:write"],
    },
    "1",
    [],
  );
  const statuses: string[] = [],
    failures: unknown[] = [];
  let retained: PluginContext | undefined;
  try {
    runtime.lifecycle.promote();
    const off = runtime.context.domains.conversations!.events.observeRuntime(
      async (_snapshot, delivery) => {
        statuses.push(delivery!.reaction!.status);
        if (delivery?.reaction?.status === "cycle") return;
        try {
          retained = runtime.context.withEvent(delivery);
          await Promise.resolve();
          await retained.domains.conversations!.commands!.stop(target);
        } catch (error) {
          failures.push(error);
        }
      },
      { ruleId: "stop-follow" },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).toEqual([]);
    expect(statuses).toEqual(["ready", "cycle"]);
    expect(() => retained!.domains.conversations!.queries.runtime()).toThrow(
      expect.objectContaining({ code: "plugin/invalid-cause" }),
    );
    off.dispose();
  } finally {
    binding.dispose();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  }
});

test("storage change reactions serialize, reject repeated causes and stop queued delivery", async () => {
  const runtime = buildPluginContext(
    { id: "storage-reaction", name: "Storage", version: "1", schemaVersion: 1, requires: {} },
    "1",
    [],
  );
  const gate = deferred(),
    done = deferred();
  let calls = 0;
  try {
    runtime.lifecycle.promote();
    const subscription = runtime.context.services.storage.onChange(
      async (snapshot, delivery) => {
        calls++;
        expect(snapshot).toEqual({ kind: "changed" });
        if (calls === 1) {
          const actor = runtime.reactions.actor(delivery!.reaction!);
          await gate.promise;
          expect(() => runtime.context.withEvent(delivery).services.storage.collection("settings")).not.toThrow();
          for (let i = 0; i < 3; i++) emitAppEvent("plugin-storage-changed", { pluginId: "storage-reaction" }, actor);
          expect(calls).toBe(1);
        } else {
          expect(delivery?.reaction?.status).toBe("cycle");
          expect(() => runtime.context.withEvent(delivery)).toThrow(
            expect.objectContaining({ code: "plugin/event-cycle" }),
          );
          subscription.dispose();
          emitAppEvent("plugin-storage-changed", { pluginId: "storage-reaction" });
          done.resolve();
        }
      },
      { ruleId: "refresh-settings" },
    );
    expect(calls).toBe(0);
    emitAppEvent("plugin-storage-changed", { pluginId: "other" });
    expect(calls).toBe(0);
    emitAppEvent("plugin-storage-changed", { pluginId: "storage-reaction" });
    expect(calls).toBe(1);
    gate.resolve();
    await done.promise;
    await runtime.reactions.drain();
    expect(calls).toBe(2);
  } finally {
    gate.resolve();
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  }
});

test.each([
  { stopped: true, reported: 0 },
  { stopped: false, reported: 1 },
])("an event handler cut off by its plugin's end is no failure (stopped: $stopped)", async ({ stopped, reported }) => {
  const restoreStorage = memoryStorage();
  const path = "appearance.theme";
  const runtime = buildPluginContext(
    {
      id: "cut-off",
      name: "Cut off",
      version: "1",
      schemaVersion: 1,
      requires: {},
      settingsAccess: { read: [path] },
    },
    "1",
    [],
  );
  const settings = createSettingsDomain("user"),
    entered = deferred(),
    gate = deferred();
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const previous = (await settings.queries.read(path)).value;
  try {
    runtime.lifecycle.promote();
    runtime.context.domains.settings.events.subscribe(async () => {
      entered.resolve();
      await gate.promise;
      throw new Error("its context is gone");
    });
    await settings.commands.update([{ path, value: previous === "dark" ? "light" : "dark" }]);
    await entered.promise;
    if (stopped) runtime.lifecycle.stop();
    gate.resolve();
    await Bun.sleep(5);
    const failures = errors.mock.calls.filter((call) => call.some((part) => String(part).includes('"cut-off"')));
    expect(failures).toHaveLength(reported);
  } finally {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
    errors.mockRestore();
    await settings.commands.update([{ path, value: previous }]);
    restoreStorage();
  }
});
