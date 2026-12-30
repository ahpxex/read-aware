import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@read-aware/ui";
import { initI18n } from "@/i18n";
import { localKV } from "@/platform/local-store";
import * as savedQuestions from "@/domain/saved-questions";
import { ReadingSessionController } from "@/domain/reading-session-controller";
import { readingRuntime } from "@/domain/reading-runtime";
import { readerPanels } from "@/services/reader-panels";
import { useReadingAiSurface } from "./useReadingAiSurface";
import { useReadingAiControls } from "./useReadingAiControls";
import { ReaderSelectionMenu } from "@/features/reader/components/ReaderSelectionMenu";
import { CommandPalette } from "@/features/command/components/CommandPalette";
import type { BookConversation } from "./useBookConversation";

if (process.env.READING_AI_SURFACES_CASE === "1") {
  test("selection overflow and palette offer the four actions, and the mounted chat receives the actual captured turn once", async () => {
    const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
    const globals = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      localStorage: dom.window.localStorage,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      getComputedStyle: dom.window.getComputedStyle,
      requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
      cancelAnimationFrame: clearTimeout,
      ResizeObserver: class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals))
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    dom.window.HTMLElement.prototype.scrollIntoView = () => {};
    Object.defineProperty(dom.window, "matchMedia", {
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    const session = new ReadingSessionController(() => {}).snapshot();
    Object.assign(session, {
      status: "ready",
      sessionId: "session",
      bookId: "book",
      location: { bookId: "book", contentVersion: "v1", href: "chapter.xhtml" },
      selection: { id: "selection", text: "Selected text", textLength: 13, range: null },
    });
    const questions = [
      { id: "q1", name: "Quiz me", label: "Quiz me", text: "Ask me three questions about this.", createdAt: "" },
    ];
    const spies = [
      spyOn(savedQuestions, "getSavedQuestions").mockReturnValue(questions),
      spyOn(localKV, "setItem").mockImplementation(() => {}),
      spyOn(readingRuntime, "snapshot").mockReturnValue(session),
      spyOn(readingRuntime, "observe").mockImplementation((handler) => {
        handler(session);
        return () => {};
      }),
      spyOn(readerPanels, "setPanel").mockResolvedValue({ status: "completed" } as never),
    ];
    const calls: unknown[] = [],
      chat: Pick<BookConversation, "send" | "isLoading" | "isStreaming"> = {
        isLoading: false,
        isStreaming: false,
        send: (...args) => {
          calls.push(args);
          return true;
        },
      };
    let menuId: string | null = "selection",
      controls!: ReturnType<typeof useReadingAiControls>;
    function Harness() {
      useReadingAiSurface("book", chat);
      controls = useReadingAiControls(true, menuId);
      return (
        <>
          <ReaderSelectionMenu
            selection={{
              text: "Selected text",
              cfiRange: null,
              captured: menuId ? { ...session.selection!, id: menuId } : undefined,
              anchorRect: { left: 0, top: 0, width: 30, height: 20 },
            }}
            onCopy={() => {}}
          />
          <CommandPalette
            isOpen
            onClose={() => {}}
            ctx={{
              activeTopNav: "shelf",
              destinations: [],
              readingBookId: "book",
              shelfView: { layout: "grid", group: "none", sort: "recent" },
              books: [],
              collections: [],
              importBook: () => {},
              importFolder: () => {},
            }}
          />
        </>
      );
    }
    const root = createRoot(dom.window.document.getElementById("root")!);
    const labels = ["Explain selection", "Define term", "Translate", "Summarize chapter"];
    try {
      await initI18n("en");
      await act(async () => {
        root.render(
          <ToastProvider>
            <Harness />
          </ToastProvider>,
        );
      });
      const more = dom.window.document.querySelector('button[aria-label="More"]') as HTMLButtonElement;
      expect(more).toBeTruthy();
      await act(async () => {
        more.click();
      });
      // Each action is offered twice: a menu button and a palette option.
      const offers = (label: string | undefined) =>
        [...dom.window.document.querySelectorAll('button, [role="option"]')].filter(
          (offer) => offer.textContent === label,
        );
      for (const label of labels) expect(offers(label).length).toBe(2);
      await act(async () => {
        const action = [...dom.window.document.querySelectorAll("button")].find(
          (button) => button.textContent === labels[0],
        )!;
        expect(action.disabled).toBe(false);
        action.click();
        await Bun.sleep(1);
      });
      expect(calls).toEqual([
        [
          expect.stringContaining("Explain"),
          [{ kind: "selection", text: "Selected text", cfiRange: null, chapterHref: "chapter.xhtml" }],
        ],
      ]);
      await act(async () => {
        root.render(
          <ToastProvider>
            <Harness />
          </ToastProvider>,
        );
      });
      expect(calls).toHaveLength(1);
      // The reader's own question is offered beside them.
      // (The menu closed behind the action before it.)
      await act(async () => {
        more.click();
      });
      expect(offers("Quiz me")).toHaveLength(2);
      await act(async () => {
        (offers("Quiz me").find((offer) => offer.tagName === "BUTTON") as HTMLButtonElement).click();
        await Bun.sleep(1);
      });
      expect(calls.splice(1)).toEqual([
        [
          "Ask me three questions about this.",
          [{ kind: "selection", text: "Selected text", cfiRange: null, chapterHref: "chapter.xhtml" }],
        ],
      ]);
      for (const id of ["retired-selection", null]) {
        menuId = id;
        await act(async () => {
          root.render(
            <ToastProvider>
              <Harness />
            </ToastProvider>,
          );
        });
        expect(controls.disabled("explainSelection")).toBe(true);
        await expect(controls.run("explainSelection")).rejects.toMatchObject({ code: "reader/superseded" });
        expect(calls).toHaveLength(1);
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const spy of spies) spy.mockRestore();
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });
} else {
  test("isolated reading AI surface contracts", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, READING_AI_SURFACES_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("1 pass");
  });
}
