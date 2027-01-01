/** A search leads to a message: the transcript that has it brings it to its top, once, until the reader takes hold. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { createStore, Provider } from "jotai";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import type { ChatMessage } from "../lib/chat-types";
import { CHAT_MESSAGE_ATTR } from "../lib/reply-selection";
import { foundMessageAtom } from "../state/found-message";
import { useFoundMessage } from "./useFoundMessage";

const message = (id: string) => ({ id, role: "user", content: id, createdAt: "" }) as ChatMessage;
/** Where each message begins in the list; the viewport itself is at the top of the window. */
let tops: Record<string, number>;
let resized: () => void;
let dom: TestDom;
let store: ReturnType<typeof createStore>;
const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");

beforeEach(() => {
  dom = installDom();
  store = createStore();
  tops = { a: 0, b: 400, c: 900 };
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {
        resized = () => {};
      }
    },
  });
  dom.window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const id = this.getAttribute(CHAT_MESSAGE_ATTR);
    const list = this.closest("[data-list]");
    return new dom.window.DOMRect(0, id ? tops[id]! - (list?.scrollTop ?? 0) : 0, 400, 100);
  };
});
afterEach(async () => {
  await dom.cleanup();
  if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
  else Reflect.deleteProperty(globalThis, "ResizeObserver");
});

function List({ messages }: { messages: ChatMessage[] }) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  useFoundMessage(viewport, messages);
  return (
    <div ref={setViewport} data-list="">
      <div>
        {messages.map(({ id }) => (
          <p key={id} {...{ [CHAT_MESSAGE_ATTR]: id }}>
            {id}
          </p>
        ))}
      </div>
    </div>
  );
}
const show = (messages: ChatMessage[]) =>
  dom.render(
    <Provider store={store}>
      <List messages={messages} />
    </Provider>,
  );
// The scrolling list itself has no role.
const list = () => dom.window.document.querySelector<HTMLElement>("[data-list]")!;

test("the message waits for the conversation that has it, and is then at the top", async () => {
  store.set(foundMessageAtom, "b");
  await show([message("x")]);
  expect(store.get(foundMessageAtom)).toBe("b");
  await show([message("a"), message("b"), message("c")]);
  expect(list().scrollTop).toBe(384);
  expect(store.get(foundMessageAtom)).toBeNull();
});

test("it stays there while what is above it takes its height, until the reader takes hold", async () => {
  await show([message("a"), message("b"), message("c")]);
  await act(async () => store.set(foundMessageAtom, "b"));
  tops.b = 600;
  resized();
  expect(list().scrollTop).toBe(584);
  list().dispatchEvent(new dom.window.Event("wheel"));
  tops.b = 800;
  resized();
  expect(list().scrollTop).toBe(584);
});

test("the same message can be found again", async () => {
  await show([message("a"), message("b"), message("c")]);
  await act(async () => store.set(foundMessageAtom, "c"));
  list().scrollTop = 0;
  await act(async () => store.set(foundMessageAtom, "c"));
  expect(list().scrollTop).toBe(884);
});
