import { expect, spyOn, test } from "bun:test";
import * as events from "@/platform/domain-events";
import { installNativeShell } from "@tests/helpers/native-shell";
import { clearConversation } from "./conversation-store";
import { deferred } from "@tests/helpers/entity-host";

test("conversation clear checks cancellation after envelope preparation, before native dispatch", async () => {
  const entered = deferred(),
    gate = deferred(),
    controller = new AbortController();
  const native = installNativeShell();
  const mint = spyOn(events, "mintEventRows").mockImplementation(async (drafts) => {
    expect(drafts).toEqual([
      { type: "aiConversation.cleared", payload: { conversationId: "a" }, origin: "plugin:clear-proof" },
    ]);
    entered.resolve();
    await gate.promise;
    return [];
  });
  try {
    const pending = clearConversation("a", "plugin:clear-proof", controller.signal);
    await entered.promise;
    controller.abort(new Error("book grant changed"));
    gate.resolve();
    await expect(pending).rejects.toThrow("book grant changed");
    expect(native.calls).toEqual([]);
  } finally {
    gate.resolve();
    mint.mockRestore();
    native.restore();
  }
});

test("a dispatched clear retains its receipt and uses one event transaction, without a second projection clear", async () => {
  const entered = deferred(),
    gate = deferred(),
    controller = new AbortController(),
    observed: unknown[] = [];
  const native = installNativeShell().answer("commit_events", async () => {
    entered.resolve();
    await gate.promise;
    // What the store reports for the (stubbed, empty) batch it was sent.
    return { appended: 0, applied: 0 };
  });
  const mint = spyOn(events, "mintEventRows").mockResolvedValue([]);
  const off = events.onDomainEventBroadcast((event) => {
    if (event.type === "aiConversation.cleared") observed.push(event.payload);
  });
  try {
    const pending = clearConversation("a", "plugin:clear-proof", controller.signal);
    await entered.promise;
    controller.abort(new Error("after dispatch"));
    gate.resolve();
    await pending;
    expect(native.calls.map((call) => call.command)).toEqual(["commit_events"]);
    expect(observed).toEqual([{ conversationId: "a" }]);
  } finally {
    gate.resolve();
    off();
    mint.mockRestore();
    native.restore();
  }
});
