import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "../../../i18n";
import { ChatComposer } from "./ChatComposer";

// The composer's Enter policy flipped twice in one day and then sent half-typed
// IME input; this pins it on the rendered textarea, composition events included.
test("Enter sends; Shift+Enter and an IME's confirming Enter leave the draft in place", async () => {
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
  const sent: string[] = [];
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(
        <ToastProvider>
          <ChatComposer
            isStreaming={false}
            pendingAttachment={null}
            onRemoveAttachment={() => {}}
            onSend={(text) => {
              sent.push(text);
            }}
            onStop={() => {}}
          />
        </ToastProvider>,
      );
    });
    const textarea = dom.window.document.querySelector("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
    const type = (value: string) =>
      act(async () => {
        setValue.call(textarea, value);
        textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    // Returns whether the composer took the key (a newline would otherwise go in).
    const press = async (init: { shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) => {
      const event = new dom.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        shiftKey: init.shiftKey ?? false,
        isComposing: init.isComposing ?? false,
      });
      Object.defineProperty(event, "keyCode", { value: init.keyCode ?? 13 });
      await act(async () => {
        textarea.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    const composition = (type: "compositionstart" | "compositionend") =>
      act(async () => {
        textarea.dispatchEvent(new dom.window.CompositionEvent(type, { bubbles: true, data: "你好" }));
      });

    await type("first line");
    expect(await press({ shiftKey: true })).toBe(false);
    expect(sent).toEqual([]);

    expect(await press({ isComposing: true })).toBe(false);
    expect(await press({ keyCode: 229 })).toBe(false);
    await composition("compositionstart");
    expect(await press()).toBe(false);
    expect(sent).toEqual([]);
    expect(textarea.value).toBe("first line");
    await composition("compositionend");

    expect(await press()).toBe(true);
    expect(sent).toEqual(["first line"]);
    expect(textarea.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
