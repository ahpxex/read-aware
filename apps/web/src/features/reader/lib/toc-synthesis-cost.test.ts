/**
 * Reproductions for what opening a book with a large navigation costs.
 *
 * A collected works has one section per file and one navigation entry per
 * section (the fixture used here is 6 696 sections, 6 743 entries). Before the
 * book can open, `ensureUsableToc` asks whether the book's own navigation
 * covers at least half the linear spine, and answering that currently compares
 * every section with every entry, inside one uninterrupted run of microtasks.
 *
 * These are not correctness tests: they pin the cost and the event-loop
 * behavior so a fix has something to move. Every assertion that describes the
 * present shape is marked "after the fix" with what it must become.
 */
import { describe, expect, test } from "bun:test";
import type { TOCItem } from "../../../../foliate-js/src/book";
import { ensureUsableToc, navigationState } from "./toc-synthesis";

type Measured = { idReads: number; yielded: boolean; state: string };

/**
 * A book shaped like an EPUB collection: file-path hrefs, one entry per
 * section in reading order, and a string `splitTOCHref` — which makes the
 * coverage pass fall back to matching section files.
 */
async function measure(count: number): Promise<Measured> {
  let idReads = 0;
  const hrefOf = (index: number) => `text/${String(index).padStart(4, "0")}.xhtml`;
  const sections = Array.from({ length: count }, (_, index) => {
    const id = hrefOf(index);
    const section = {
      id,
      linear: "yes" as const,
      size: 2_000,
      // The coverage pass decides from hrefs alone: nothing may parse a section.
      createDocument: () => {
        throw new Error("the coverage pass must not parse sections");
      },
    };
    // One read per section compared, which is also one `fileOf` per section.
    Object.defineProperty(section, "id", {
      get: () => {
        idReads++;
        return id;
      },
      enumerable: true,
      configurable: true,
    });
    return section;
  });
  const toc: TOCItem[] = sections.map((_, index) => ({ label: `第${index}章`, href: hrefOf(index) }));
  const book = {
    toc,
    sections,
    splitTOCHref: (href: string): [string, string?] => {
      const [path, hash] = href.split("#");
      return [decodeURI(path), hash];
    },
    getSectionHref: (index: number) => hrefOf(index),
  };

  // A timer only runs when the loop reaches a task boundary: if it fires while
  // the pass is still running, the pass handed the event loop back.
  let settled = false;
  let yielded = false;
  const timer = setTimeout(() => {
    if (!settled) yielded = true;
  }, 0);
  try {
    await ensureUsableToc(book, { persisted: null });
  } finally {
    settled = true;
    clearTimeout(timer);
  }
  return { idReads, yielded, state: navigationState(book) };
}

describe("repro: coverage pass over a large navigation", () => {
  test("compares every section with every entry, and never yields to the event loop", async () => {
    const small = await measure(150);
    const large = await measure(300);
    // The pass ran: this navigation covers the whole spine, so it is kept as is.
    expect(small.state).toBe("source");
    expect(large.state).toBe("source");

    // 2x the sections and 2x the entries is 4x the comparisons: the pass walks
    // the spine once per entry instead of resolving each href once.
    // After the fix: ~2x (one lookup per entry), so this becomes `toBeLessThan(3)`.
    expect(large.idReads / small.idReads).toBeGreaterThan(3.5);

    // The whole pass is one run of microtasks: no timer, no frame, no input
    // handler can run until it is over.
    // After the fix: the pass yields between chunks, so this becomes `toBe(true)`.
    expect(large.yielded).toBe(false);
  });

  test("a kept navigation means no section is parsed for the coverage answer", async () => {
    // `measure` throws from `createDocument`, so reaching here at all is the
    // assertion: the pass is href-only, and its cost is entirely in the
    // repeated section scan rather than in reading the book.
    expect((await measure(64)).state).toBe("source");
  });
});
