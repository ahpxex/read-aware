/**
 * Reproductions for what the chapter map costs on a book with a large
 * navigation.
 *
 * `buildChapterMap` asks the book to resolve every navigation entry, and for an
 * EPUB that resolution is `sections.findIndex((section) => section.id ===
 * decodeURI(path))` — a full scan of the spine per entry, with the path decoded
 * again for every section compared. A collected works (6 696 sections, 6 743
 * entries) therefore decodes the same path millions of times before the reader
 * can paint its first page, since `chapterMapFor` is awaited before `view.open`.
 *
 * These are not correctness tests: they pin the cost and the event-loop
 * behavior so a fix has something to move. Assertions describing the present
 * shape are marked "after the fix" with what they must become.
 */
import { expect, test } from "bun:test";
import { buildChapterMap } from "../foliate-js/src/chapter-map.js";
import { EPUB } from "../foliate-js/src/epub.js";
import type { Archive } from "../foliate-js/src/epub-resources.js";
import { withDom } from "./helpers/foliate-dom.js";

/** An EPUB shaped like a collected works: one file per section, one entry per section. */
function collection(count: number): Archive {
  const texts = new Map<string, string>();
  const hrefs = Array.from({ length: count }, (_, index) => `text/${String(index).padStart(4, "0")}.xhtml`);
  const manifest = hrefs
    .map((href, index) => `<item id="s${index}" href="${href}" media-type="application/xhtml+xml"/>`)
    .join("\n        ");
  const spine = hrefs.map((_, index) => `<itemref idref="s${index}"/>`).join("");
  const links = hrefs.map((href, index) => `<li><a href="${href}">第${index}章</a></li>`).join("");
  texts.set(
    "META-INF/container.xml",
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
      '<rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/>' +
      "</rootfiles></container>",
  );
  texts.set(
    "OPS/package.opf",
    `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"
        unique-identifier="uid" version="3.0">
      <metadata>
        <dc:identifier id="uid">collection</dc:identifier>
        <dc:title>Collection</dc:title>
        <dc:language>zh</dc:language>
      </metadata>
      <manifest>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        ${manifest}
      </manifest>
      <spine>${spine}</spine>
    </package>`,
  );
  texts.set(
    "OPS/nav.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      `<body><nav epub:type="toc"><ol>${links}</ol></nav></body></html>`,
  );
  for (const [index, href] of hrefs.entries())
    texts.set(
      `OPS/${href}`,
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>` + `<h1>第${index}章</h1><p>正文</p></body></html>`,
    );
  return {
    loadText: (path: string) => texts.get(path) ?? null,
    loadBlob: () => null,
    getSize: (path: string) => texts.get(path)?.length,
  };
}

/**
 * Build the map for a book of `count` sections and return how many sections
 * were read while resolving the navigation: one read per comparison, which is
 * also one `decodeURI` call, since both sit in the same `findIndex` callback.
 */
async function measure(count: number): Promise<{ entries: number; sectionReads: number; yielded: boolean }> {
  const book = await new EPUB(collection(count)).init();
  try {
    let sectionReads = 0;
    for (const section of book.sections) {
      const id = section.id;
      Object.defineProperty(section, "id", {
        get: () => {
          sectionReads++;
          return id;
        },
        enumerable: true,
        configurable: true,
      });
    }
    // A timer only runs at a task boundary: if it fires while the map is still
    // being built, the resolution handed the event loop back.
    let settled = false;
    let yielded = false;
    const timer = setTimeout(() => {
      if (!settled) yielded = true;
    }, 0);
    try {
      const map = await buildChapterMap(book);
      return { entries: map.entries.length, sectionReads, yielded };
    } finally {
      settled = true;
      clearTimeout(timer);
    }
  } finally {
    book.destroy();
  }
}

test("a collection's chapter map reads every section once per entry, and never yields", () =>
  withDom(async () => {
    const small = await measure(200);
    const large = await measure(400);
    // The map really was built from the navigation, one entry per section.
    expect(small.entries).toBe(200);
    expect(large.entries).toBe(400);

    // 2x the entries and 2x the sections is 4x the section reads: each entry
    // scans the spine instead of looking the file up once.
    // After the fix: ~2x (one lookup per entry), so this becomes `toBeLessThan(3)`.
    expect(large.sectionReads / small.sectionReads).toBeGreaterThan(3.5);

    // The whole resolution is one run of microtasks: no timer, no frame, no
    // input handler can run until it is over. On the real book this is the
    // window in which the reader is still blank and taps do nothing.
    // After the fix: the map yields between chunks, so this becomes `toBe(true)`.
    expect(large.yielded).toBe(false);
  }));

test("resolving one entry costs a scan of the spine, not a lookup", () =>
  withDom(async () => {
    const { entries, sectionReads } = await measure(200);
    // About half the spine per entry, on average.
    // After the fix this is `entries` itself (plus a constant), however many
    // sections the book has.
    expect(sectionReads / entries).toBeGreaterThan(entries / 4);
  }));
