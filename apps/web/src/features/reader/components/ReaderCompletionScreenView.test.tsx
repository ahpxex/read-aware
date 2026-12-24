/** The last page of a book: what it says, and which taps on it are the page's. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import type { Highlight, Note } from "@/features/annotations";
import { IpcError } from "@/platform/ipc";
import { ReaderCompletionScreenView } from "./ReaderCompletionScreenView";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  getDefaultStore().set(askAiRequestAtom, null);
});
afterEach(async () => {
  getDefaultStore().set(askAiRequestAtom, null);
  await app.cleanup();
});

const dates = { createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" };
const highlight: Highlight = {
  id: "h1",
  bookId: "dune",
  type: "highlight",
  color: "yellow",
  cfiRange: "epubcfi(/6/4!/4/2)",
  chapterHref: "one.xhtml",
  text: "Fear is the mind-killer.",
  ...dates,
};
const note: Note = {
  id: "n1",
  bookId: "dune",
  type: "note",
  cfiRange: null,
  chapterHref: "one.xhtml",
  text: "The spice must flow.",
  content: "Who says this first?",
  ...dates,
};
async function show(props: Partial<Parameters<typeof ReaderCompletionScreenView>[0]> = {}) {
  const asked: unknown[] = [];
  await app.render(
    <ReaderCompletionScreenView
      book={{ ...libraryBookRow("dune", { title: "Dune", author: "Frank Herbert" }), coverUrl: null }}
      marks={[highlight, note]}
      theme="light"
      visible
      shellVisible={false}
      finished={false}
      onToggleFinished={() => asked.push("finished")}
      onRevisit={(cfi) => asked.push(["revisit", cfi])}
      onCloseReader={() => asked.push("shelf")}
      onTapPage={() => asked.push("tap")}
      lookBackAsked={false}
      onLookBackAsked={() => asked.push("asked")}
      onDismiss={() => asked.push("dismiss")}
      {...props}
    />,
  );
  return asked;
}
const button = (name: string | RegExp) => app.screen.getByRole("button", { name });

test("a tap on the page shows the controls; selecting words on it does not", async () => {
  const asked = await show();
  const title = app.screen.getByText("Dune");
  await app.user.click(title);
  expect(asked).toEqual(["tap"]);

  const selection = app.window.getSelection()!;
  const select = (length: number) =>
    act(async () => selection.setBaseAndExtent(title.firstChild!, 0, title.firstChild!, length));
  const click = () =>
    act(async () => title.dispatchEvent(new app.window.MouseEvent("click", { bubbles: true, detail: 1 })));
  await select(4);
  await click();
  expect(asked).toEqual(["tap"]);
  // A caret left behind selects nothing.
  await select(0);
  await click();
  expect(asked).toEqual(["tap", "tap"]);
  // The second click of a double click chooses a word; only the first is a tap.
  await app.user.dblClick(title);
  expect(asked).toEqual(["tap", "tap", "tap"]);
});

test("the page's own buttons do their job without the page taking the tap", async () => {
  const asked = await show();
  await app.user.click(button("Mark as finished"));
  await app.user.click(button("Back to the book"));
  await app.user.click(button("Back to shelf"));
  await app.user.click(button(/Fear is the mind-killer/));
  expect(asked).toEqual(["finished", "dismiss", "shelf", ["revisit", "epubcfi(/6/4!/4/2)"]]);
  // A mark that has lost its place cannot be gone to, but still shows, note and all.
  const lost = button(/The spice must flow/) as HTMLButtonElement;
  expect(lost.disabled).toBe(true);
  expect(lost.textContent).toContain("Who says this first?");
  expect(app.screen.getByRole("heading", { name: "Your marks (2)" })).toBeDefined();
});

test("a finished book says so, and without a shelf behind it there is no way back to one", async () => {
  await show({ finished: true, onCloseReader: undefined, marks: [] });
  expect(button("Finished")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Back to shelf" }) === null).toBe(true);
  expect(app.screen.queryByRole("heading", { name: /Your marks/ }) === null).toBe(true);
});

test("marks that could not be read say so, with a retry only where trying again can help", async () => {
  const asked: string[] = [];
  const failure = (code: string, retryable: boolean) =>
    new IpcError(code, "database is locked", "annotations_list", { retryable });
  await show({
    marks: null,
    marksFailed: true,
    marksError: failure("db/locked", true),
    onRetryMarks: () => asked.push("retry"),
  });
  expect(app.screen.getByRole("alert").textContent).toContain(
    "ReadAware is busy with your library. Try again in a moment.",
  );
  await app.user.click(button("Try again"));
  expect(asked).toEqual(["retry"]);
  await show({ marks: null, marksFailed: true, marksError: failure("db/error", false), onRetryMarks: () => {} });
  expect(app.screen.getByRole("alert")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" }) === null).toBe(true);
});

test("looking back asks about the book once, and then shows the answer already given", async () => {
  const asked = await show();
  const request = () => getDefaultStore().get(askAiRequestAtom);
  await app.user.click(button("Look back on this book"));
  expect(asked).toEqual(["asked"]);
  expect(request()).toMatchObject({ bookId: "dune", prompt: expect.stringContaining("Dune") });
  const first = request()!.id;

  const again = await show({ lookBackAsked: true });
  await app.user.click(button("Look back on this book"));
  expect(again).toEqual([]);
  expect(request()!.id).not.toBe(first);
  expect(request()).toMatchObject({ bookId: "dune" });
  expect(request()).not.toHaveProperty("prompt");
});
