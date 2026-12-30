/**
 * Selecting words of a conversation: the reader's selection bar comes up over
 * them however the selection was made, with smart selection applied, and its
 * actions mark, quote and copy exactly those words; pressing a mark offers the
 * reader's mark menu.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createStore, Provider } from "jotai";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { initI18n } from "@/i18n";
import { selectionSettingsAtom } from "@/state/ui";
import type { AnswerMarks } from "../hooks/useAnswerMarks";
import type { ChatMessage, ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import type { AnswerMark } from "../lib/conversation-store";
import { ChatTranscript } from "./ChatTranscript";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";

installFileGlobals({ localStorage: memoryStorage() });

const at = "2026-12-22T09:00:00.000Z";
const passage: ChatSelectionAttachment = {
  kind: "selection",
  text: "I went to the woods because I wished to live deliberately.",
  cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:58)",
  chapterHref: "where-i-lived.xhtml",
};
const transcript: ChatMessage[] = [
  { id: "u1", role: "user", content: "", attachments: [passage], createdAt: at },
  { id: "a1", role: "assistant", content: "Thoreau wanted to front only the essential facts of life.", createdAt: at },
  {
    id: "u2",
    role: "user",
    content: "Why the woods?",
    attachments: [passage, { kind: "quote", text: "the essential facts", messageId: "a1" }],
    createdAt: at,
  },
  { id: "a2", role: "assistant", content: "Walden Pond was near Concord, on land Emerson owned.", createdAt: at },
];
const markOnPond: AnswerMark = {
  id: "mark-pond",
  conversationId: "walden",
  messageId: "a2",
  quote: "Walden Pond",
  prefix: "",
  suffix: " was near Concord, on land Emerson owned.",
  start: 0,
  color: "yellow",
  style: "highlight",
  createdAt: at,
};

let dom: TestDom;
let marked: Parameters<AnswerMarks["mark"]>[];
let recolored: string[];
let unmarked: string[];
let quoted: ChatQuoteAttachment[];
let store: ReturnType<typeof createStore>;

beforeEach(async () => {
  dom = installDom();
  // jsdom lays nothing out: every box is on screen, and a Range has one to sit at.
  dom.window.Element.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 400, 600);
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 80, 40, 16);
  dom.window.Element.prototype.scrollBy = () => {};
  await initI18n("en");
  [marked, recolored, unmarked, quoted] = [[], [], [], []];
  store = createStore();
  // Most cases select exactly; smart selection has its own.
  store.set(selectionSettingsAtom, { snapToText: false });
});
afterEach(() => dom.cleanup());

const marksOf = (byMessage: ReadonlyMap<string, readonly AnswerMark[]> = new Map()): AnswerMarks => ({
  byMessage,
  loadFailure: null,
  retryLoad: () => {},
  mark: (...call) => marked.push(call),
  recolor: (mark, color) => recolored.push(`${mark.id}:${color}`),
  unmark: (mark) => unmarked.push(mark.id),
});

const show = (marks = marksOf(), messages = transcript) =>
  dom.render(
    <Provider store={store}>
      <ToastProvider>
        <ChatTranscript
          messages={messages}
          isLoading={false}
          isStreaming={false}
          streamingParts={[]}
          streamingId={null}
          status={null}
          marks={marks}
          onQuote={(quote) => quoted.push(quote)}
        />
        <p>The page beside the chat</p>
      </ToastProvider>
    </Provider>,
  );

const wordsOf = (pattern: RegExp) => dom.screen.getByText(pattern).firstChild as Text;
const pointer = (type: string, on: Node, init: PointerEventInit = {}) =>
  (on instanceof dom.window.Element ? on : on.parentElement!).dispatchEvent(
    new dom.window.PointerEvent(type, { bubbles: true, pointerType: "mouse", ...init }),
  );
const point = (node: Node, text: string, after = false) =>
  [node, node.textContent!.indexOf(text) + (after ? text.length : 0)] as const;

/** A drag from one point to another, let go over `releaseOn`. */
async function drag(from: readonly [Node, number], to: readonly [Node, number], releaseOn: Node = to[0]) {
  await act(async () => {
    pointer("pointerdown", from[0], { buttons: 1 });
    dom.window.getSelection()!.setBaseAndExtent(from[0], from[1], to[0], to[1]);
    pointer("pointerup", releaseOn);
  });
}
const bar = () => dom.screen.findByRole("toolbar", { name: "Actions for the selection" });
const noBar = () => expect(dom.screen.queryByRole("toolbar")).toBeNull();
const selected = () => dom.window.getSelection()!.toString();

test("words of a reply can be highlighted, underlined and quoted", async () => {
  await show();
  // The second question asks about the same passage: its quote shows once.
  expect(dom.screen.getAllByText(passage.text)).toHaveLength(1);

  const reply = wordsOf(/Thoreau wanted to front/);
  const words = [point(reply, "essential facts"), point(reply, "essential facts", true)] as const;
  const anchor = {
    quote: "essential facts",
    prefix: "Thoreau wanted to front only the ",
    suffix: " of life.",
    // Counted without whitespace, as the mark is found again.
    start: "Thoreauwantedtofrontonlythe".length,
  };
  await drag(...words);
  await bar();
  await dom.user.click(dom.screen.getByRole("button", { name: "Highlight" }));
  expect(marked).toEqual([[{ messageId: "a1", anchor }, "highlight"]]);
  // Done: the menu and the selection it acted on are gone.
  noBar();
  expect(selected()).toBe("");

  await drag(...words);
  await bar();
  await dom.user.click(dom.screen.getByRole("button", { name: "Underline" }));
  expect(marked[1]).toEqual([{ messageId: "a1", anchor }, "underline"]);

  await drag(...words);
  await bar();
  // A note is on a book's passage, not on a reply.
  expect(dom.screen.queryByRole("button", { name: "Add a note" })).toBeNull();
  await dom.user.click(dom.screen.getByRole("button", { name: "Reply to this" }));
  expect(quoted).toEqual([{ kind: "quote", text: "essential facts", messageId: "a1" }]);
});

test("a drag let go outside the chat, or running past the reply, still offers its words", async () => {
  await show();
  const reply = wordsOf(/Thoreau wanted to front/);
  await drag(point(reply, "essential"), point(reply, "life.", true), dom.screen.getByText("The page beside the chat"));
  await bar();
  expect(selected()).toBe("essential facts of life.");

  // Past the end of the last reply's words (a triple click ends there too).
  const last = wordsOf(/Walden Pond was near/);
  const item = last.parentElement!.closest("[data-answer-message]")!;
  await drag(point(last, "on land"), [item, item.childNodes.length]);
  await bar();
  expect(selected()).toBe("on land Emerson owned.");
  await dom.user.click(dom.screen.getByRole("button", { name: "Underline" }));
  expect(marked[0]![0]).toMatchObject({ messageId: "a2", anchor: { quote: "on land Emerson owned." } });

  // The release never reached the page: the next move with no button down ends the drag.
  await act(async () => {
    pointer("pointerdown", reply, { buttons: 1 });
    dom.window.getSelection()!.setBaseAndExtent(reply, 0, reply, 7);
    pointer("pointermove", dom.screen.getByText("The page beside the chat"), { buttons: 0 });
  });
  await bar();
  expect(selected()).toBe("Thoreau");
});

test("a selection made without a pointer offers its words once it rests, as made", async () => {
  store.set(selectionSettingsAtom, { snapToText: true });
  await show();
  const reply = wordsOf(/Thoreau wanted to front/);
  await act(async () => {
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    dom.window.getSelection()!.setBaseAndExtent(reply, 1, reply, 10);
  });
  noBar();
  await bar();
  expect(selected()).toBe("horeau wa");
});

test("smart selection finishes a drag's words, and stays off when the reader turned it off", async () => {
  await show();
  const reply = wordsOf(/Thoreau wanted to front/);
  const loose = [
    [reply, reply.data.indexOf("essential") + 1],
    [reply, reply.data.indexOf("facts") + 4],
  ] as const;
  await drag(...loose);
  await bar();
  expect(selected()).toBe("ssential fact");

  await act(() => store.set(selectionSettingsAtom, { snapToText: true }));
  await drag(...loose);
  await bar();
  expect(selected()).toBe("essential facts");
  await dom.user.click(dom.screen.getByRole("button", { name: "Reply to this" }));
  expect(quoted).toEqual([{ kind: "quote", text: "essential facts", messageId: "a1" }]);
});

test("a drag's selection the browser reports only after the release is still finished, without a wait", async () => {
  store.set(selectionSettingsAtom, { snapToText: true });
  await show();
  const reply = wordsOf(/Thoreau wanted to front/);
  await act(async () => {
    pointer("pointerdown", reply, { buttons: 1 });
    dom.window
      .getSelection()!
      .setBaseAndExtent(reply, reply.data.indexOf("essential") + 1, reply, reply.data.indexOf("facts") + 4);
    pointer("pointerup", reply);
    dom.window.document.dispatchEvent(new dom.window.Event("selectionchange"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(selected()).toBe("essential facts");
  expect(dom.screen.getByRole("button", { name: "Reply to this" })).toBeDefined();
});

test("the reader's own words, and words of several messages, can be copied but not marked or quoted", async () => {
  await show();
  const own = wordsOf(/Why the woods/);
  await drag([own, 4], [own, 13]);
  await bar();
  expect(dom.screen.getByRole("button", { name: "Copy selection" })).toBeDefined();
  expect(dom.screen.queryByRole("button", { name: "Highlight" })).toBeNull();
  expect(dom.screen.queryByRole("button", { name: "Reply to this" })).toBeNull();

  await drag([wordsOf(/Thoreau wanted to front/), 0], [wordsOf(/Walden Pond was near/), 6]);
  await bar();
  expect(dom.screen.queryByRole("button", { name: "Highlight" })).toBeNull();
  expect(dom.screen.queryByRole("button", { name: "Reply to this" })).toBeNull();
});

test("the menu goes on Escape, on a press elsewhere and with the selection; Escape reaches nothing else", async () => {
  await show();
  const reply = wordsOf(/Thoreau wanted to front/);
  const words = [point(reply, "essential"), point(reply, "essential", true)] as const;
  let escapes = 0;
  dom.window.document.addEventListener("keydown", () => escapes++);
  await drag(...words);
  await bar();
  await dom.user.keyboard("{Escape}");
  noBar();
  expect(escapes).toBe(0);
  await dom.user.keyboard("{Escape}");
  expect(escapes).toBe(1);

  await drag(...words);
  await bar();
  await act(() => pointer("pointerdown", dom.screen.getByText("The page beside the chat")));
  noBar();

  await drag(...words);
  await bar();
  await act(async () => dom.window.getSelection()!.removeAllRanges());
  noBar();
});

test("pressing a mark offers its colors, a reply to its words and its removal", async () => {
  await show(marksOf(new Map([["a2", [markOnPond]]])));
  const press = async () => {
    await dom.user.click(await dom.screen.findByText("Walden Pond"));
    return dom.screen.findByRole("toolbar", { name: "Actions for the mark" });
  };
  expect((await dom.screen.findByText("Walden Pond")).tagName).toBe("MARK");
  await press();
  await dom.user.click(dom.screen.getByRole("button", { name: "Recolor green" }));
  expect(recolored).toEqual(["mark-pond:green"]);
  noBar();
  await press();
  await dom.user.click(dom.screen.getByRole("button", { name: "Reply to this" }));
  expect(quoted).toEqual([{ kind: "quote", text: "Walden Pond", messageId: "a2" }]);
  await press();
  await dom.user.click(dom.screen.getByRole("button", { name: "Remove" }));
  expect(unmarked).toEqual(["mark-pond"]);
  noBar();
});

test("a question shows the words it answers to; pressing them shows them in their reply", async () => {
  await show();
  await dom.user.click(dom.screen.getByRole("button", { name: "the essential facts" }));
  expect(selected()).toBe("the essential facts");
  // They are pointed at, not offered for marking.
  await new Promise((resolve) => setTimeout(resolve, 350));
  noBar();

  // A quoted reply that was deleted leaves only its words.
  await show(
    marksOf(),
    transcript.filter((message) => message.id !== "a1"),
  );
  expect(dom.screen.getByText("the essential facts")).toBeDefined();
  expect(dom.screen.queryByRole("button", { name: "the essential facts" })).toBeNull();
});

test("a mark that arrives after the reply is shown is drawn, one changed is drawn anew, and one removed goes", async () => {
  await show();
  expect((await dom.screen.findByText(/Walden Pond was near Concord/)).tagName).not.toBe("MARK");
  await show(marksOf(new Map([["a2", [markOnPond]]])));
  const drawn = await dom.screen.findByText("Walden Pond");
  expect([drawn.tagName, drawn.dataset.style]).toEqual(["MARK", "highlight"]);
  await show(marksOf(new Map([["a2", [{ ...markOnPond, style: "underline" }]]])));
  expect((await dom.screen.findByText("Walden Pond")).dataset.style).toBe("underline");
  await show();
  expect(dom.screen.queryByText("Walden Pond")).toBeNull();
});
