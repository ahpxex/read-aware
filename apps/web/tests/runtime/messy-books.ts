/**
 * Books whose files are not what they should be, read from cover to cover in a
 * real layout engine: whatever is wrong with a book, its pages turn to the last
 * and back to the first, and what it has to read is on one of them.
 *
 * The books are random (`messy-book-arbitrary.ts`), opened through the app's
 * own parser and engine, and walked by `book-walk.ts`. A failure prints its
 * seed and its shrunk book, which goes into `KNOWN_MESSY_BOOKS`. `--cases=`
 * runs longer and `--seed=` runs the same books again.
 */
import { describeMessyBook, eachMess, messyEpub, readableMarks, type MessyReading } from "@tests/helpers/messy-book";
import { messyReading } from "@tests/helpers/messy-book-arbitrary";
import { KNOWN_MESSY_BOOKS } from "@tests/helpers/known-messy-books";
import { runRandomReadings, type RandomRun } from "./random-readings";
import { messageOf, MODES, NARROW, readThrough, WIDE } from "./read-book";

type Result = { name: string; passed: boolean; details?: string };

/** Books read at the same time. A turn is mostly waiting, and one reader waits for no other. */
const READERS = 16;
/** Opens the book as the reader does and turns every page of it. */
const read = ({ book, ...reading }: MessyReading) =>
  readThrough(
    new File([messyEpub(book)], "messy.epub", { type: "application/epub+zip" }),
    reading,
    readableMarks(book),
  );

/** Every kind of mess by itself in every mode, and the books that could not be read before; several at a time. */
export async function runMessyKinds(only: string | null): Promise<Result[]> {
  const kinds = [...eachMess()].flatMap(([name, book]) =>
    MODES.map((mode): [string, MessyReading] => [
      `${name} (${mode})`,
      { book, mode, ...(mode === "paginated-double" ? WIDE : NARROW) },
    ]),
  );
  const wanted = [...kinds, ...Object.entries(KNOWN_MESSY_BOOKS)].filter(([name]) => !only || name.includes(only));
  const next = wanted.values();
  const results: Result[] = [];
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      for (const [name, reading] of next)
        try {
          await read(reading);
          results.push({ name, passed: true });
        } catch (error) {
          const details = `${messageOf(error)}\n${describeMessyBook(reading.book)}`;
          results.push({ name, passed: false, details });
        }
    }),
  );
  return results;
}

export const runMessyBooks = async (run: RandomRun): Promise<Result[]> => [
  await runRandomReadings({
    ...run,
    name: (cases) => `${cases} random messy books are read from cover to cover, and back`,
    readings: messyReading,
    read,
    describe: ({ book }) => describeMessyBook(book),
    readers: READERS,
    usual: 64,
  }),
];
