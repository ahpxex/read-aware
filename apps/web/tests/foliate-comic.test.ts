import { afterAll, beforeAll, expect, test } from "bun:test";
import { makeComicBook } from "@foliate/comic-book.js";
import { comicPages } from "@foliate/comic-pages.js";
import cases from "../../../crates/store/src/import_cases/comic_page_cases.json";
import { installImage } from "./helpers/image-stub";

let restore: () => void;
beforeAll(() => {
  // A picture is what does not start as a page of HTML does.
  restore = installImage(async (src) => !src.startsWith("blob:") || !(await (await fetch(src)).text()).startsWith("<"));
});
afterAll(() => restore());

test.each(cases)("pages: $label", ({ files, pages }) => {
  expect(comicPages(files)).toEqual(pages);
});

test("a page that is no picture, or is not there, is damaged, and the cover is the next one's", async () => {
  const pages: Record<string, string | null> = { "1.png": "<html>", "2.png": null, "3.png": "image" };
  const book = makeComicBook(
    {
      entries: Object.keys(pages).map((filename) => ({ filename })),
      loadBlob: (name) => (pages[name] ? new Blob([pages[name]]) : null),
      getSize: () => 1,
    },
    {},
  );
  await expect(book.sections[0].load()).rejects.toMatchObject({ code: "book/parse-failed" });
  await expect(book.sections[1].load()).rejects.toMatchObject({ code: "book/parse-failed" });
  expect(await (await book.getCover())?.text()).toBe("image");
  book.destroy();
});

test("a served page that cannot be reached is not taken for a damaged one", async () => {
  const unreachable = Object.assign(new Error("gone"), { code: "library/content-unavailable" });
  const undo = installImage(async () => false);
  const book = makeComicBook(
    {
      entries: [{ filename: "1.png" }],
      loadBlob: async () => {
        throw unreachable;
      },
      getSize: () => 1,
      resourceURL: () => "rablob://localhost/1.png",
    },
    {},
  );
  try {
    await expect(book.sections[0].load()).rejects.toBe(unreachable);
  } finally {
    undo();
    book.destroy();
  }
});

test("comic pages sort numerically, share loads and release resources", async () => {
  let reads = 0;
  const book = makeComicBook(
    {
      entries: ["page10.png", "readme.txt", "page2.png"].map((filename) => ({ filename })),
      loadBlob: async () => {
        reads++;
        return new Blob(["image"]);
      },
      getSize: () => 5,
    },
    { name: "Comic" },
  );
  expect(book.toc.map((item) => item.label)).toEqual(["page2.png", "page10.png"]);
  expect(book.resolveHref("page10.png")).toEqual({ index: 1 });
  expect(book.splitTOCHref("page2.png")).toEqual(["page2.png", null]);
  const [a, b] = await Promise.all([book.sections[0].load(), book.sections[0].load()]);
  expect(a).toBe(b);
  expect(reads).toBe(1);
  book.sections[0].unload();
  // Loaded twice, so still in use.
  expect(await (await fetch(a)).text()).toContain('<img src="blob:');
  book.sections[0].unload();
  await expect(fetch(a)).rejects.toThrow();
  expect(await book.sections[0].load()).not.toBe(a);
  book.destroy();
});

test("a comic page served by URL is shown from there, without a copy of its bytes", async () => {
  let reads = 0;
  const book = makeComicBook(
    {
      entries: [{ filename: 'a&"b.png' }],
      loadBlob: async () => {
        reads++;
        return new Blob(["image"]);
      },
      getSize: () => 5,
      resourceURL: (name) => `rablob://localhost/book/id/rev/${name}`,
    },
    { name: "Comic" },
  );
  const page = await book.sections[0].load();
  expect(await (await fetch(page)).text()).toContain('<img src="rablob://localhost/book/id/rev/a&amp;&quot;b.png">');
  expect(reads).toBe(0);
  book.sections[0].unload();
  await expect(fetch(page)).rejects.toThrow();
  // The cover and the image tools still read the bytes.
  expect(await (await book.getCover())?.text()).toBe("image");
  book.destroy();
});

test("failed and cancelled comic loads do not poison the cache", async () => {
  let resolve: (blob: Blob | null) => void = () => {
    throw new Error("load not started");
  };
  const book = makeComicBook(
    {
      entries: [{ filename: "page.png" }],
      getSize: () => 1,
      loadBlob: () =>
        new Promise<Blob | null>((done) => {
          resolve = done;
        }),
    },
    {},
  );
  const missing = book.sections[0].load();
  await Promise.resolve();
  resolve(null);
  await expect(missing).rejects.toThrow("missing");
  const pending = book.sections[0].load();
  await Promise.resolve();
  book.destroy();
  resolve(new Blob(["image"]));
  await expect(pending).rejects.toThrow("cancelled");
  const retry = book.sections[0].load();
  await Promise.resolve();
  resolve(new Blob(["image"]));
  expect(await retry).toStartWith("blob:");
  book.destroy();
});

test("empty comic archives fail rather than opening a blank reader", () => {
  expect(() => makeComicBook({ entries: [], loadBlob: () => null, getSize: () => 0 }, {})).toThrow(
    "No supported image files",
  );
});
