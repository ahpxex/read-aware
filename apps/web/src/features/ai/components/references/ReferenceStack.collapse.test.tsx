/** How many cards a reply shows at once: a long stack folds, a fold never hides a single card. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore, Provider } from "jotai";
import { initI18n } from "@/i18n";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { libraryBooksAtom, libraryReadyAtom } from "@/features/library/state/library-store";
import type { LibraryBook } from "@/features/library/lib/library-types";
import type { ChatReference } from "@/features/ai/lib/chat-types";
import { openBookRequestAtom } from "@/features/ai/state/chat-intent";
import { ReferenceStack } from "./ReferenceStack";

let dom: TestDom;
let store: ReturnType<typeof createStore>;
beforeEach(async () => {
  dom = installDom();
  store = createStore();
  store.set(libraryReadyAtom, true);
  await initI18n("en");
});
afterEach(() => dom.cleanup());

const show = (reference: ChatReference) =>
  dom.render(
    <Provider store={store}>
      <ReferenceStack part={{ type: "reference", id: "present", reference }} />
    </Provider>,
  );
const names = (count: number) => Array.from({ length: count }, (_, index) => `Item ${index + 1}`);
const books = (count: number): ChatReference => ({
  kind: "books",
  books: names(count).map((title) => ({ bookId: title, title })),
});
const words = (count: number): ChatReference => ({
  kind: "words",
  words: names(count).map((term) => ({
    term,
    language: "English",
    source: "lookup",
    entry: { headword: term, senses: [{ partOfSpeech: "noun", definition: `What ${term} means`, examples: [] }] },
  })),
});
/** The cards on screen, in order. A card's title is its own text. */
const shown = () => dom.screen.queryAllByText(/^Item \d+$/).map((card) => card.textContent);

for (const [kind, stack] of [
  ["books", books],
  ["words", words],
] as const) {
  test(`up to four ${kind} show in full, with nothing to unfold`, async () => {
    for (const count of [1, 3, 4]) {
      await show(stack(count));
      expect(shown()).toEqual(names(count));
      expect(dom.screen.queryByRole("button")).toBeNull();
    }
  });

  test(`five ${kind} fold to the first three, and unfold and fold again`, async () => {
    await show(stack(5));
    expect(shown()).toEqual(names(3));
    await dom.user.click(dom.screen.getByRole("button", { name: "Show all 5" }));
    expect(shown()).toEqual(names(5));
    await dom.user.click(dom.screen.getByRole("button", { name: "Show fewer" }));
    expect(shown()).toEqual(names(3));
  });
}

test("a book card opens its book, and shows progress only once there is some", async () => {
  const book = (id: string, progressPercent: number) =>
    ({ id, title: id, author: "", format: "epub", coverUrl: null, progressPercent }) as LibraryBook;
  store.set(libraryBooksAtom, [book("Item 1", 0), book("Item 2", 1)]);
  await show(books(2));
  expect(dom.screen.queryByText("0%")).toBeNull();
  expect(dom.screen.getByText("1%")).toBeDefined();
  await dom.user.click(dom.screen.getByRole("button", { name: "Open Item 2" }));
  expect(store.get(openBookRequestAtom)).toMatchObject({ bookId: "Item 2" });
});

test("a word's senses are numbered when it has several", async () => {
  const sense = (definition: string) => ({ partOfSpeech: "", definition, examples: [] });
  const word = (term: string, senses: ReturnType<typeof sense>[]): ChatReference => ({
    kind: "words",
    words: [{ term, language: "English", source: "lookup", entry: { headword: term, senses } }],
  });
  await show(word("pond", [sense("A small lake")]));
  expect(dom.screen.getByText("A small lake").textContent).toBe("A small lake");
  await show(word("bank", [sense("A river's edge"), sense("A place for money")]));
  expect(dom.screen.getByText(/A river's edge/).textContent).toBe("1\u2002A river's edge");
  expect(dom.screen.getByText(/A place for money/).textContent).toBe("2\u2002A place for money");
});
