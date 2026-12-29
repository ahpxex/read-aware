import { expect, test } from "bun:test";
import { createReadingEngineAdapter, waitForReadingPaint } from "./reading-engine-adapter";
import type { FoliateView } from "./foliate-engine";
import { createBookEnd } from "./book-end";
import { adjacentTocEntry, flattenToc } from "./epub-utils";

test("fixed-layout completion waits for its actual render promise", async () => {
  let finish!: () => void;
  const rendered = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const view = { renderer: { waitForCurrentRender: () => rendered } } as unknown as FoliateView;
  let completed = false;
  const pending = waitForReadingPaint(view).then(() => {
    completed = true;
  });
  await Promise.resolve();
  expect(completed).toBe(false);
  finish();
  await pending;
  expect(completed).toBe(true);
});

test("render failure has a stable error code rather than a success receipt", async () => {
  const cause = new Error("raster failed");
  const view = {
    renderer: {
      waitForCurrentRender: async () => {
        throw cause;
      },
    },
  } as unknown as FoliateView;
  await expect(waitForReadingPaint(view)).rejects.toMatchObject({ code: "reader/render-failed", cause });
});

test("reflowable renderers do not require a fixed-layout paint hook", async () => {
  const view = { renderer: {} } as unknown as FoliateView;
  await expect(waitForReadingPaint(view)).resolves.toBeUndefined();
});

function fixture() {
  const calls: unknown[] = [];
  const value = {
    book: { sections: [{}, { linear: "no" }, {}, {}] },
    lastLocation: { section: { current: 0 }, cfi: "section-0", fraction: 0 },
    renderer: { waitForCurrentRender: async () => {} },
    next: async () => {
      calls.push("next");
    },
    prev: async () => {
      calls.push("previous");
    },
    goTo: async (target: unknown) => {
      calls.push(target);
      const index = typeof target === "number" ? target : (target as { fraction: number }).fraction === 0 ? 0 : 3;
      value.lastLocation = { section: { current: index }, cfi: `section-${index}`, fraction: index / 3 };
      return { index };
    },
  };
  return { value, calls, adapter: createReadingEngineAdapter(value as unknown as FoliateView, "book", "v1") };
}

test("source-section steps skip non-linear sections, respect boundaries and reuse renderer positioning", async () => {
  const f = fixture();
  expect((await f.adapter.step("next-section")).cfi).toBe("section-2");
  expect((await f.adapter.step("previous-section")).cfi).toBe("section-0");
  const count = f.calls.length;
  expect((await f.adapter.step("previous-section")).cfi).toBe("section-0");
  expect(f.calls).toHaveLength(count);
  expect((await f.adapter.step("end")).cfi).toBe("section-3");
  expect((await f.adapter.step("next-section")).cfi).toBe("section-3");
  expect((await f.adapter.step("start")).cfi).toBe("section-0");
  await f.adapter.step("next");
  await f.adapter.step("previous");
  expect(f.calls).toEqual([2, 0, { fraction: 1 }, { fraction: 0 }, "next", "previous"]);
  expect((await f.adapter.navigate({ sectionIndex: 1, contentVersion: "v1" })).cfi).toBe("section-1");
  await expect(f.adapter.navigate({ sectionIndex: 4, contentVersion: "v1" })).rejects.toMatchObject({
    code: "reader/target-not-found",
  });
});

test("section navigation waits for renderer paint and propagates rendering failure", async () => {
  const f = fixture(),
    paint = Promise.withResolvers<void>();
  f.value.renderer.waitForCurrentRender = () => paint.promise;
  let completed = false;
  const pending = f.adapter.step("next-section").then((value) => {
    completed = true;
    return value;
  });
  await Promise.resolve();
  expect(completed).toBe(false);
  paint.resolve();
  await pending;
  f.value.renderer.waitForCurrentRender = async () => {
    throw Error("render failure");
  };
  await expect(f.adapter.step("start")).rejects.toMatchObject({ code: "reader/render-failed" });
});

test("TOC chapter targets preserve fragments, nested order and native unknown-position fallback", () => {
  const entries = flattenToc([
    {
      href: "book.xhtml#part",
      label: "Part",
      subitems: [
        { href: "book.xhtml#part", label: "Repeated heading" },
        { href: "book.xhtml#one", label: "Chapter one" },
        { href: "book.xhtml#two", label: "Chapter two" },
      ],
    },
  ]);
  expect(adjacentTocEntry(entries, "book.xhtml#part", 1)?.href).toBe("book.xhtml#one");
  expect(adjacentTocEntry(entries, "book.xhtml#one", 1)?.href).toBe("book.xhtml#two");
  expect(adjacentTocEntry(entries, "book.xhtml#two", -1)?.href).toBe("book.xhtml#one");
  expect(adjacentTocEntry(entries, "book.xhtml#two", 1)).toBeUndefined();
  expect(adjacentTocEntry(entries, null, 1)?.href).toBe("book.xhtml#part");
  expect(adjacentTocEntry(entries, null, -1)?.href).toBe("book.xhtml#two");
  expect(adjacentTocEntry([], null, 1)).toBeUndefined();
});

test("chapter adapter uses TOC fragment targets, waits for paint and reports no movement at boundaries", async () => {
  const calls: string[] = [],
    paint = Promise.withResolvers<void>();
  let missing = false;
  const view = {
    book: { toc: [{ href: "one.xhtml#first" }, { href: "one.xhtml#second" }] },
    lastLocation: { tocItem: { href: "one.xhtml#first" }, cfi: "first", fraction: 0 },
    renderer: { waitForCurrentRender: () => paint.promise },
    goTo: async (href: string) => {
      if (missing) return undefined;
      calls.push(href);
      view.lastLocation = { tocItem: { href }, cfi: href, fraction: 0.5 };
      return { index: 0 };
    },
  };
  const adapter = createReadingEngineAdapter(view as unknown as FoliateView, "book", "v1");
  let completed = false;
  const pending = adapter.step("next-chapter").then((value) => {
    completed = true;
    return value;
  });
  await Promise.resolve();
  expect(completed).toBe(false);
  paint.resolve();
  expect((await pending).href).toBe("one.xhtml#second");
  expect((await adapter.step("next-chapter")).href).toBe("one.xhtml#second");
  expect(calls).toHaveLength(1);
  expect((await adapter.step("previous-chapter")).href).toBe("one.xhtml#first");
  missing = true;
  await expect(adapter.step("next-chapter")).rejects.toMatchObject({ code: "reader/target-not-found" });
});

test("an invalid stored source locator reports a stable navigation failure and preserves unrelated errors", async () => {
  const f = fixture();
  f.value.goTo = async () => {
    throw Object.assign(new Error("old virtual source"), { name: "ContentRangeError", reason: "not-found" });
  };
  await expect(f.adapter.navigate({ cfi: "old-anchor" })).rejects.toMatchObject({ code: "reader/target-not-found" });
  const failure = new Error("real renderer failure");
  f.value.goTo = async () => {
    throw failure;
  };
  await expect(f.adapter.navigate({ cfi: "current-anchor" })).rejects.toBe(failure);
});

test("a page's first shown character skips the whitespace before a heading and stops at the range's end", async () => {
  const { JSDOM } = await import("jsdom");
  const { firstShownCharacter } = await import("./reading-engine-adapter");
  const { document } = new JSDOM(
    "<body>\n  <section>\n    <h2 id='c3'>Chapter 3</h2>\n    <p>Text.</p>\n  </section>\n</body>",
  ).window;
  const page = document.createRange();
  page.setStart(document.body, 0);
  page.setEnd(document.body, document.body.childNodes.length);
  const start = firstShownCharacter(page);
  expect(start?.startContainer.textContent).toBe("Chapter 3");
  expect(start?.startOffset).toBe(0);
  // The heading's anchor counts as reached at that point.
  expect(start?.comparePoint(document.getElementById("c3")!, 0)).toBe(-1);

  // A page that starts mid-paragraph starts at its own offset.
  const text = document.querySelector("p")!.firstChild!;
  const mid = document.createRange();
  mid.setStart(text, 2);
  mid.setEnd(document.body, document.body.childNodes.length);
  expect(firstShownCharacter(mid)?.startOffset).toBe(2);

  // A page that starts in an element (one opening with an image) starts at its child at the offset.
  const section = document.querySelector("section")!;
  const paragraph = document.querySelector("p")!;
  const fromElement = document.createRange();
  fromElement.setStart(section, [...section.childNodes].indexOf(paragraph));
  fromElement.setEnd(document.body, document.body.childNodes.length);
  expect(firstShownCharacter(fromElement)?.startContainer.textContent).toBe("Text.");
  // An offset past the element's last child: what follows the element.
  const pastEnd = document.createRange();
  pastEnd.setStart(paragraph, paragraph.childNodes.length);
  pastEnd.setEnd(document.body, document.body.childNodes.length);
  expect(firstShownCharacter(pastEnd)).toBeNull();

  // Only whitespace in the range: nothing is shown.
  const blank = document.createRange();
  blank.setStart(document.body.firstChild!, 0);
  blank.setEnd(document.body.firstChild!, 1);
  expect(firstShownCharacter(blank)).toBeNull();
});

test("the page after the last one: a step back is the last page, one on is nothing, a jump leaves it", async () => {
  const { value, calls } = fixture();
  const end = createBookEnd();
  const adapter = createReadingEngineAdapter(value as unknown as FoliateView, "book", "v1", "v1", end);
  end.open();
  await adapter.step("next");
  expect(end.isOpen()).toBe(true);
  await adapter.step("previous");
  expect(end.isOpen()).toBe(false);
  // Neither moved the book behind it.
  expect(calls).toEqual([]);
  await adapter.step("previous");
  expect(calls).toEqual(["previous"]);

  end.open();
  await expect(adapter.navigate({ bookId: "book", sectionIndex: 9 })).rejects.toMatchObject({
    code: "reader/target-not-found",
  });
  expect(end.isOpen()).toBe(true);
  await adapter.navigate({ bookId: "book", sectionIndex: 2 });
  expect(end.isOpen()).toBe(false);
});
