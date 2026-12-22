import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { Highlight } from "@/features/annotations";
import { ReaderPassageMarks } from "./ReaderPassageMarks";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const highlight = (patch: Partial<Highlight> = {}): Highlight => ({
  id: "h1",
  type: "highlight",
  bookId: "book-1",
  text: "Call me Ishmael.",
  cfiRange: "epubcfi(/6/2!/4/2)",
  chapterHref: null,
  color: "green",
  style: "highlight",
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  ...patch,
});

/** Renders the row and records what it asks for. */
async function show(mark: Highlight | null) {
  const asked: unknown[] = [];
  await app.render(
    <ReaderPassageMarks
      mark={mark}
      defaultColor="blue"
      onMark={(style, color) => asked.push([style, color])}
      onRemove={() => asked.push("remove")}
    />,
  );
  return asked;
}
const button = (name: string) => app.screen.getByRole("button", { name });
const pressed = () =>
  app.screen
    .getAllByRole("button", { pressed: true })
    .map((element) => element.getAttribute("aria-label") ?? "")
    .sort((a, b) => a.localeCompare(b));

test("the row shows the passage's own style and color, whatever the default", async () => {
  await show(highlight());
  expect(pressed()).toEqual(["Highlight", "Recolor green"]);
  await show(highlight({ style: "underline", color: "pink" }));
  expect(pressed()).toEqual(["Recolor pink", "Underline"]);
  // A mark from before marks had styles is a highlight.
  await show(highlight({ style: undefined }));
  expect(pressed()).toEqual(["Highlight", "Recolor green"]);
});

test("an unmarked passage shows nothing chosen, offers no removal, and is marked by either choice", async () => {
  const asked = await show(null);
  expect(app.screen.queryAllByRole("button", { pressed: true })).toEqual([]);
  expect(app.screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  await app.user.click(button("Underline"));
  await app.user.click(button("Recolor pink"));
  expect(asked).toEqual([
    ["underline", "blue"],
    ["highlight", "pink"],
  ]);
});

test("a mark keeps its color when restyled and its style when recolored, and can be removed", async () => {
  const asked = await show(highlight({ style: "underline" }));
  await app.user.click(button("Highlight"));
  await app.user.click(button("Recolor yellow"));
  await app.user.click(app.screen.getByRole("button", { name: /^Remove/ }));
  expect(asked).toEqual([["highlight", "green"], ["underline", "yellow"], "remove"]);
});
