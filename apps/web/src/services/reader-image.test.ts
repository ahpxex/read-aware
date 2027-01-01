import { expect, test } from "bun:test";
import { AppError, type ReaderImageRequest } from "@read-aware/core";
import { ReadingSessionController } from "../domain/reading-session-controller";
import { ReaderImageService } from "./reader-image";
import { buildPluginContext } from "../features/plugins/runtime/plugin-context";
import { actorCause, causalActor, eventCause, reactionActor } from "../platform/domain-actor";

const view = { scale: 1, rotation: 0, panX: 0, panY: 0 };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function fixture() {
  const reading = new ReadingSessionController(() => {});
  const sessionId = reading.begin("book"),
    location = { bookId: "book", contentVersion: "v1", cfi: "start" };
  reading.attach(sessionId, { navigate: async () => location, step: async () => location }, location);
  const service = new ReaderImageService(reading, () => {});
  let token = 0,
    closes = 0;
  const binding = service.bind(
    { id: "image", bookId: "book", sessionId },
    {
      apply: (_request, nextToken) => {
        token = nextToken;
      },
      close: () => {
        closes++;
      },
    },
    view,
  );
  return {
    reading,
    service,
    binding,
    get token() {
      return token;
    },
    get closes() {
      return closes;
    },
  };
}

test("image observations retain coalesced ancestors, callback failures and null retirement without laundering bound initial reads", async () => {
  const f = fixture(),
    held = Promise.withResolvers<void>();
  const root = causalActor("user"),
    a = reactionActor("plugin:a", "a", actorCause(root)!),
    b = reactionActor("plugin:b", "b", actorCause(root)!);
  const values: { value: unknown; source: object }[] = [];
  const stop = f.service.observe(async (value, source) => {
    values.push({ value, source });
    if (values.length === 1) await held.promise;
    if (values.length === 2) throw Error("retry on next trigger");
  }, a);
  try {
    expect(eventCause(values[0].source)).toBe(actorCause(a));
    f.binding.publish({ ...view, scale: 2 }, 0, a);
    f.binding.publish({ ...view, scale: 3 }, 0, b);
    held.resolve();
    await tick();
    expect(values).toHaveLength(2);
    expect(values[1].value).toMatchObject({ scale: 3 });
    for (const step of ["a", "b"])
      expect(() => reactionActor("plugin:c", step, eventCause(values[1].source)!)).toThrow(
        expect.objectContaining({ code: "plugin/event-cycle" }),
      );
    f.binding.dispose(b);
    await tick();
    expect(values[2].value).toBeNull();
    expect(() => reactionActor("plugin:c", "a", eventCause(values[2].source)!)).toThrow(
      expect.objectContaining({ code: "plugin/event-cycle" }),
    );
  } finally {
    held.resolve();
    stop();
    f.binding.dispose();
  }
});

test("native takeover cannot acknowledge an older command; replacement cannot count as its requested close", async () => {
  const f = fixture(),
    requested = causalActor("plugin:image"),
    user = causalActor("user");
  try {
    const pending = f.service.control({ id: "image", action: "zoom-in" }, undefined, requested).catch((error) => error);
    f.binding.publish({ ...view, scale: 2.5 }, f.token, user);
    expect(await pending).toMatchObject({ code: "reader/superseded" });
    expect(eventCause(f.service.snapshot()!)).toBe(actorCause(user));
    const close = f.service.control({ id: "image", action: "close" }, undefined, requested).catch((error) => error);
    f.binding.dispose(user);
    expect(await close).toMatchObject({ code: "reader/superseded" });
  } finally {
    f.binding.dispose();
  }
});

test("image commands require current identity, reject extra authority and wait for a matching commit", async () => {
  const f = fixture();
  try {
    for (const request of [
      { id: "image", action: "open" },
      { id: "image", action: "reset", url: "file://secret" },
      { id: "image", action: "pan", dx: Infinity, dy: 0 },
      { id: "image", action: "pan", dx: 2, dy: 0 },
    ]) {
      expect(() => f.service.control(request as ReaderImageRequest)).toThrow();
    }
    await expect(f.service.control({ id: "old-image", action: "close" })).rejects.toMatchObject({
      code: "reader/superseded",
    });
    let settled = false;
    const pending = f.service.control({ id: "image", action: "zoom-in" }).then((result) => {
      settled = true;
      return result;
    });
    await tick();
    expect(settled).toBe(false);
    f.binding.publish({ ...view, scale: 1.5 }, f.token - 1);
    await tick();
    expect(settled).toBe(false);
    f.binding.publish({ ...view, scale: 1.5 }, f.token);
    expect(await pending).toMatchObject({ status: "updated", snapshot: { scale: 1.5 } });
    const close = f.service.control({ id: "image", action: "close" });
    expect(f.closes).toBe(1);
    f.binding.dispose();
    expect(await close).toEqual({ status: "closed", id: "image" });
    expect(f.service.snapshot()).toBeNull();
  } finally {
    f.binding.dispose();
  }
});

test("new intent, cancellation and session retirement cannot acknowledge stale image controls", async () => {
  const f = fixture();
  try {
    const first = f.service.control({ id: "image", action: "zoom-in" }).catch((error) => error);
    const abort = new AbortController();
    const next = f.service.control({ id: "image", action: "rotate" }, abort.signal).catch((error) => error);
    expect(await first).toMatchObject({ code: "reader/superseded" });
    abort.abort(new AppError("plugin/cancelled", "Retired"));
    expect(await next).toMatchObject({ code: "plugin/cancelled" });
    const last = f.service.control({ id: "image", action: "close" }).catch((error) => error);
    f.reading.begin("other");
    expect(await last).toMatchObject({ code: "reader/superseded" });
    expect(f.service.snapshot()).toBeNull();
  } finally {
    f.binding.dispose();
  }
});

test("image observers coalesce during slow callbacks and stop on disposal", async () => {
  const f = fixture(),
    held = Promise.withResolvers<void>(),
    values: unknown[] = [];
  const stop = f.service.observe(async (value) => {
    values.push(value);
    if (values.length === 1) await held.promise;
  });
  try {
    for (let i = 2; i <= 8; i++) f.binding.publish({ ...view, scale: i }, 0);
    expect(values).toHaveLength(1);
    held.resolve();
    await tick();
    expect(values).toHaveLength(2);
    expect(values[1]).toMatchObject({ scale: 8 });
    stop();
    f.binding.dispose();
    await tick();
    expect(values).toHaveLength(2);
  } finally {
    held.resolve();
    stop();
    f.binding.dispose();
  }
});

test("a plugin enlarges a picture of a book it may read, in a reader it may move", async () => {
  for (const permissions of [
    [],
    ["reading:read"],
    ["reading:write"],
    ["library:read"],
    ["library:read", "reading:read"],
    ["library:read", "reading:write"],
  ] as const) {
    const plugin = buildPluginContext(
      {
        id: "image-grants",
        name: "Image",
        version: "1",
        schemaVersion: 1,
        requires: {},
        permissions: [...permissions],
      },
      "1",
      [],
    );
    plugin.lifecycle.promote();
    const open = plugin.context.services.ui.reader?.image?.open;
    expect({ permissions, open: !!open }).toEqual({
      permissions,
      open: permissions.includes("library:read" as never) && permissions.includes("reading:write" as never),
    });
    plugin.lifecycle.stop();
    await plugin.lifecycle.drainCleanups();
    const query = { image: { bookId: "b", contentVersion: "v", sectionIndex: 0, index: 0 } };
    if (open) expect(() => open(query)).toThrow();
  }
});
