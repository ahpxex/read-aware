import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as events from "@/platform/domain-events";
import { commitAnnotationMutations } from "./annotation-mutations";

let native: NativeShell;
const cleanups: (() => void)[] = [];
const own = <T extends { mockRestore(): void }>(spy: T): T => {
  cleanups.push(() => spy.mockRestore());
  return spy;
};
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  native.restore();
});
const changes = [
  { op: "updateNote" as const, annotationId: "note", body: "New", expectedRevision: `ann1:${"a".repeat(64)}` },
];

test("native conditional commit owns events and broadcasts only a successful transaction", async () => {
  const mint = own(spyOn(events, "mintEventRows").mockResolvedValue([]));
  const broadcast = own(spyOn(events, "broadcastDomainEventDrafts").mockImplementation(() => {}));
  native.fail("annotations_commit", "annotations/conflict", "Stale");
  await expect(commitAnnotationMutations(changes, "plugin:writer")).rejects.toMatchObject({
    code: "annotations/conflict",
  });
  expect(broadcast).not.toHaveBeenCalled();
  expect(mint).toHaveBeenCalledWith([
    { type: "note.updated", payload: { noteId: "note", body: "New" }, origin: "plugin:writer" },
  ]);
  const receipt = { atomic: true as const, changes: [{ annotationId: "note", revision: "next" }] };
  native.answer("annotations_commit", receipt);
  expect(await commitAnnotationMutations(changes, "agent")).toEqual(receipt);
  expect(native.callsTo("annotations_commit").at(-1)).toEqual({
    events: [],
    conditions: [{ annotationId: "note", expectedRevision: changes[0].expectedRevision }],
  });
  expect(broadcast).toHaveBeenCalledTimes(1);
});

test("retirement while minting prevents IPC and never announces a write", async () => {
  const controller = new AbortController();
  own(
    spyOn(events, "mintEventRows").mockImplementation(async () => {
      controller.abort();
      return [];
    }),
  );
  const broadcast = own(spyOn(events, "broadcastDomainEventDrafts").mockImplementation(() => {}));
  await expect(commitAnnotationMutations(changes, "plugin:retiring", controller.signal)).rejects.toMatchObject({
    code: "annotations/cancelled",
  });
  expect(native.calls).toEqual([]);
  expect(broadcast).not.toHaveBeenCalled();
});
