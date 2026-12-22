/**
 * A passage asked about stays in the composer: what the reader asks next
 * follows up on it, until they remove it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createStore, Provider } from "jotai";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { initI18n } from "@/i18n";
import type { ChatAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import { composerDraftKey, EMPTY_COMPOSER_DRAFT } from "../lib/composer-draft";
import { composerDraftsAtom } from "../state/composer-drafts";
import { ChatComposer } from "./ChatComposer";

const TARGET = { kind: "book", id: "walden" } as const;
const PASSAGE: ChatSelectionAttachment = {
  kind: "selection",
  text: "I went to the woods because I wished to live deliberately.",
  cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:58)",
  chapterHref: "where-i-lived.xhtml",
};

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

test("the passage stays after sending; a follow-up needs words and carries the passage again", async () => {
  const store = createStore();
  store.set(composerDraftsAtom, new Map([[composerDraftKey(TARGET), { ...EMPTY_COMPOSER_DRAFT, passage: PASSAGE }]]));
  const sent: [string, ChatAttachment[]][] = [];
  await dom.render(
    <Provider store={store}>
      <ToastProvider>
        <ChatComposer
          target={TARGET}
          isStreaming={false}
          onSend={(text, attachments) => {
            sent.push([text, attachments]);
          }}
          onStop={() => {}}
        />
      </ToastProvider>
    </Provider>,
  );
  const field = dom.screen.getByRole("textbox", { name: "Message" });
  const send = dom.screen.getByRole("button", { name: "Send" });

  // The passage alone is a question.
  expect(send.hasAttribute("disabled")).toBe(false);
  await dom.user.click(send);
  expect(sent).toEqual([["", [PASSAGE]]]);

  // It stays, asked: the composer now invites a follow-up, which needs words.
  expect(dom.screen.getByText(PASSAGE.text)).toBeDefined();
  expect(field.getAttribute("placeholder")).toBe("Follow up on this passage…");
  expect(send.hasAttribute("disabled")).toBe(true);

  await dom.user.type(field, "Why deliberately?{Enter}");
  expect(sent[1]).toEqual(["Why deliberately?", [PASSAGE]]);
  expect((field as HTMLTextAreaElement).value).toBe("");
  expect(dom.screen.getByText(PASSAGE.text)).toBeDefined();

  // Removing it ends the thread: the next question is about the book.
  await dom.user.click(dom.screen.getByRole("button", { name: "Remove passage" }));
  expect(dom.screen.queryByText(PASSAGE.text)).toBeNull();
  await dom.user.type(field, "Who was Thoreau?{Enter}");
  expect(sent[2]).toEqual(["Who was Thoreau?", []]);
  expect(store.get(composerDraftsAtom).size).toBe(0);
});

test("words of a reply go with the one message, after its passage, and can be taken back", async () => {
  const store = createStore();
  const quote = { kind: "quote", text: "a threshold", messageId: "a1" } as const;
  const drafted = { ...EMPTY_COMPOSER_DRAFT, passage: PASSAGE, passageAsked: true, quote };
  store.set(composerDraftsAtom, new Map([[composerDraftKey(TARGET), drafted]]));
  const sent: [string, ChatAttachment[]][] = [];
  await dom.render(
    <Provider store={store}>
      <ToastProvider>
        <ChatComposer
          target={TARGET}
          isStreaming={false}
          onSend={(text, attachments) => {
            sent.push([text, attachments]);
          }}
          onStop={() => {}}
        />
      </ToastProvider>
    </Provider>,
  );
  const field = dom.screen.getByRole("textbox", { name: "Message" });
  expect(field.getAttribute("placeholder")).toBe("Reply to these words…");
  await dom.user.type(field, "Between what?{Enter}");
  expect(sent).toEqual([["Between what?", [PASSAGE, quote]]]);
  expect(dom.screen.queryByText(quote.text)).toBeNull();
  expect(dom.screen.getByText(PASSAGE.text)).toBeDefined();

  await act(() => store.set(composerDraftsAtom, new Map([[composerDraftKey(TARGET), drafted]])));
  await dom.user.click(dom.screen.getByRole("button", { name: "Remove quote" }));
  expect(dom.screen.queryByText(quote.text)).toBeNull();
  expect(dom.screen.getByText(PASSAGE.text)).toBeDefined();
});
