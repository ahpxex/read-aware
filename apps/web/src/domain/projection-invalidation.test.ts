import { expect, test } from "bun:test";
import type { ProjectionInvalidation } from "@read-aware/core";
import { installNativeShell } from "@tests/helpers/native-shell";
import { emitAppEvent } from "../platform/app-events";
import { broadcastDomainEventDrafts } from "../platform/domain-events";
import { createProjectionInvalidationObserver } from "./projection-invalidation";
import { buildPluginContext } from "../features/plugins/runtime/plugin-context";
import { createIpcSyncStore } from "../platform/sync/sync-store";
import { eventCause, reactionActor, stampEventCause } from "../platform/domain-actor";

const tick = () => Bun.sleep(0);
const manifest = { id: "invalidation", name: "Invalidation", version: "1", schemaVersion: 1, requires: {} };

test("coalesced domain and derived app notifications keep the originating reaction", async () => {
  const observe = createProjectionInvalidationObserver(() => true, ["library-changed"]),
    seen: ProjectionInvalidation[] = [];
  const gate = Promise.withResolvers<void>();
  const actor = reactionActor("plugin:origin", "origin-rule", eventCause(stampEventCause({}))!);
  const off = observe(async (event) => {
    seen.push(event);
    if (event.source === "initial") await gate.promise;
  });
  try {
    broadcastDomainEventDrafts([{ type: "book.starred", origin: actor, payload: { bookId: "book", starred: true } }]);
    await Promise.resolve();
    emitAppEvent("library-changed", {}, actor);
    gate.resolve();
    await tick();
    expect(seen).toHaveLength(2);
    expect(seen[1]?.source).toBe("mixed");
    expect(() => reactionActor("plugin:origin", "origin-rule", eventCause(seen[1]!)!)).toThrow(
      expect.objectContaining({ code: "plugin/event-cycle" }),
    );
  } finally {
    gate.resolve();
    off();
  }
});

test("authorized domain observers receive serial reload hints, not remote business events", async () => {
  const actor = buildPluginContext({ ...manifest, permissions: ["library:read", "conversations:read"] }, "1", []);
  const ungranted = buildPluginContext(manifest, "1", []);
  actor.lifecycle.promote();
  const library: ProjectionInvalidation[] = [],
    conversations: ProjectionInvalidation[] = [],
    events: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  try {
    expect(ungranted.context.domains.library).toBeUndefined();
    expect(ungranted.context.domains.conversations).toBeUndefined();
    actor.context.domains.library!.events.observeInvalidation(async (event) => {
      library.push(event);
      if (event.revision === 1) await gate.promise;
    });
    actor.context.domains.conversations!.events.observeInvalidation((event) => {
      conversations.push(event);
    });
    actor.context.domains.library!.events.subscribe("book.starred", (event) => {
      events.push(event);
    });
    expect(library).toEqual([{ revision: 1, source: "initial" }]);
    await tick();
    emitAppEvent("projections-invalidated", { source: "remote" });
    emitAppEvent("projections-invalidated", { source: "restore" });
    await tick();
    expect(events).toEqual([]);
    expect(library.length).toBe(1);
    expect(conversations.at(-1)).toEqual({ revision: 2, source: "mixed" });
    gate.resolve();
    await tick();
    expect(library.at(-1)).toEqual({ revision: 2, source: "mixed" });
    broadcastDomainEventDrafts([{ type: "book.starred", payload: { bookId: "PRIVATE", starred: true } }]);
    await tick();
    expect(library.at(-1)).toEqual({ revision: 3, source: "local" });
    expect(conversations.length).toBe(2);
    expect(events.length).toBe(1);
    emitAppEvent("conversations-changed", {});
    await tick();
    expect(conversations.at(-1)).toEqual({ revision: 3, source: "host" });
    expect(JSON.stringify(library)).not.toContain("PRIVATE");
    actor.lifecycle.stop();
    emitAppEvent("projections-invalidated", { source: "remote" });
    await tick();
    expect(library.length).toBe(3);
    expect(conversations.length).toBe(3);
    expect(() => actor.context.domains.library!.events.observeInvalidation(() => {})).toThrow();
  } finally {
    gate.resolve();
    actor.lifecycle.stop();
    ungranted.lifecycle.stop();
  }
});

test("observer limits, failed callbacks and disposal do not block peers or leak slots", async () => {
  const observe = createProjectionInvalidationObserver(() => true, []);
  const lifetime = new AbortController();
  const seen: ProjectionInvalidation[] = [];
  const off = observe((event) => {
    seen.push(event);
    throw Error("controlled callback failure");
  }, lifetime.signal);
  const subscriptions = Array.from({ length: 63 }, () => observe(() => {}));
  try {
    expect(() => observe(() => {})).toThrow("Too many");
    await tick();
    emitAppEvent("projections-invalidated", { source: "remote" });
    await tick();
    expect(seen.length).toBe(2);
    lifetime.abort();
    off();
    const replacement = observe(() => {});
    replacement();
    expect(() => observe(() => {}, lifetime.signal)).toThrow();
  } finally {
    off();
    subscriptions.forEach((dispose) => dispose());
  }
});

test("sync notifications follow committed projection commands, including partial-cycle and backfill paths", async () => {
  const actor = buildPluginContext({ ...manifest, permissions: ["library:read", "conversations:read"] }, "1", []);
  actor.lifecycle.promote();
  const gate = Promise.withResolvers<void>();
  // Applying pulled events moves the clock past the device's stamps.
  const native = installNativeShell().answer("local_device_get", {
    deviceId: "invalidation-test",
    lastHlcWallMs: null,
    lastHlcCounter: null,
  });
  const seen: ProjectionInvalidation[] = [];
  actor.context.domains.library!.events.observeInvalidation((event) => {
    seen.push(event);
  });
  const store = createIpcSyncStore();
  try {
    await tick();
    native.answer("apply_remote_events", async () => {
      await gate.promise;
      return { applied: 1, appended: 1, replayed: false, deferred: false, dormant: 0 };
    });
    const applying = store.applyRemote([]);
    await tick();
    expect(seen.length).toBe(1);
    gate.resolve();
    await applying;
    await tick();
    expect(seen.at(-1)?.source).toBe("remote");
    // A later cycle failure must not hide the earlier committed page.
    native.fail("apply_remote_events", "db/locked", "private failure");
    await expect(store.applyRemote([])).rejects.toMatchObject({ code: "db/locked" });
    await tick();
    expect(seen.length).toBe(2);
    native.answer("apply_remote_events", { applied: 0, appended: 0, replayed: false, deferred: false, dormant: 0 });
    await store.applyRemote([]);
    await tick();
    expect(seen.length).toBe(2);
    native.answer("stage_remote_events", 3);
    await store.stageRemote([], []);
    await tick();
    expect(seen.length).toBe(2);
    native.answer("finalize_staged_events", null);
    await store.finalizeStaged();
    await tick();
    expect(seen.length).toBe(3);
    native.answer("checkpoint_restore_bootstrap", {
      id: 1,
      blobKey: "private-key",
      schemaVersion: 1,
      hlc: { wallMs: 1, counter: 0, deviceId: "remote" },
      remoteSeq: 3,
      eventCount: 3,
      byteSize: 64,
      origin: "remote",
      published: true,
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    await store.restoreBootstrapCheckpoint("private-key");
    await tick();
    expect(seen.length).toBe(4);
    native.answer("sync_backfill_events", { appended: 0, cursor: 0, complete: false, replayed: false });
    await store.backfillEvents([], []);
    await tick();
    expect(seen.length).toBe(4);
    native.answer("sync_backfill_events", { appended: 1, cursor: 1, complete: false, replayed: true });
    await store.backfillEvents([], []);
    await tick();
    expect(seen.length).toBe(5);
    native.answer("sync_backfill_settle", { frontierSeq: 1, cursor: 1, complete: true });
    await store.settleBackfill();
    await tick();
    expect(seen.length).toBe(6);
    expect(JSON.stringify(seen)).not.toMatch(/private|Private/);
  } finally {
    gate.resolve();
    actor.lifecycle.stop();
    native.restore();
  }
});
