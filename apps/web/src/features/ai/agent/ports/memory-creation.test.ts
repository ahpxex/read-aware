import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { MemoryRecord } from "@read-aware/core";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as events from "@/platform/domain-events";
import { createMemoryPort } from "./memory-port";
let native: NativeShell;
const restores: (() => void)[] = [];
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  native.restore();
});
function own<T extends { mockRestore(): void }>(spy: T): T {
  restores.push(() => spy.mockRestore());
  return spy;
}
const existing: MemoryRecord = {
  id: "existing",
  scope: "user",
  kind: "fact",
  content: "Fact",
  importance: 0.5,
  evidenceCount: 1,
  pinned: false,
  status: "active",
  createdAt: "now",
  updatedAt: "now",
};
function fixture() {
  // The promotion event is minted as the app mints it, stamped with this install.
  native.answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null });
  const broadcast = own(spyOn(events, "broadcastDomainEventDrafts").mockImplementation(() => {}));
  native.answer("memory_create", { inserted: false, memory: existing });
  return { broadcast, port: createMemoryPort() };
}
test("host uses native admission and only broadcasts actual inserted events", async () => {
  const f = fixture();
  const input = {
    scope: "user" as const,
    kind: "fact" as const,
    content: "Fact",
    origin: "extraction" as const,
    sourceThreadKey: "global:test",
  };
  expect((await f.port.saveMemory(input)).id).toBe("existing");
  expect(native.callsTo("memory_create").at(-1)).toMatchObject({ automatic: true });
  expect(f.broadcast).not.toHaveBeenCalled();
  native.answer("memory_create", { inserted: true, memory: existing });
  await f.port.saveMemory({ ...input, origin: "agent" });
  expect(native.callsTo("memory_create").at(-1)).toMatchObject({ automatic: false });
  expect(f.broadcast).toHaveBeenCalledTimes(1);
});
test("forgotten admission is a failure, never a fabricated successful local row", async () => {
  const f = fixture();
  native.fail("memory_create", "memory/forgotten-suppressed", "Suppressed");
  await expect(
    f.port.saveMemory({
      scope: "user",
      kind: "fact",
      content: "Fact",
      origin: "plugin",
      sourceThreadKey: "global:test",
    }),
  ).rejects.toMatchObject({ code: "memory/forgotten-suppressed" });
  expect(f.broadcast).not.toHaveBeenCalled();
});
