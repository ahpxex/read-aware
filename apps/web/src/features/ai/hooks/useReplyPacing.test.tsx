import { afterEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { appSettingsAtom } from "@/state/ui";
import type { ChatAssistantPart, ChatMessage } from "../lib/chat-types";
import { useReplyPacing, type PacedReply } from "./useReplyPacing";

const restore: (() => void)[] = [];
afterEach(() => {
  while (restore.length > 0) restore.pop()?.();
});

function installDom() {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return dom;
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const question: ChatMessage = { id: "u1", role: "user", content: "How did they meet?", createdAt: "" };
const earlier: ChatMessage = { id: "a0", role: "assistant", content: "An earlier reply.", createdAt: "" };
const burst = "They met properly only once, at Katerina's house. ".repeat(4);

async function harness() {
  const dom = installDom();
  const root = createRoot(dom.window.document.getElementById("root")!);
  restore.push(() => act(() => root.unmount()));
  let latest: PacedReply | undefined;
  function Probe(props: { messages: ChatMessage[]; isStreaming: boolean; streamingParts: ChatAssistantPart[] }) {
    latest = useReplyPacing({ ...props, isLoading: false, streamingId: props.isStreaming ? "a1" : null });
    return null;
  }
  const render = (props: { messages: ChatMessage[]; isStreaming: boolean; streamingParts: ChatAssistantPart[] }) =>
    act(() => root.render(<Probe {...props} />));
  const shownProse = () =>
    (latest?.streamingParts ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
  return { render, shownProse, latest: () => latest! };
}

test("a burst of prose is revealed evenly, and the saved reply waits until it has all been shown", async () => {
  const { render, shownProse, latest } = await harness();
  await render({ messages: [earlier, question], isStreaming: true, streamingParts: [] });
  await render({ messages: [earlier, question], isStreaming: true, streamingParts: [{ type: "text", text: burst }] });
  expect(shownProse().length).toBeLessThan(burst.length);

  await wait(150);
  const midway = shownProse().length;
  expect(midway).toBeGreaterThan(0);
  expect(midway).toBeLessThan(burst.length);
  expect(burst.startsWith(shownProse())).toBe(true);

  // The turn ends in the same render its reply is saved: the reply stays out
  // of the transcript, still live, while the held-back prose lands.
  const reply: ChatMessage = {
    id: "a1",
    role: "assistant",
    content: burst,
    createdAt: "",
    parts: [{ type: "text", text: burst }],
  };
  await render({ messages: [earlier, question, reply], isStreaming: false, streamingParts: [] });
  expect(latest().isStreaming).toBe(true);
  expect(latest().messages.map((m) => m.id)).toEqual(["a0", "u1"]);

  await wait(700);
  expect(latest().isStreaming).toBe(false);
  expect(latest().messages.map((m) => m.id)).toEqual(["a0", "u1", "a1"]);
});

test("a failed reply and readers with motion off see the stream as it arrives", async () => {
  const { render, shownProse, latest } = await harness();
  await render({ messages: [question], isStreaming: true, streamingParts: [] });
  await render({ messages: [question], isStreaming: true, streamingParts: [{ type: "text", text: burst }] });
  const failed: ChatMessage = { id: "a1", role: "assistant", content: "Half", createdAt: "", error: "network" };
  await render({ messages: [question, failed], isStreaming: false, streamingParts: [] });
  expect(latest().isStreaming).toBe(false);
  expect(latest().messages.at(-1)?.id).toBe("a1");

  const store = getDefaultStore();
  const original = store.get(appSettingsAtom);
  restore.push(() => act(() => store.set(appSettingsAtom, original)));
  await act(() => store.set(appSettingsAtom, { ...original, motion: "reduced" }));
  await render({ messages: [question], isStreaming: true, streamingParts: [] });
  await render({ messages: [question], isStreaming: true, streamingParts: [{ type: "text", text: burst }] });
  expect(shownProse()).toBe(burst);
});
