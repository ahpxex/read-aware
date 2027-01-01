import { expect, test } from "bun:test";
import { isMOBI, MOBI, readPalmDoc } from "@foliate/mobi.js";
import { MOBI6 } from "@foliate/mobi6.js";
import { KF8 } from "@foliate/kf8.js";
import { CDIC_HEADER, HUFF_HEADER, decompressPalmDOC, getVarLen, huffcdic } from "@foliate/mobi-binary.js";
import { unzlibSync } from "./helpers/fflate";
import { makeKF8Fixture, makeMOBI6Fixture, joinBytes, pack, writeStruct } from "./fixtures/foliate-mobi.js";
import { withDom } from "./helpers/foliate-dom.js";

test.each([1, 2] as const)("MOBI6 compression %i preserves byte-offset TOC anchors and images", (compression) =>
  withDom(async () => {
    const { file, chapter } = makeMOBI6Fixture({ compression });
    expect(await isMOBI(file)).toBe(true);
    const book = await new MOBI({ unzlib: unzlibSync }).open(file);
    try {
      expect(book).toBeInstanceOf(MOBI6);
      expect(book.metadata.title).toBe("MOBI & KF8 Fixture");
      expect(book.metadata.author).toEqual(["Ada Writer"]);
      expect(book.sections).toHaveLength(3);
      expect(book.toc?.[0].label).toBe("Second Chapter");
      const target = await book.resolveHref(`filepos:${String(chapter).padStart(10, "0")}`);
      expect(target?.index).toBe(2);
      const doc = await book.sections[2].createDocument!();
      expect(doc.querySelector("h1")?.textContent).toBe("Hello MOBI");
      expect(target?.anchor(doc)?.id).toBe(`filepos${String(chapter).padStart(10, "0")}`);
      const [a, b] = await Promise.all([book.sections[2].load(), book.sections[2].load()]);
      expect(a).toBe(b);
      if (typeof a !== "string") throw new Error("Expected document URL");
      const loaded = new DOMParser().parseFromString(await (await fetch(a)).text(), "text/html");
      const image = loaded.querySelector("img")!.src;
      expect((await fetch(image)).ok).toBe(true);
      book.destroy();
      await expect(fetch(image)).rejects.toThrow();
      await expect(fetch(a)).rejects.toThrow();
    } finally {
      book.destroy();
    }
  }),
);

test("KF8 builds skeletons and flows with typed indexes, padding and concurrent text reads", () =>
  withDom(async () => {
    const { file, raw } = makeKF8Fixture();
    const book = await new MOBI({ unzlib: unzlibSync }).open(file);
    if (!(book instanceof KF8)) throw new Error("Expected KF8 parser");
    try {
      expect(book.sections).toHaveLength(1);
      const [head, tail] = await Promise.all([book.loadRaw(0, 20), book.loadRaw(20, raw.length)]);
      expect(joinBytes(head, tail)).toEqual(raw);
      const doc = await book.sections[0].createDocument!();
      expect(doc.querySelector("#chapter")?.textContent).toBe("Hello KF8 中文");
      const [a, b] = await Promise.all([book.sections[0].load(), book.sections[0].load()]);
      expect(a).toBe(b);
      if (typeof a !== "string") throw new Error("Expected document URL");
      const loaded = new DOMParser().parseFromString(await (await fetch(a)).text(), "application/xhtml+xml");
      const css = loaded.querySelector("link")!.getAttribute("href")!;
      expect(await (await fetch(css)).text()).toContain("rgb(23, 45, 67)");
      expect(book.getSectionHref(0)).toBe("kindle:pos:fid:0000:off:0000000000");
      book.destroy();
      await expect(fetch(a)).rejects.toThrow();
      await expect(fetch(css)).rejects.toThrow();
    } finally {
      book.destroy();
    }
  }));

test("MOBI rejects encryption with an actionable code, and a damaged record gives the text before the damage", () =>
  withDom(async () => {
    const mobi = new MOBI({ unzlib: unzlibSync });
    await expect(mobi.open(makeMOBI6Fixture({ encrypted: true }).file)).rejects.toMatchObject({
      code: "book/unsupported-encryption",
    });
    const text = (bytes: number[], damaged = false) => ({ bytes: Uint8Array.from(bytes), damaged });
    expect(decompressPalmDOC(Uint8Array.of(65, 66, 0xc3, 0))).toEqual(text([65, 66, 32, 67, 0]));
    // What stands before the damage is the text there is: a literal cut off, a reference to before the start.
    expect(decompressPalmDOC(Uint8Array.of(65, 8, 1))).toEqual(text([65], true));
    expect(decompressPalmDOC(Uint8Array.of(65, 66, 0x80, 0))).toEqual(text([65, 66], true));
    expect(() => getVarLen(Uint8Array.of(1, 2))).toThrow("Truncated");
  }));

test("MOBI strips trailing entries where they are what the header says, and keeps the record where they are not", () =>
  withDom(async () => {
    // 0x81: a one-byte backward varint of length 1 — the entry is just itself.
    const book = await new MOBI({ unzlib: unzlibSync }).open(makeMOBI6Fixture({ trailingEntry: [0x81] }).file);
    try {
      expect((await book.sections[2].createDocument!()).querySelector("h1")?.textContent).toBe("Hello MOBI");
    } finally {
      book.destroy();
    }
    // 0x80: an entry claiming zero bytes is none, and nothing is taken off the text.
    const kept = await new MOBI({ unzlib: unzlibSync }).open(makeMOBI6Fixture({ trailingEntry: [0x80] }).file);
    try {
      expect((await kept.sections[2].createDocument!()).querySelector("h1")?.textContent).toBe("Hello MOBI");
    } finally {
      kept.destroy();
    }
  }));

test("a PalmDOC file is its text, and a Mobipocket book of the same type is not", async () => {
  const head = new Uint8Array(16);
  const view = new DataView(head.buffer);
  view.setUint16(0, 2);
  view.setUint16(8, 2);
  const records = [head, Uint8Array.of(65, 66, 0xc3), Uint8Array.of(0xc4), new TextEncoder().encode("bookmark")];
  const palm = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes.set(new TextEncoder().encode("TEXtREAd"), 60);
    return new File([bytes], "palm.pdb");
  };
  expect(new TextDecoder().decode((await readPalmDoc(await palm(pack(records, "palm"))))!)).toBe("AB C D");
  expect(await readPalmDoc(pack(records, "palm"))).toBeNull();
  expect(await readPalmDoc(await palm(makeMOBI6Fixture().file))).toBeNull();
});

test("records never share a part of the file, however its table is written", async () => {
  // Every other record claims to be the whole file.
  const count = 2000;
  const size = 78 + count * 8 + 4096;
  const bytes = new Uint8Array(size).fill(0x61);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("TEXtREAd"), 60);
  view.setUint16(76, count);
  const first = 78 + count * 8;
  for (let index = 0; index < count; index++)
    view.setUint32(78 + index * 8, index === 0 ? first : index % 2 ? size : first + 16);
  // The header record: stored text.
  bytes.set([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0], first);
  const text = await readPalmDoc(new File([bytes], "palm.pdb"));
  expect(text!.length).toBeLessThanOrEqual(4096 - 16);
});

test("a combo boundary that points at a non-header record falls back to MOBI6 instead of reading it as DRM", () =>
  withDom(async () => {
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args[0]);
    };
    try {
      const book = await new MOBI({ unzlib: unzlibSync }).open(makeMOBI6Fixture({ kf8Boundary: 2 }).file);
      expect(book).toBeInstanceOf(MOBI6);
      book.destroy();
    } finally {
      console.warn = warn;
    }
    expect(warnings[0]).toMatchObject({ code: "book/parse-failed" });
  }));

test.each([true, false])(
  "HUFF/CDIC decodes %s first-level lookup and catches recursive dictionary cycles",
  (direct) => {
    const huff = writeStruct(HUFF_HEADER, { magic: "HUFF", offset1: 24, offset2: 1048 }, 1304);
    const view = new DataView(huff.buffer);
    for (let index = 0; index < 256; index++) view.setUint32(24 + index * 4, direct ? 0x81 : 1);
    const makeDictionary = (compressed: boolean) =>
      joinBytes(
        writeStruct(CDIC_HEADER, { magic: "CDIC", length: 16, numEntries: 1, codeLength: 1 }, 16),
        Uint8Array.of(0, 2, compressed ? 0 : 128, 1, compressed ? 0 : 65),
      );
    return (async () => {
      const decode = await huffcdic({ huffcdic: 0, numHuffcdic: 2 }, async (index) =>
        index ? makeDictionary(false).buffer : huff.buffer,
      );
      expect(new TextDecoder().decode(decode(Uint8Array.of(0)).bytes)).toBe("AAAAAAAA");
      const cyclic = await huffcdic({ huffcdic: 0, numHuffcdic: 2 }, async (index) =>
        index ? makeDictionary(true).buffer : huff.buffer,
      );
      expect(cyclic(Uint8Array.of(0))).toEqual({ bytes: new Uint8Array(), damaged: true });
    })();
  },
);

test("KF8 reads any text range from the records that hold it, and from the ends when records are irregular", () =>
  withDom(async () => {
    for (const shortRecord of [undefined, 3]) {
      const { file, raw } = makeKF8Fixture({ recordSize: 16, shortRecord });
      const book = await new MOBI({ unzlib: unzlibSync }).open(file);
      if (!(book instanceof KF8)) throw new Error("Expected KF8 parser");
      try {
        if (shortRecord === undefined) {
          const read: number[] = [];
          const loadRecord = book.mobi.loadRecord.bind(book.mobi);
          // Text records come after the header's.
          book.mobi.loadRecord = (index: number) => {
            read.push(index - 1);
            return loadRecord(index);
          };
          // Only the records holding the range, plus the last one that proves the records are uniform.
          expect(await book.loadRaw(50, 60)).toEqual(raw.slice(50, 60));
          expect(read.sort((a, b) => a - b)).toEqual([3, Math.ceil(raw.length / 16) - 1]);
          for (const [start, end] of [
            [0, 5],
            [15, 17],
            [40, 90],
            [raw.length - 7, raw.length],
          ] as const)
            expect(await book.loadRaw(start, end)).toEqual(raw.slice(start, end));
          expect(await book.loadRaw(30, 30)).toEqual(new Uint8Array());
        } else {
          // A short record makes offsets unreliable: the book is read sequentially, exactly as stored.
          const stored = joinBytes(
            ...Array.from({ length: Math.ceil(raw.length / 16) }, (_, index) =>
              index === shortRecord ? raw.slice(index * 16, index * 16 + 15) : raw.slice(index * 16, index * 16 + 16),
            ),
          );
          expect(await book.loadRaw(0, 40)).toEqual(stored.slice(0, 40));
        }
      } finally {
        book.destroy();
      }
    }
  }));

test("KF8 without an FDST record reads its single flow and sections", () =>
  withDom(async () => {
    const { file, raw } = makeKF8Fixture({ fdst: false, recordSize: 32 });
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const book = await new MOBI({ unzlib: unzlibSync }).open(file);
      if (!(book instanceof KF8)) throw new Error("Expected KF8 parser");
      try {
        expect(await book.loadFlow(0)).toEqual(raw);
        const doc = await book.sections[0].createDocument!();
        expect(doc.querySelector("#chapter")?.textContent).toBe("Hello KF8 中文");
      } finally {
        book.destroy();
      }
    } finally {
      console.warn = warn;
    }
    expect(warnings).toEqual([]);
  }));

test("KF8 index strings survive stray bytes after the last CNCX string", () =>
  withDom(async () => {
    const book = await new MOBI({ unzlib: unzlibSync }).open(makeKF8Fixture({ cncxGarbage: true }).file);
    if (!(book instanceof KF8)) throw new Error("Expected KF8 parser");
    try {
      const doc = await book.sections[0].createDocument!();
      expect(doc.querySelector("#chapter")?.textContent).toBe("Hello KF8 中文");
    } finally {
      book.destroy();
    }
  }));
