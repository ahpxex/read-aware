import { expect, test } from "bun:test";
import { BOOKS_PER_QUESTION, createBookWords } from "./book-words";

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const books = (...ids: string[]) => ids.map((id) => ({ id, signature: "1" }));

/** Labels that say `<id> <what>` of each book, and keep what they were asked. */
function labels(key: string, what: string, revision = 0) {
  const asked: string[][] = [];
  return {
    asked,
    key,
    state: { revision, visible: true, enabled: true },
    provide: async ({ bookIds }: { bookIds: string[] }) => {
      asked.push(bookIds);
      return Object.fromEntries(bookIds.filter((id) => id !== "silent").map((id) => [id, `${id} ${what}`]));
    },
  };
}

test("every plugin's words for a book stand together, in the order the plugins came", async () => {
  const words = createBookWords(() => {});
  words.ask([labels("a", "3 h"), labels("b", "4 stars")], books("dune", "silent"), "en");
  await settled();
  expect([...words.current()]).toEqual([["dune", "dune 3 h · dune 4 stars"]]);
});

test("a book is asked about once, again when it changes, and every book on a new revision or language", async () => {
  const words = createBookWords(() => {});
  const first = labels("a", "old");
  words.ask([first], books("dune", "emma"), "en");
  words.ask([first], books("dune", "emma"), "en");
  words.ask([first], [...books("dune"), { id: "emma", signature: "2" }], "en");
  await settled();
  expect(first.asked).toEqual([["dune", "emma"], ["emma"]]);
  words.ask([first], books("dune", "emma"), "de");
  await settled();
  expect(first.asked.at(-1)).toEqual(["dune", "emma"]);

  const next = labels("a", "new", 1);
  words.ask([next], books("dune", "emma"), "de");
  // The words it had stay until the new ones arrive.
  expect(words.current().get("dune")).toBe("dune old");
  await settled();
  expect(words.current().get("dune")).toBe("dune new");
});

test("an answer to a question that has been asked anew is not shown", async () => {
  const words = createBookWords(() => {});
  const answers: ((words: Record<string, string>) => void)[] = [];
  const slow = {
    key: "a",
    provide: () => new Promise<Record<string, string>>((resolve) => void answers.push(resolve)),
  };
  words.ask([slow], books("dune"), "en");
  words.ask([slow], [{ id: "dune", signature: "2" }], "en");
  await settled();
  answers[1]!({ dune: "second" });
  answers[0]!({ dune: "first" });
  await settled();
  expect(words.current().get("dune")).toBe("second");
});

test("a long shelf is asked about in parts, and labels taken away take their words along", async () => {
  const failures: string[] = [];
  const words = createBookWords((key) => failures.push(key));
  const many = Array.from({ length: BOOKS_PER_QUESTION + 1 }, (_, index) => `b${index}`);
  const mine = labels("a", "x");
  const broken = { key: "broken", provide: () => Promise.reject(new Error("no")) };
  words.ask([mine, broken], books(...many), "en");
  await settled();
  expect(mine.asked.map((part) => part.length)).toEqual([BOOKS_PER_QUESTION, 1]);
  expect(words.current().size).toBe(many.length);
  expect(new Set(failures)).toEqual(new Set(["broken"]));
  words.ask([], [], "en");
  expect(words.current().size).toBe(0);
});
