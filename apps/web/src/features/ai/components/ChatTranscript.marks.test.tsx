/**
 * Marking words of a reply in the transcript: selecting them offers to mark
 * them, pressing a mark offers to remove it, and a follow-up on the same
 * passage does not repeat its quote.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { initI18n } from "@/i18n";
import type { AnswerSelection } from "../lib/answer-mark-selection";
import type { ChatMessage, ChatSelectionAttachment } from "../lib/chat-types";
import type { AnswerMark } from "../lib/conversation-store";
import { ChatTranscript } from "./ChatTranscript";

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
  { id: "u2", role: "user", content: "Why the woods?", attachments: [passage], createdAt: at },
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
  createdAt: at,
};

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  // jsdom lays nothing out and gives a Range no box; the menu only needs one to sit at.
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 80, 40, 16);
  await initI18n("en");
});
afterEach(() => dom.cleanup());

test("words of a reply can be marked, a mark can be removed, and a follow-up does not repeat its passage", async () => {
  const marked: AnswerSelection[] = [];
  const unmarked: { markId: string; messageId: string }[] = [];
  await dom.render(
    <ToastProvider>
      <ChatTranscript
        messages={transcript}
        isLoading={false}
        isStreaming={false}
        streamingParts={[]}
        status={null}
        marks={new Map([["a2", [markOnPond]]])}
        onMark={(selection) => marked.push(selection)}
        onUnmark={(target) => unmarked.push(target)}
      />
    </ToastProvider>,
  );

  // The second question asks about the same passage: its quote shows once.
  expect(dom.screen.getAllByText(passage.text)).toHaveLength(1);

  // The saved mark is drawn over its words; pressing it offers its removal.
  const pond = await dom.screen.findByText("Walden Pond");
  expect(pond.tagName).toBe("MARK");
  await dom.user.click(pond);
  await dom.user.click(dom.screen.getByRole("button", { name: "Remove highlight" }));
  expect(unmarked).toEqual([{ markId: "mark-pond", messageId: "a2" }]);
  expect(dom.screen.queryByRole("button", { name: "Remove highlight" })).toBeNull();

  // Selecting words of a reply offers to mark them, with the text around them.
  const reply = dom.screen.getByText(/Thoreau wanted to front/);
  const words = reply.firstChild!;
  const start = words.textContent!.indexOf("essential facts");
  await dom.user.pointer([
    { keys: "[MouseLeft>]", target: reply, node: words, offset: start },
    { node: words, offset: start + "essential facts".length },
    { keys: "[/MouseLeft]" },
  ]);
  await dom.user.click(dom.screen.getByRole("button", { name: "Highlight" }));
  expect(marked).toEqual([
    {
      messageId: "a1",
      anchor: {
        quote: "essential facts",
        prefix: "Thoreau wanted to front only the ",
        suffix: " of life.",
        // Counted without whitespace, as the mark is found again.
        start: "Thoreauwantedtofrontonlythe".length,
      },
    },
  ]);
});

test("a mark that arrives after the reply is shown is drawn, and one removed goes", async () => {
  const props = {
    messages: transcript,
    isLoading: false,
    isStreaming: false,
    streamingParts: [],
    status: null,
    onMark: () => {},
    onUnmark: () => {},
  };
  await dom.render(
    <ToastProvider>
      <ChatTranscript {...props} marks={new Map()} />
    </ToastProvider>,
  );
  expect((await dom.screen.findByText(/Walden Pond was near Concord/)).tagName).not.toBe("MARK");
  await dom.render(
    <ToastProvider>
      <ChatTranscript {...props} marks={new Map([["a2", [markOnPond]]])} />
    </ToastProvider>,
  );
  expect((await dom.screen.findByText("Walden Pond")).tagName).toBe("MARK");
  await dom.render(
    <ToastProvider>
      <ChatTranscript {...props} marks={new Map()} />
    </ToastProvider>,
  );
  expect(dom.screen.queryByText("Walden Pond")).toBeNull();
});
