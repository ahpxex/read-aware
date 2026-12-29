import { expect, test } from "bun:test";
import { BOOK, bookPlaces, sentenceParts, spaceAfter } from "./book-sentence";

const chinese = (title: string) => `《${title}》`;
const more = (count: number) => `${count} more`;

test("a sentence is taken apart at its books, each in the marks of its language", () => {
  expect(sentenceParts(`Read ${BOOK}, 40 min.`, (title) => `“${title}”`)).toEqual([
    { text: "Read " },
    { book: 0, open: "“", close: "”", tightBefore: false, tightAfter: false },
    { text: ", 40 min." },
  ]);
  expect(sentenceParts("Nothing.", chinese)).toEqual([{ text: "Nothing." }]);
});

test("a wide mark gives up its empty half beside another one, and keeps it beside a word", () => {
  expect(sentenceParts(`翻开${BOOK}，读了半小时。`, chinese)[1]).toMatchObject({
    tightBefore: false,
    tightAfter: true,
  });
  const [, first, , second] = sentenceParts(`十二日，${BOOK}、${BOOK}和别的。`, chinese);
  expect(first).toMatchObject({ book: 0, tightBefore: true, tightAfter: true });
  expect(second).toMatchObject({ book: 1, tightBefore: true, tightAfter: false });
});

test("up to four books are named, and of more three and the rest counted", () => {
  expect(bookPlaces(1, more)).toEqual({ places: BOOK, named: 1 });
  expect(bookPlaces(4, more).named).toBe(4);
  const { places, named } = bookPlaces(20, more);
  expect(named).toBe(3);
  expect(places.split(BOOK)).toHaveLength(4);
  expect(places).toEndWith("17 more");
});

test("a space parts sentences, but not after a stop as wide as a letter", () => {
  expect(spaceAfter("Read it.")).toBe(" ");
  expect(spaceAfter("读完了。")).toBe("");
});
