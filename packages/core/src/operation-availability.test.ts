import { expect, test } from "bun:test";
import type { AppError } from "./errors";
import {
  assertOperationAvailable,
  normalizeOperationAvailability,
  normalizePluginOperationAvailability,
  operationAvailability,
} from "./operation-availability";

test("availability rejects arbitrary operations and distinguishes missing prerequisites from unknown remote health", () => {
  for (const input of [
    null,
    [],
    {},
    { operation: "sql" },
    { operation: "llm.infer", model: "secret" },
    { operation: "maintenance.requestBackup", action: "send" },
    { operation: "diagnostics.requestReport", action: "import" },
    { operation: "maintenance.requestConnectionTest", action: "test" },
    { operation: "llm.infer", images: 1 },
    { operation: "llm.infer", endpoint: "private" },
  ])
    expect(() => normalizeOperationAvailability(input)).toThrow();
  const query = normalizeOperationAvailability({ operation: "llm.infer" });
  expect(query).toEqual({ operation: "llm.infer", model: "fast", images: false });
  const unknown = operationAvailability(query, [
    { kind: "provider", state: "unknown", reason: "remote-health-not-checked" },
  ]);
  expect(unknown.state).toBe("unknown");
  expect(() => assertOperationAvailable(unknown)).not.toThrow();
  const missing = operationAvailability(query, [
    ...unknown.conditions,
    { kind: "account", state: "unconfigured", reason: "credential-missing", errorCode: "ai/not-configured" },
  ]);
  expect(missing.state).toBe("unconfigured");
  expect(() => assertOperationAvailable(missing)).toThrow(expect.objectContaining({ code: "ai/not-configured" }));
});

test("reading availability requires an explicit bounded target and the exact operation's fields", () => {
  const query = { operation: "reading.playback", bookId: "book", sessionId: "session", action: "stop" } as const;
  expect(normalizeOperationAvailability(query)).toEqual(query);
  const mode = {
    operation: "reading.mode.configure",
    bookId: "book",
    active: true,
    selectModeKey: "mode",
    unitId: "sentence",
  } as const;
  expect(normalizeOperationAvailability(mode)).toEqual(mode);
  for (const input of [
    { ...query, bookId: undefined },
    { ...query, action: "pause" },
    { ...query, model: "fast" },
    { ...query, bookId: " " },
    { ...query, sessionId: "x".repeat(513) },
    { ...mode, active: undefined },
    { ...mode, images: false },
    { ...mode, modeKey: 3 },
  ])
    expect(() => normalizeOperationAvailability(input)).toThrow();
  expect(operationAvailability(normalizeOperationAvailability(query), [])).not.toHaveProperty("model");
});

test("text preparation discovery uses actual admission defaults and rejects malformed options", () => {
  const input = { operation: "library.text.prepare", bookId: "book" } as const;
  expect(normalizeOperationAvailability(input)).toEqual({
    ...input,
    rebuild: false,
    priority: "normal",
    timeoutMs: 1800000,
  });
  for (const patch of [
    { bookId: "" },
    { bookId: "x".repeat(257) },
    { sessionId: "session" },
    { priority: "urgent" },
    { rebuild: 1 },
    { timeoutMs: null },
    { timeoutMs: 999 },
    { timeoutMs: 7200001 },
    { timeoutMs: 1000.5 },
  ]) {
    expect(() => normalizeOperationAvailability({ ...input, ...patch })).toThrow();
  }
  const blocked = operationAvailability(normalizeOperationAvailability(input), [
    { kind: "capacity", state: "unavailable", reason: "text-task-limit", errorCode: "library/text-task-limit" },
  ]);
  expect(() => assertOperationAvailable(blocked)).toThrow(expect.objectContaining({ code: "library/text-task-limit" }));
});

test("directory availability takes no target and reports a desktop-only refusal with its own code", () => {
  expect(normalizeOperationAvailability({ operation: "resources.pickDirectory" })).toEqual({
    operation: "resources.pickDirectory",
  });
  for (const input of [
    { operation: "resources.pickDirectory", resourceId: "r" },
    { operation: "resources.pickDirectory", path: "/Users" },
  ])
    expect(() => normalizeOperationAvailability(input)).toThrow();
  const refused = operationAvailability({ operation: "resources.pickDirectory" }, [
    { kind: "provider", state: "unavailable", reason: "resource-desktop-required", errorCode: "platform/desktop-only" },
  ]);
  expect(refused.state).toBe("unavailable");
  expect(() => assertOperationAvailable(refused)).toThrow(expect.objectContaining({ code: "platform/desktop-only" }));
});

test("every operation is asked about with its own fields, each read back, and no others", () => {
  const queries: { query: Record<string, unknown>; reads?: Record<string, unknown> }[] = [
    { query: { operation: "resources.pickDirectory" } },
    { query: { operation: "resources.save", resourceId: "r", filename: "notes.md" } },
    { query: { operation: "resources.save", resourceId: "r" } },
    { query: { operation: "resources.openAssociated", resourceId: "r" } },
    { query: { operation: "settings.refreshModelCatalog", provider: "openai" } },
    { query: { operation: "maintenance.requestBackup", action: "import" } },
    { query: { operation: "maintenance.requestBackup", action: "export" } },
    { query: { operation: "diagnostics.requestReport", action: "export" } },
    { query: { operation: "diagnostics.requestReport", action: "send" } },
    { query: { operation: "maintenance.requestConnectionTest" } },
    { query: { operation: "diagnostics.requestProjectionRepair" } },
    { query: { operation: "sync.now" } },
    { query: { operation: "maintenance.checkForUpdates" } },
    { query: { operation: "diagnostics.verifyProjections" } },
    { query: { operation: "memory.graph.generate", bookId: "b", mode: "catch-up" }, reads: { maxChapters: 20 } },
    { query: { operation: "memory.graph.generate", bookId: "b", mode: "rebuild", maxChapters: 3 } },
    { query: { operation: "ui.commands.execute", command: { id: "go-shelf" } } },
    { query: { operation: "clipboard.writeText", text: "copied" } },
    { query: { operation: "schedules.control", schedule: { pluginId: "p", id: "daily", action: "run" } } },
    { query: { operation: "sync.requestFlow", flow: { action: "connect" } } },
    { query: { operation: "window.control", request: { action: "restore" } } },
    { query: { operation: "ui.openExternal", url: "https://example.com/" } },
    { query: { operation: "reading.playback", bookId: "b", action: "start" } },
    { query: { operation: "reading.mode.configure", bookId: "b", active: false, modeKey: "m", unitId: "u" } },
    { query: { operation: "llm.infer", model: "smart", images: true } },
    { query: { operation: "llm.infer", model: "fast" }, reads: { images: false } },
  ];
  for (const { query, reads } of queries) {
    expect(normalizeOperationAvailability(query)).toEqual({ ...query, ...reads } as never);
    refused({ ...query, note: "extra" });
  }
  refused({ operation: "resources.openAssociated", resourceId: "r", filename: "notes.md" });
  refused({ operation: "resources.save", resourceId: "r", filename: "n".repeat(257) });
  refused({ operation: "memory.graph.generate", bookId: "b", mode: "all" });
  refused({ operation: "memory.graph.generate", bookId: "b", mode: "rebuild", maxChapters: 0 });
  for (const wrapped of [
    "schedules.control",
    "sync.requestFlow",
    "ui.commands.execute",
    "plugins.callService",
    "window.control",
  ])
    refused({ operation: wrapped });
});

test("a plugin asks about the operations it has, and is told when it names another", () => {
  expect(normalizePluginOperationAvailability({ operation: "sync.now" })).toEqual({ operation: "sync.now" });
  for (const operation of ["maintenance.checkForUpdates", "diagnostics.verifyProjections"])
    expect(() => normalizePluginOperationAvailability({ operation })).toThrow(
      expect.objectContaining({ code: "plugin/invalid-argument" }),
    );
});

test("a named target is text within its limit", () => {
  const targets: { make: (value: unknown) => unknown; max: number }[] = [
    { make: (resourceId) => ({ operation: "resources.save", resourceId }), max: 256 },
    { make: (resourceId) => ({ operation: "resources.openAssociated", resourceId }), max: 256 },
    { make: (provider) => ({ operation: "settings.refreshModelCatalog", provider }), max: 128 },
    { make: (bookId) => ({ operation: "memory.graph.generate", mode: "rebuild", bookId }), max: 256 },
    { make: (bookId) => ({ operation: "library.text.prepare", bookId }), max: 256 },
    { make: (bookId) => ({ operation: "reading.playback", action: "start", bookId }), max: 512 },
    ...["sessionId", "modeKey", "selectModeKey", "unitId"].map((field) => ({
      make: (value: unknown) => ({ operation: "reading.mode.configure", bookId: "b", active: true, [field]: value }),
      max: 512,
    })),
  ];
  for (const { make, max } of targets) {
    expect(() => normalizeOperationAvailability(make("x".repeat(max)))).not.toThrow();
    for (const junk of ["x".repeat(max + 1), "", 7, null]) refused(make(junk));
  }
});

test("the worst condition names the state, and only a refusal blocks", () => {
  const query = normalizeOperationAvailability({ operation: "sync.now" });
  const condition = (state: "satisfied" | "unconfigured" | "unavailable" | "unknown") => ({
    kind: "account" as const,
    state,
    reason: state,
  });
  const satisfied = condition("satisfied"),
    unknown = condition("unknown"),
    unconfigured = condition("unconfigured"),
    unavailable = condition("unavailable");
  const state = (...conditions: Parameters<typeof operationAvailability>[1]) =>
    operationAvailability(query, conditions).state;
  expect(state()).toBe("available");
  expect(state(satisfied)).toBe("available");
  expect(state(satisfied, unknown)).toBe("unknown");
  expect(state(unknown, unconfigured)).toBe("unconfigured");
  expect(state(unknown, unconfigured, unavailable)).toBe("unavailable");
  for (const allowed of [satisfied, unknown])
    expect(() => assertOperationAvailable(operationAvailability(query, [allowed]))).not.toThrow();
  // Without a code of its own, a refusal is the general one.
  for (const blocked of [unconfigured, unavailable])
    expect(() => assertOperationAvailable(operationAvailability(query, [satisfied, blocked]))).toThrow(
      expect.objectContaining({ code: "ui/unavailable" }),
    );
});

function refused(input: unknown) {
  let error: unknown;
  try {
    normalizeOperationAvailability(input);
  } catch (caught) {
    error = caught;
  }
  expect((error as AppError | undefined)?.code, `refuses ${JSON.stringify(input).slice(0, 120)}`).toBeString();
}
