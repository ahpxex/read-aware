import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createStore, Provider } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { menuConfigAtom, questionMenuId } from "@/features/menus";
import { defaultMenuConfig } from "@/features/menus/state/menu-config";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";
import type { ChatAttachment } from "../lib/chat-types";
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

const renderComposer = (accept = true) =>
  app.render(
    <Provider store={store}>
      <ChatComposer
        target={TARGET}
        isStreaming={false}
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
