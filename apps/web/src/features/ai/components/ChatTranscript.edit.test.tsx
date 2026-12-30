import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "@/i18n";
import type { ChatMessage } from "../lib/chat-types";
import { ChatTranscript } from "./ChatTranscript";

const at = "2026-12-21T09:00:00.000Z";
const transcript: ChatMessage[] = [
  { id: "u1", role: "user", content: "Who wrote it?", createdAt: at },
  { id: "a1", role: "assistant", content: "Martin Fowler.", createdAt: at },
  { id: "u2", role: "user", content: "When was it published?", createdAt: at },
  { id: "a2", role: "assistant", content: "In 1999.", createdAt: at },
];

// Only the last question can be edited (the transcript is linear: editing an
// earlier one would silently drop the exchanges after it). Editing opens the
// question in place; Enter sends the new text, Escape puts the question back.
test("the last question opens for editing in place and sends its new text", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  await initI18n("en");
  const edits: [string, string][] = [];
  const root = createRoot(dom.window.document.getElementById("root")!);
  const doc = dom.window.document;
  const render = (isStreaming: boolean) =>
    act(async () => {
      root.render(
        <ToastProvider>
          <ChatTranscript
            messages={transcript}
            isLoading={false}
            isStreaming={isStreaming}
            streamingParts={[]}
            streamingId={null}
            status={null}
            onRetry={() => {}}
            onEdit={(id, text) => {
              edits.push([id, text]);
              return true;
            }}
          />
        </ToastProvider>,
      );
    });
  const editButtons = () => [...doc.querySelectorAll<HTMLButtonElement>("button[aria-label='Edit message']")];
  const editor = () => doc.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit your message']");
  const key = (target: Element, init: KeyboardEventInit) =>
    act(async () => {
      target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });
  try {
    await render(false);
    // One edit action, on the last question.
    expect(editButtons()).toHaveLength(1);
    expect(editButtons()[0]!.closest(".group\\/message")!.textContent).toContain("When was it published?");

    // Escape puts the question back as it was, sending nothing.
    await act(async () => editButtons()[0]!.click());
    expect(editor()!.value).toBe("When was it published?");
    await key(editor()!, { key: "Escape" });
    expect(editor()).toBeNull();
    expect(doc.body.textContent).toContain("When was it published?");
    expect(edits).toEqual([]);

    // Enter sends the edited text for that question.
    await act(async () => editButtons()[0]!.click());
    const field = editor()!;
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(field, "Which edition came first?");
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await key(field, { key: "Enter" });
    expect(edits).toEqual([["u2", "Which edition came first?"]]);
    expect(editor()).toBeNull();

    // An open editor closes once a reply starts streaming, and no edit is
    // offered until it settles.
    await act(async () => editButtons()[0]!.click());
    expect(editor()).not.toBeNull();
    await render(true);
    expect(editor()).toBeNull();
    expect(editButtons()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
