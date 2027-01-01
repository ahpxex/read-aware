import { expect, spyOn, test } from "bun:test";
import { ReadingSessionController } from "../domain/reading-session-controller";
import { ReaderFocusService, readerFocus } from "./reader-focus";
import { createReaderPort } from "../features/ai/agent/ports/reader-port";
import { JSDOM } from "jsdom";
import { readingRuntime } from "../domain/reading-runtime";
import { actorCause, causalActor, eventCause, stampEventCause } from "../platform/domain-actor";
import { focusReaderElement } from "../features/reader/lib/reader-focus-target";
import { readingInputContext } from "../features/reader/lib/reading-document-input";
import { readingRenderActor } from "../features/reader/lib/reading-render-context";

test("semantic focus checks live session identity, ignores retired bindings and never navigates", async () => {
  const reading = new ReadingSessionController(() => {}),
    service = new ReaderFocusService(reading);
  const id = reading.begin("book"),
    at = { bookId: "book", contentVersion: "v1", cfi: "at" };
  reading.attach(id, { navigate: async () => at, step: async () => at }, at);
  const before = reading.snapshot();
  let calls = 0;
  expect(await service.focus("chat")).toMatchObject({ status: "not-focused", reason: "missing" });
  const old = service.bind("content", {
    sessionId: id,
    bookId: "book",
    focus: () => {
      throw new Error("retired binding");
    },
  });
  const release = service.bind("content", {
    sessionId: id,
    bookId: "book",
    focus: () => {
      calls++;
      return { status: "focused" };
    },
  });
  old();
  expect(await service.focus("content", undefined, { sessionId: id, bookId: "book" })).toEqual({
    status: "focused",
    target: "content",
    sessionId: id,
    bookId: "book",
  });
  expect(reading.snapshot()).toEqual(before);
  expect(calls).toBe(1);
  await expect(service.focus("selector" as never)).rejects.toMatchObject({ code: "reader/invalid-target" });
  await expect(service.focus("content", undefined, { bookId: "other" })).rejects.toMatchObject({
    code: "reader/superseded",
  });
  await expect(service.focus("content", undefined, { selector: "textarea" } as never)).rejects.toMatchObject({
    code: "reader/invalid-target",
  });
  await expect(service.focus("content", AbortSignal.abort())).rejects.toBeDefined();
  expect(calls).toBe(1);
  release();
  expect(await service.focus("content")).toMatchObject({ status: "not-focused", reason: "missing" });
  service.bind("content", {
    sessionId: id,
    bookId: "book",
    focus: () => {
      reading.begin("next");
      return { status: "focused" };
    },
  });
  await expect(service.focus("content")).rejects.toMatchObject({ code: "reader/superseded" });
  await expect(service.focus("content")).rejects.toMatchObject({ code: "reader/unavailable" });
});

test("the Agent moves focus through the same service, as itself", async () => {
  const spy = spyOn(readerFocus, "focus").mockResolvedValue({
    status: "not-focused",
    reason: "blocked",
    target: "chat",
    bookId: "book",
    sessionId: "session",
  });
  try {
    const guard = { sessionId: "session", bookId: "book" },
      { signal } = new AbortController();
    expect(await createReaderPort().focus("chat", signal, guard)).toMatchObject({ reason: "blocked" });
    expect(spy).toHaveBeenLastCalledWith("chat", signal, guard, "agent");
  } finally {
    spy.mockRestore();
  }
});

test("moving focus leaves who asked for it on the DOM event, and a click of the reader's nobody", async () => {
  const dom = new JSDOM('<main tabindex="-1"></main><textarea></textarea>'),
    doc = dom.window.document;
  const content = doc.querySelector("main")!,
    chat = doc.querySelector("textarea")!;
  for (const element of [content, chat])
    Object.defineProperty(element, "getClientRects", { value: () => [{ width: 100, height: 20 }] });
  let observed = stampEventCause({});
  doc.addEventListener(
    "focusin",
    (event) => {
      observed = stampEventCause({}, readingRenderActor(readingInputContext(event)));
    },
    true,
  );
  const id = readingRuntime.begin("book"),
    at = { bookId: "book", contentVersion: "v1", cfi: "here" };
  readingRuntime.attach(id, { navigate: async () => at, step: async () => at }, at);
  const release = [
    readerFocus.bind("content", {
      sessionId: id,
      bookId: "book",
      focus: (origin) => focusReaderElement(content, origin),
    }),
    readerFocus.bind("chat", { sessionId: id, bookId: "book", focus: (origin) => focusReaderElement(chat, origin) }),
  ];
  try {
    const source = causalActor("agent");
    for (const [target, element] of [
      ["content", content],
      ["chat", chat],
    ] as const) {
      expect(await readerFocus.focus(target, undefined, undefined, source)).toMatchObject({ status: "focused" });
      expect(doc.activeElement).toBe(element);
      expect(eventCause(observed)).toBe(actorCause(source));
    }
    content.focus();
    expect(eventCause(observed)).not.toBe(actorCause(source));
  } finally {
    for (const stop of release) stop();
    readingRuntime.closed();
    dom.window.close();
  }
});
