import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act, useState } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { LibraryBook } from "@/features/library";
import { useReaderStandby } from "./useReaderStandby";

/** The reader as this hook drives it: which book it holds, over time. */
let app: AppDom;
let readied: string[];

const book = (id: string, lastOpenedAt: string): LibraryBook => ({
  ...libraryBookRow(id, { lastOpenedAt }),
  coverUrl: null,
});
const books = [book("book-dune", "2026-12-24T20:00:00.000Z"), book("book-emma", "2026-12-20T20:00:00.000Z")];

function Shelf({ reading = null }: { reading?: string | null }) {
  const [holding, setHolding] = useState<string | null>(null);
  if (reading && holding !== reading) setHolding(reading);
  useReaderStandby({
    enabled: !reading,
    holding,
    books,
    standbyBook: ({ id }) => {
      readied.push(id);
      setHolding(id);
    },
    release: () => setHolding(null),
  });
  return <p>{holding ?? "nothing"}</p>;
}
/** A minute at a time, so that what one timer changes can set the next. */
async function minutes(count: number) {
  for (let minute = 0; minute < count; minute++)
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
}
const held = () => app.screen.getByRole("paragraph").textContent;

beforeEach(async () => {
  readied = [];
  app = await installAppDom();
  jest.useFakeTimers();
  // The timers of the page are the faked ones.
  window.setTimeout = ((task: () => void, ms: number) => setTimeout(task, ms)) as never;
  window.clearTimeout = ((id: never) => clearTimeout(id)) as never;
});
afterEach(async () => {
  jest.useRealTimers();
  await app.cleanup();
});

test("the book read last stands by for some minutes, and then the reader holds nothing", async () => {
  await app.render(<Shelf />);
  await minutes(1);
  expect(held()).toBe("book-dune");
  await minutes(3);
  expect(held()).toBe("book-dune");
  await minutes(2);
  expect(held()).toBe("nothing");
  // Neither is the next one made ready in its place, however long the shelf is left.
  await minutes(60);
  expect(held()).toBe("nothing");
  expect(readied).toEqual(["book-dune"]);
});

test("a book just closed stands by anew after an earlier one was let go", async () => {
  await app.render(<Shelf />);
  await minutes(10);
  expect(held()).toBe("nothing");
  await app.render(<Shelf reading="book-emma" />);
  // However long it is read.
  await minutes(60);
  expect(held()).toBe("book-emma");
  await app.render(<Shelf />);
  await minutes(4);
  expect(held()).toBe("book-emma");
  await minutes(2);
  expect(held()).toBe("nothing");
});
