import { expect, test } from "bun:test";
import type { DomainEventType } from "@read-aware/core";
import type { PluginBookAccess } from "@read-aware/plugin-types";
import { createConversationsDomain } from "@/domain/conversations";
import { ConversationTurnRequests } from "@/domain/conversation-turn-requests";
import { createPluginBookAccessPolicy, type CurrentBookSnapshot } from "@/domain/plugin-object-access";
import { broadcastDomainEventDrafts, type DomainEventDraft } from "@/platform/domain-events";
import { PluginLifecycleController } from "./plugin-lifecycle";
import { scopePluginConversations } from "./plugin-scoped-conversations";
import { deferred } from "@tests/helpers/entity-host";

function fixture(grant: PluginBookAccess = { mode: "current" }) {
  let current: CurrentBookSnapshot = { bookId: "a", sessionId: "a1" };
  const readers = new Set<() => void>();
  const reader = {
    current: () => current,
    observe: (handler: () => void) => {
      readers.add(handler);
      return () => {
        readers.delete(handler);
      };
    },
  };
  const policy = createPluginBookAccessPolicy(
    grant,
    async () => current,
    (handler) => reader.observe(() => handler(current)),
    () => current,
  );
  const lifecycle = new PluginLifecycleController([]);
  lifecycle.promote();
  const raw = createConversationsDomain("plugin:conversation-proof", lifecycle.signal);
  const requests = new ConversationTurnRequests(() => {}),
    sends: string[] = [];
  const unbind = ["a", "b"].map((id) =>
    requests.bind(
      { kind: "book", id },
      {
        state: () => ({ loading: false, ready: true, generation: "m1", canRetry: true }),
        draft: (text) => {
          sends.push(text);
          return true;
        },
        send: (text) => {
          sends.push(text);
          return true;
        },
        retry: () => true,
      },
    ),
  );
  raw.commands.requestTurn = async (input, signal, release) =>
    requests.request("plugin:conversation-proof", input, signal, release);
  const api = scopePluginConversations(raw, policy, lifecycle, reader, "plugin:conversation-proof");
  return {
    api,
    raw,
    requests,
    sends,
    readers,
    lifecycle,
    switchBook: (bookId: string | null, sessionId = `${bookId}1`) => {
      current = { bookId, sessionId };
      for (const handler of [...readers]) handler();
    },
    close: async () => {
      unbind.forEach((stop) => stop());
      lifecycle.stop();
      await lifecycle.drainCleanups();
    },
  };
}

test("a fixed book's transcript can be read while another book is open, and global access remains explicit", async () => {
  const f = fixture({ mode: "book", bookId: "a" });
  f.switchBook("b");
  const calls: string[] = [];
  f.raw.queries.getBookThread = async (id) => {
    calls.push(id);
    return [{ id: "message", role: "user", content: "Question", createdAt: "t" }];
  };
  try {
    expect((await f.api.queries.getBookThread("a"))[0]?.content).toBe("Question");
    for (const action of [
      () => f.api.queries.getBookThread("b"),
      () => f.api.queries.listThreads(),
      () => f.api.queries.getThread("thread-private"),
      () => f.api.commands!.createThread(),
    ]) {
      expect(action).toThrow(expect.objectContaining({ code: "plugin/object-access-denied" }));
    }
    expect(calls).toEqual(["a"]);
  } finally {
    await f.close();
  }
});

test("current-book transcript reads reject after session replacement and still drain the host read", async () => {
  const f = fixture(),
    entered = deferred(),
    gate = deferred();
  f.raw.queries.getBookThread = async () => {
    entered.resolve();
    await gate.promise;
    return [];
  };
  try {
    const pending = f.api.queries.getBookThread("a");
    await entered.promise;
    f.switchBook("a", "a2");
    await expect(pending).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    gate.resolve();
    await f.lifecycle.drainCleanups();
    expect(f.readers.size).toBe(0);
  } finally {
    gate.resolve();
    await f.close();
  }
});

test("what is open is told of the granted book alone, and nothing once it is closed", async () => {
  const f = fixture();
  const session = (kind: "book" | "global", id: string) => ({
    kind,
    id,
    sessionId: id,
    loading: false,
    streaming: false,
    messageCount: 2,
  });
  f.raw.queries.runtime = async () => ({
    revision: 42,
    selectedGlobalThreadId: "thread-private",
    sessions: [session("book", "a"), session("book", "b"), session("global", "a")],
  });
  try {
    const { runtime } = f.api.queries;
    expect(await runtime()).toEqual({ selectedGlobalThreadId: null, sessions: [session("book", "a")] });
    f.switchBook("b");
    expect(await runtime()).toEqual({ selectedGlobalThreadId: null, sessions: [session("book", "b")] });
    f.switchBook(null);
    expect(await runtime()).toEqual({ selectedGlobalThreadId: null, sessions: [] });
  } finally {
    await f.close();
  }
});

test("pending proposals retain the original book fence; host acceptance releases it and is never automatic", async () => {
  const f = fixture();
  try {
    const input = { target: { kind: "book" as const, id: "a" }, action: "send" as const, text: "Allowed question" };
    const work = f.api.commands!.requestTurn(input);
    input.target.id = "b";
    input.text = "Changed question";
    const request = await work;
    expect(request.status).toBe("pending");
    expect(f.sends).toEqual([]);
    expect(f.readers.size).toBe(1);
    f.switchBook("b");
    expect(f.requests.list("plugin:conversation-proof")[0]?.status).toBe("cancelled");
    expect(() => f.requests.accept(request.id)).toThrow();
    expect(f.readers.size).toBe(0);
    f.switchBook("a");
    const accepted = await f.api.commands!.requestTurn({
      target: { kind: "book", id: "a" },
      action: "send",
      text: "Approved question",
    });
    expect(f.requests.accept(accepted.id).status).toBe("started");
    expect(f.sends).toEqual(["Approved question"]);
    expect(f.readers.size).toBe(0);
    f.switchBook("b");
    expect(f.requests.list("plugin:conversation-proof").at(-1)?.status).toBe("started");
  } finally {
    await f.close();
  }
});

test("canonical conversation events filter books and ignoreSelf before invoking the plugin", async () => {
  const f = fixture(),
    seen: DomainEventType[] = [];
  const subscription = f.api.events.subscribe(
    "aiMessage.appended",
    (event) => {
      seen.push(event.type);
    },
    { ignoreSelf: true },
  );
  const append = (conversationId: string, origin: DomainEventDraft["origin"] = "user") =>
    broadcastDomainEventDrafts([
      {
        type: "aiMessage.appended",
        origin,
        payload: { messageId: "m", conversationId, role: "user", seq: 0, content: "Message" },
      },
    ]);
  try {
    append("thread-private");
    append("b");
    append("a", "plugin:conversation-proof");
    expect(seen).toEqual([]);
    append("a");
    expect(seen).toHaveLength(1);
    f.switchBook("b");
    append("a");
    expect(seen).toHaveLength(1);
    append("b");
    expect(seen).toHaveLength(2);
  } finally {
    subscription.dispose();
    await f.close();
  }
});

test("stopping a reply names the book it was asked about, and stays refused once the reader has left it", async () => {
  const f = fixture(),
    entered = deferred(),
    gate = deferred();
  let captured: unknown, signal: AbortSignal | undefined;
  f.raw.commands.stop = async (target, inputSignal) => {
    captured = target;
    signal = inputSignal;
    entered.resolve();
    await gate.promise;
    return { status: "completed", target };
  };
  try {
    const target = { kind: "book" as const, id: "a" };
    const pending = f.api.commands!.stop(target);
    target.id = "b";
    await entered.promise;
    expect(captured).toEqual({ kind: "book", id: "a" });
    f.switchBook("b");
    expect(signal?.aborted).toBe(true);
    let drained = false;
    const draining = f.lifecycle.drainCleanups().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    gate.resolve();
    await expect(pending).rejects.toMatchObject({ code: "plugin/object-access-denied" });
    await draining;
    expect(() => f.api.commands!.stop({ kind: "book", id: "a" })).toThrow(
      expect.objectContaining({ code: "plugin/object-access-denied" }),
    );
  } finally {
    gate.resolve();
    await f.close();
  }
});
