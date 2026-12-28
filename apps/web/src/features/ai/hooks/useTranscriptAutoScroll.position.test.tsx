/**
 * Where the chat transcript stands while a reply arrives, in both reading
 * modes. The harness gives the transcript a layout jsdom cannot compute (a
 * 400 px viewport over contents of a set height) and a `scrollTo` that moves
 * it, so each test reads the position the reader ends up at.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { placeAt } from "@read-aware/ui/testing";
import { aiPreferencesAtom } from "@/state/ui";
import type { ChatAssistantPart, ChatMessage } from "../lib/chat-types";
import { useTranscriptAutoScroll } from "./useTranscriptAutoScroll";

const VIEWPORT = 400;
const store = getDefaultStore();
const original = store.get(aiPreferencesAtom);
let app: AppDom;
let height: number;
let viewport: number;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null); // the reading mode is a stored preference
  height = 1000;
  viewport = VIEWPORT;
  const prototype = app.window.HTMLElement.prototype;
  Object.defineProperties(prototype, {
    clientHeight: { configurable: true, get: () => viewport },
    scrollHeight: { configurable: true, get: () => height },
  });
  prototype.scrollTo = function (this: HTMLElement, options: ScrollToOptions) {
    moveTo(this, Math.min(options.top!, height - viewport));
  } as typeof prototype.scrollTo;
});
afterEach(async () => {
  await act(async () => store.set(aiPreferencesAtom, original));
  await app.cleanup();
});

/** The transcript at `top`, with the event a browser sends for the move. */
function moveTo(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new app.window.Event("scroll"));
}

type Turn = { messages: ChatMessage[]; streamingParts: ChatAssistantPart[]; isStreaming: boolean; isLoading: boolean };
const settled: Turn = { messages: [], streamingParts: [], isStreaming: false, isLoading: false };
const message = (id: string, role: "user" | "assistant"): ChatMessage => ({
  id,
  role,
  content: id,
  createdAt: "2026-12-20T09:00:00.000Z",
});
const text = (value: string): ChatAssistantPart[] => [{ type: "text", text: value }];

function Harness(turn: Turn) {
  const scroll = useTranscriptAutoScroll(turn);
  return (
    <div role="log" ref={scroll.containerRef}>
      <div ref={scroll.contentRef}>
        <div
          role="group"
          aria-label={scroll.liveTurnId ?? "no live turn"}
          ref={(node) => {
            scroll.liveTurnRef.current = node;
            // The question sits 700 px down the transcript, whatever is scrolled away.
            if (node) {
              const scroller = node.closest<HTMLElement>("[role=log]")!;
              placeAt(scroller, { top: 50, left: 0, width: 300, height: VIEWPORT });
              placeAt(node, { top: 50 + 700 - scroller.scrollTop, left: 0, width: 300, height: 40 });
            }
          }}
          style={{ minHeight: scroll.liveTurnMinHeight }}
        />
      </div>
    </div>
  );
}

async function follow(followStreaming: boolean) {
  await act(async () => store.set(aiPreferencesAtom, { ...original, followStreaming }));
}
const show = (turn: Partial<Turn>) => app.render(<Harness {...settled} {...turn} />);
const log = () => app.screen.getByRole("log");
const asked = [message("q1", "user"), message("a1", "assistant"), message("q2", "user")];

test("a conversation opens at its latest turn", async () => {
  await follow(false);
  await show({ isLoading: true });
  expect(log().scrollTop).toBe(0);
  await show({ messages: asked.slice(0, 2) });
  expect(log().scrollTop).toBe(1000);
  expect(app.screen.getByRole("group", { name: "no live turn" })).toBeDefined();
});

test("a sent question is pinned just under the top and the reply streams in below it, without moving", async () => {
  await follow(false);
  await show({ messages: asked.slice(0, 2) });
  height = 2000;
  await show({ messages: asked, isStreaming: true });

  // 700 px down, less the 16 px gap above it.
  expect(log().scrollTop).toBe(684);
  // Room for the reply: the viewport less the gaps above and below the turn.
  expect(app.screen.getByRole("group", { name: "q2" }).style.minHeight).toBe("368px");

  height = 3000;
  await show({ messages: asked, isStreaming: true, streamingParts: text("A long answer") });
  expect(log().scrollTop).toBe(684);

  // The settled reply stays where it was read; the turn keeps its room.
  await show({ messages: [...asked, message("a2", "assistant")] });
  expect(log().scrollTop).toBe(684);
  expect(app.screen.getByRole("group", { name: "q2" }).style.minHeight).toBe("368px");
});

test("an assistant message at the end of a streaming transcript opens no turn", async () => {
  await follow(false);
  await show({ messages: asked.slice(0, 2), isStreaming: true });
  expect(app.screen.getByRole("group", { name: "no live turn" })).toBeDefined();
});

test("following keeps the newest text in view as each piece arrives", async () => {
  await follow(true);
  await show({ messages: asked, isStreaming: true });
  expect(log().scrollTop).toBe(600);
  expect(app.screen.getByRole("group", { name: "q2" }).style.minHeight).toBe("");
  height = 1300;
  await show({ messages: asked, isStreaming: true, streamingParts: text("An answer") });
  expect(log().scrollTop).toBe(900);
  height = 1700;
  await show({ messages: asked, isStreaming: true, streamingParts: text("An answer that goes on") });
  expect(log().scrollTop).toBe(1300);
});

test("scrolling up stops the following, until the reader is back within 48 px of the end", async () => {
  await follow(true);
  await show({ messages: asked, isStreaming: true });
  const arrive = async (value: string, to: number) => {
    height = to;
    await show({ messages: asked, isStreaming: true, streamingParts: text(value) });
  };
  moveTo(log(), 500);
  await arrive("one", 1200);
  expect(log().scrollTop).toBe(500);

  // 48 px short of the end is still away from it.
  moveTo(log(), 1200 - VIEWPORT - 48);
  await arrive("two", 1400);
  expect(log().scrollTop).toBe(1200 - VIEWPORT - 48);

  moveTo(log(), 1400 - VIEWPORT - 47);
  await arrive("three", 1600);
  expect(log().scrollTop).toBe(1600 - VIEWPORT);
});

test("a settling scroll of one pixel is not the reader scrolling up; two are", async () => {
  await follow(true);
  await show({ messages: asked, isStreaming: true });
  moveTo(log(), 599);
  height = 1200;
  await show({ messages: asked, isStreaming: true, streamingParts: text("one") });
  expect(log().scrollTop).toBe(800);
  moveTo(log(), 798);
  height = 1400;
  await show({ messages: asked, isStreaming: true, streamingParts: text("two") });
  expect(log().scrollTop).toBe(798);
});

test("a transcript that grows taller moves up to keep its lines in place, and goes on following", async () => {
  await follow(true);
  await show({ messages: asked, isStreaming: true });
  // The reader's top bar leaves: 48 px more room, taken at the top.
  viewport = VIEWPORT + 48;
  moveTo(log(), 552);
  height = 1200;
  await show({ messages: asked, isStreaming: true, streamingParts: text("one") });
  expect(log().scrollTop).toBe(1200 - VIEWPORT - 48);
  // The reader scrolling up is still told apart.
  moveTo(log(), 500);
  height = 1400;
  await show({ messages: asked, isStreaming: true, streamingParts: text("two") });
  expect(log().scrollTop).toBe(500);
});

test("a new question brings the view back to the end after the reader scrolled away", async () => {
  await follow(true);
  await show({ messages: asked, isStreaming: true });
  moveTo(log(), 100);
  await show({ messages: [...asked, message("a2", "assistant")] });
  expect(log().scrollTop).toBe(100);
  height = 1500;
  await show({ messages: [...asked, message("a2", "assistant"), message("q3", "user")], isStreaming: true });
  expect(log().scrollTop).toBe(1100);
  height = 1600;
  await show({
    messages: [...asked, message("a2", "assistant"), message("q3", "user")],
    isStreaming: true,
    streamingParts: text("Next"),
  });
  expect(log().scrollTop).toBe(1200);
});

test("another conversation starts at its own end, with no turn pinned from the last", async () => {
  await follow(false);
  await show({ messages: asked, isStreaming: true });
  expect(app.screen.getByRole("group", { name: "q2" })).toBeDefined();
  await show({ isLoading: true });
  height = 5000;
  await show({ messages: [message("other", "user")] });
  expect(log().scrollTop).toBe(5000);
  expect(app.screen.getByRole("group", { name: "no live turn" })).toBeDefined();
});
