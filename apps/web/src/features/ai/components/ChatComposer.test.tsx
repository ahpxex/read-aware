import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createStore, getDefaultStore, Provider } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { menuConfigAtom, questionMenuId } from "@/features/menus";
import { defaultMenuConfig } from "@/features/menus/state/menu-config";
import { contributionKey, type RegisteredComposerAction } from "@/features/plugins/lib/plugin-types";
import { registerComposerActionContribution } from "@/features/plugins/state/contributions";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";
import type { ChatAttachment, ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import { composerDraftKey, type ComposerTarget, EMPTY_COMPOSER_DRAFT } from "../lib/composer-draft";
import { composerDraftsAtom } from "../state/composer-drafts";
import { ChatComposer } from "./ChatComposer";

const TARGET = { kind: "global", id: "thread" } as const;
const QUIZ = `${SAVED_QUESTION_PREFIX}quiz`;
const WHY = `${SAVED_QUESTION_PREFIX}why`;

let app: AppDom;
let store: ReturnType<typeof createStore>;
let sent: [string, ChatAttachment[]][];
beforeEach(async () => {
  app = await installAppDom();
  for (const command of ["set_kv", "set_kv_batch", "delete_kv"]) app.native.answer(command, null);
  store = createStore();
  sent = [];
});
afterEach(async () => {
  await act(() => seedLocalKV({ [QUIZ]: null, [WHY]: null }));
  await app.cleanup();
});

const renderComposer = ({ accept = true, isStreaming = false, target = TARGET as ComposerTarget } = {}) =>
  app.render(
    <Provider store={store}>
      <ChatComposer
        target={target}
        isStreaming={isStreaming}
        onSend={(text, attachments) => {
          if (accept) sent.push([text, attachments]);
          return accept;
        }}
        onStop={() => {}}
      />
    </Provider>,
  );
const field = () => app.screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => app.screen.getByRole("button", { name });
const twoQuestions = () =>
  seedLocalKV({
    [QUIZ]: JSON.stringify({ name: "Quiz me", text: "Ask me three questions.", createdAt: "2026-12-01T00:00:00.000Z" }),
    [WHY]: JSON.stringify({ name: "", text: "Why does this matter?", createdAt: "2026-12-02T00:00:00.000Z" }),
  });

// The composer's Enter policy flipped twice in one day and then sent half-typed
// IME input; this pins it on the rendered textarea, composition events included.
test("Enter sends; Shift+Enter and an IME's confirming Enter leave the draft in place", async () => {
  await renderComposer();
  const window = app.window;
  // Returns whether the composer took the key (a newline would otherwise go in).
  const press = async (init: { shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) => {
    const event = new window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      shiftKey: init.shiftKey ?? false,
      isComposing: init.isComposing ?? false,
    });
    Object.defineProperty(event, "keyCode", { value: init.keyCode ?? 13 });
    await act(async () => {
      field().dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  const composition = (type: "compositionstart" | "compositionend") =>
    act(async () => {
      field().dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data: "你好" }));
    });

  await app.user.type(field(), "first line");
  expect(await press({ shiftKey: true })).toBe(false);
  expect(sent).toEqual([]);

  expect(await press({ isComposing: true })).toBe(false);
  expect(await press({ keyCode: 229 })).toBe(false);
  await composition("compositionstart");
  expect(await press()).toBe(false);
  expect(sent).toEqual([]);
  expect(field().value).toBe("first line");
  await composition("compositionend");

  expect(await press()).toBe(true);
  expect(sent).toEqual([["first line", []]]);
  expect(field().value).toBe("");
});

test("before there is a question, the + holds the image and leads to where questions are written", async () => {
  await renderComposer();
  await app.user.click(button("Add"));
  expect(button("Attach image")).toBeDefined();
  expect(button("Saved questions…")).toBeDefined();
});

test("a question behind the + is sent as it is pressed, and what was being typed stays", async () => {
  await twoQuestions();
  await renderComposer();
  await app.user.type(field(), "Half a thought");
  await app.user.click(button("Add"));
  // One without a name is called by its words; the way to change them comes last.
  for (const name of ["Attach image", "Why does this matter?", "Saved questions…"]) expect(button(name)).toBeDefined();
  await app.user.click(button("Quiz me"));
  expect(sent).toEqual([["Ask me three questions.", []]]);
  expect(field().value).toBe("Half a thought");
  expect(app.document.activeElement).toBe(field());
});

test("what the reader put beside the field is a button there, and the rest is behind the +", async () => {
  await twoQuestions();
  const quiz = questionMenuId({ id: "quiz" });
  store.set(menuConfigAtom, {
    ...defaultMenuConfig(),
    agentComposer: { visible: [quiz], overflow: ["core:image", questionMenuId({ id: "why" })] },
  });
  await renderComposer();
  expect(button("Add")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Attach image" })).toBeNull();
  expect(app.screen.queryByRole("button", { name: "Why does this matter?" })).toBeNull();
  await app.user.click(button("Quiz me"));
  expect(sent).toEqual([["Ask me three questions.", []]]);
});

test("a question goes with the passage and the quote on the plate; the quote is of that message, the passage stays", async () => {
  await twoQuestions();
  const passage: ChatSelectionAttachment = {
    kind: "selection",
    text: "the dilemma",
    cfiRange: "epubcfi(/6/8!/4/2)",
    chapterHref: "c.xhtml",
  };
  const quote: ChatQuoteAttachment = { kind: "quote", text: "small steps", messageId: "a1" };
  store.set(composerDraftsAtom, new Map([[composerDraftKey(TARGET), { ...EMPTY_COMPOSER_DRAFT, passage, quote }]]));
  await renderComposer();
  await app.user.click(button("Add"));
  await app.user.click(button("Quiz me"));
  expect(sent).toEqual([["Ask me three questions.", expect.arrayContaining([passage, quote])]]);
  expect(button("Remove passage")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Remove quote" })).toBeNull();
});

test("a question the conversation does not take leaves the plate as it was", async () => {
  await twoQuestions();
  const quote: ChatQuoteAttachment = { kind: "quote", text: "small steps", messageId: "a1" };
  store.set(composerDraftsAtom, new Map([[composerDraftKey(TARGET), { ...EMPTY_COMPOSER_DRAFT, quote }]]));
  await renderComposer({ accept: false });
  await app.user.click(button("Add"));
  await app.user.click(button("Quiz me"));
  expect(button("Remove quote")).toBeDefined();
});

test("while an answer is written nothing can be added or asked, beside the field or behind the +", async () => {
  await twoQuestions();
  store.set(menuConfigAtom, {
    ...defaultMenuConfig(),
    agentComposer: {
      visible: [questionMenuId({ id: "quiz" })],
      overflow: ["core:image", questionMenuId({ id: "why" })],
    },
  });
  await renderComposer({ isStreaming: true });
  await app.user.click(button("Quiz me"));
  await app.user.click(button("Add"));
  await app.user.click(button("Why does this matter?"));
  expect(sent).toEqual([]);
  for (const name of ["Quiz me", "Attach image", "Why does this matter?"])
    expect(button(name).matches(":disabled")).toBe(true);
  // Where questions are written has nothing to do with the answer.
  expect(button("Saved questions…").matches(":disabled")).toBe(false);
});

test("on a phone a question asked leaves the keyboard down, over the answer", async () => {
  Object.defineProperty(app.window.navigator, "userAgent", { configurable: true, value: "Android 16; Mobile" });
  await twoQuestions();
  await renderComposer();
  await app.user.click(button("Add"));
  await app.user.click(button("Quiz me"));
  expect(sent).toEqual([["Ask me three questions.", []]]);
  expect(app.document.activeElement).not.toBe(field());
});

test("what a plugin offers behind the + is told what is typed, and its words wait in the field", async () => {
  const inputs: unknown[] = [];
  const action = {
    key: contributionKey("ideas", "more"),
    pluginId: "ideas",
    pluginName: "Ideas",
    id: "more",
    title: "More ideas",
    run: (input: unknown) => {
      inputs.push(input);
      return { draft: "Who tells this?" };
    },
  } as unknown as RegisteredComposerAction;
  const registration = registerComposerActionContribution(action);
  // Where plugins register.
  store = getDefaultStore();
  try {
    await renderComposer({ isStreaming: true });
    await app.user.type(field(), "Half a thought");
    await app.user.click(button("Add"));
    await app.user.click(button("More ideas"));
    await act(() => Bun.sleep(50));
    expect(field().value).toBe("Half a thought\nWho tells this?");
    expect(inputs).toEqual([{ book: null, text: "Half a thought", passage: null }]);
    expect(sent).toEqual([]);
    expect(app.document.activeElement).toBe(field());
  } finally {
    registration.dispose();
    store.set(composerDraftsAtom, new Map());
  }
});

test("in the chat of a book that cannot be read a plugin is not asked as if it were about no book", async () => {
  let asked = 0;
  const registration = registerComposerActionContribution({
    key: contributionKey("ideas", "more"),
    pluginId: "ideas",
    pluginName: "Ideas",
    id: "more",
    title: "More ideas",
    run: () => {
      asked++;
    },
  } as unknown as RegisteredComposerAction);
  store = getDefaultStore();
  app.native.answer("library_get_book", null);
  try {
    await renderComposer({ target: { kind: "book", id: "gone" } });
    await app.user.click(button("Add"));
    await app.user.click(button("More ideas"));
    await act(() => Bun.sleep(50));
    expect(asked).toBe(0);
    expect(app.native.calls.some((call) => call.command === "library_get_book")).toBe(true);
  } finally {
    registration.dispose();
  }
});
