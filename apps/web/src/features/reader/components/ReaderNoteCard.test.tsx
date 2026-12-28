/** Where a passage's note card shows, and the presses that save and close it. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { Note, Observed } from "@/features/annotations";
import { watchScreenKeyboard } from "@/platform/screen-keyboard";
import { ReaderNoteCard } from "./ReaderNoteCard";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const note: Observed<Note> = {
  id: "n1",
  bookId: "b1",
  type: "note",
  cfiRange: "epubcfi(/6/4!/4/2)",
  chapterHref: "one.xhtml",
  text: "The hollow road",
  content: "Compare with the first chapter",
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  revision: `ann1:${"0".repeat(63)}1`,
};
async function show(props: Partial<Parameters<typeof ReaderNoteCard>[0]> = {}) {
  const asked: unknown[] = [];
  await app.render(
    <>
      <button type="button">The page</button>
      <ReaderNoteCard
        open
        phone={false}
        anchorRect={null}
        target={{ text: "The hollow road", cfiRange: note.cfiRange, chapterHref: note.chapterHref }}
        onOpenChat={() => asked.push("chat")}
        notes={[note]}
        editingId={null}
        text="A draft"
        onTextChange={() => {}}
        onEdit={(edited) => asked.push(["edit", edited?.id ?? null])}
        onDelete={(deleted) => asked.push(["delete", deleted.id])}
        onDone={() => asked.push("done")}
        doneShortcut={["⌘", "↩"]}
        marks={{
          mark: null,
          onMark: (change) => asked.push(change),
          onRemove: () => asked.push("unmark"),
        }}
        {...props}
      />
    </>,
  );
  return asked;
}
const card = () => app.screen.getByRole("group", { name: "Notes on this passage" });

test("a press beside the card saves and closes it; one inside it does not", async () => {
  const asked = await show();
  await app.user.click(app.screen.getByRole("textbox", { name: "Your note" }));
  await app.user.click(app.within(card()).getByText("Compare with the first chapter"));
  expect(asked).toEqual([]);
  await app.user.click(app.screen.getByRole("button", { name: "The page" }));
  expect(asked).toEqual(["done"]);
});

test("a closed card is gone, and presses on the page are the page's again", async () => {
  const asked = await show({ open: false });
  expect(app.screen.queryByRole("group", { name: "Notes on this passage" }) === null).toBe(true);
  await app.user.click(app.screen.getByRole("button", { name: "The page" }));
  expect(asked).toEqual([]);
});

test("the card marks the passage above its notes, where the passage can be marked", async () => {
  const asked = await show();
  await app.user.click(app.screen.getByRole("button", { name: "Underline" }));
  expect(asked).toEqual([{ style: "underline" }]);
  await show({ marks: null });
  expect(app.screen.queryByRole("button", { name: "Underline" }) === null).toBe(true);
});

test("Escape closes the card from the passage's colors as from its field", async () => {
  const asked = await show();
  await app.user.click(app.screen.getByRole("button", { name: "Recolor green" }));
  await app.user.keyboard("{Escape}");
  expect(asked).toEqual([{ color: "green" }, "done"]);
});

test("on a phone the card is a sheet that quotes the passage it covers", async () => {
  const asked = await show({ phone: true });
  const sheet = app.screen.getByRole("dialog", { name: "Notes on this passage" });
  expect(app.within(sheet).getByText(/The hollow road/)).toBeDefined();
  // The sheet covers the page: only its own ways out close it.
  await app.user.click(app.screen.getByRole("button", { name: "The page" }));
  expect(asked).toEqual([]);
  await app.user.click(app.within(sheet).getByRole("button", { name: "Done" }));
  expect(asked).toEqual(["done"]);
});

test("beside the passage the card quotes it only while a tablet's keyboard is up", async () => {
  Object.defineProperty(app.window.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15",
  });
  const resize = (height: number) =>
    act(async () => {
      Object.defineProperty(app.window, "innerHeight", { configurable: true, value: height });
      app.window.dispatchEvent(new app.window.Event("resize"));
    });
  await resize(1376);
  const stop = watchScreenKeyboard();
  try {
    await show();
    expect(app.within(card()).queryByText(/The hollow road/) === null).toBe(true);
    await resize(900);
    expect(app.within(card()).getByText(/The hollow road/)).toBeDefined();
    await resize(1376);
    expect(app.within(card()).queryByText(/The hollow road/) === null).toBe(true);
  } finally {
    stop();
  }
});
