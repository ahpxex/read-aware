import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, StrictMode } from "react";
import { readingRuntime } from "@/domain/reading-runtime";
import { useReferencePreview } from "@/features/reader/hooks/useReferencePreview";
import { installAppDom, type AppDom } from "./helpers/app-dom";

let app: AppDom;
let state: ReturnType<typeof useReferencePreview>;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  await app.cleanup();
  readingRuntime.closed();
});

function Page() {
  state = useReferencePreview("book");
  return state.footnote ? <p role="note">{state.footnote.text}</p> : null;
}
const open = (bookId: string) =>
  act(async () => {
    const location = { bookId, contentVersion: "v1", cfi: "start" };
    readingRuntime.attach(
      readingRuntime.begin(bookId),
      { navigate: async () => location, step: async () => location },
      location,
    );
  });
const arrives = (text: string, click?: number) =>
  act(async () => state.setFootnote({ anchorRect: null, label: "Note", text }, click));
const shown = () => app.screen.queryByRole("note")?.textContent ?? null;

test("a note is shown for the last reference clicked, and never after its reading ended", async () => {
  await open("book");
  await app.render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
  const first = state.beginFootnote();
  const second = state.beginFootnote();
  await arrives("The second note", second);
  expect(shown()).toBe("The second note");
  // The first click's note took longer to load; the reader has moved on.
  await arrives("The first note", first);
  expect(shown()).toBe("The second note");

  const closed = state.beginFootnote();
  await act(async () => state.closeFootnote());
  expect(shown()).toBeNull();
  await arrives("A note closed before it came", closed);
  expect(shown()).toBeNull();

  const last = state.beginFootnote();
  await arrives("The last note", last);
  await open("book");
  expect(shown()).toBeNull();
  await arrives("From the reading before", last);
  expect(shown()).toBeNull();
});
