import { expect, test } from "bun:test";
import { createStatusTexts, statusText } from "./status-texts";

const book = { id: "book", title: "Book" };
const place = (page: number) => ({ fraction: page / 10, page, pages: 10, chapter: null });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

function item(provide: (page: number) => string | null | Promise<string | null>, revision = 0) {
  return {
    key: "plugin:item",
    state: { revision, visible: true, enabled: true },
    provide: async (input: { place: { page: number } }) => provide(input.place.page),
  };
}

function texts() {
  const failures: unknown[] = [];
  const store = createStatusTexts((_, error) => failures.push(error));
  return { ...store, failures, says: (page: number) => statusText(store.current(), "plugin:item", place(page)) };
}

test("a page shows the last words until its own arrive", async () => {
  const status = texts();
  let answer = (_: string) => {};
  status.ask(book, [item((page) => `page ${page}`)], [place(1)], "en");
  expect(status.says(1)).toBeNull();
  await settled();
  expect(status.says(1)).toBe("page 1");

  status.ask(book, [item(() => new Promise((resolve) => (answer = resolve)))], [place(2)], "en");
  await settled();
  expect(status.says(2)).toBe("page 1");
  answer("page 2");
  await settled();
  expect([status.says(1), status.says(2)]).toEqual(["page 1", "page 2"]);
});

test("a page with nothing to say shows nothing, not the last page's words", async () => {
  const status = texts();
  status.ask(book, [item((page) => (page === 1 ? "one" : null))], [place(1), place(2)], "en");
  await settled();
  expect([status.says(1), status.says(2)]).toEqual(["one", null]);
});

test("a new revision or language asks anew, and a late answer to the old question is dropped", async () => {
  const status = texts();
  let late = (_: string) => {};
  status.ask(book, [item(() => new Promise((resolve) => (late = resolve)))], [place(1)], "en");
  await settled();
  status.ask(book, [item(() => "new", 1)], [place(1)], "en");
  late("old");
  await settled();
  expect(status.says(1)).toBe("new");
  status.ask(book, [item(() => "neu", 1)], [place(1)], "de");
  expect(status.says(1)).toBe("new");
  await settled();
  expect(status.says(1)).toBe("neu");
});

test("another book starts with nothing", async () => {
  const status = texts();
  status.ask(book, [item(() => "one")], [place(1)], "en");
  await settled();
  status.ask({ id: "other", title: "Other" }, [item(() => "other")], [place(1)], "en");
  expect(status.says(1)).toBeNull();
  await settled();
  expect(status.says(1)).toBe("other");
});

test("a failure is reported once and shows nothing", async () => {
  const status = texts();
  const broken = item(() => {
    throw new Error("no");
  });
  status.ask(book, [broken], [place(1)], "en");
  await settled();
  status.ask(book, [broken], [place(1)], "en");
  await settled();
  expect(status.failures).toHaveLength(1);
  expect(status.says(1)).toBeNull();
});

test("pages read long ago are forgotten, and asked for again when turned back to", async () => {
  const status = texts();
  const pages: number[] = [];
  const counting = item((page) => (pages.push(page), `page ${page}`));
  for (let page = 0; page < 40; page++) status.ask(book, [counting], [place(page)], "en");
  await settled();
  expect(status.current().answers.size).toBe(32);
  status.ask(book, [counting], [place(39), place(0)], "en");
  await settled();
  expect(pages).toHaveLength(41);
  expect(pages[40]).toBe(0);
});
