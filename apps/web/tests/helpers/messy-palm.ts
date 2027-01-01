/** Kindle books as they come: converted twice, sent by mail, and cut short on the way. */
import { strToU8 } from "fflate";
import { FDST_HEADER, INDX_HEADER, TAGX_HEADER } from "../../foliate-js/src/mobi-binary.js";
import { header, joinBytes, pack, uint32, variableInteger, writeStruct } from "../fixtures/foliate-mobi";
import { solidPng } from "../fixtures/solid-png";
import { cutShort, messyFormat, type MessyFile } from "./messy-format";
import { chaptersOf, marksOf, type PlainText } from "./messy-text";

const RECORD = 4096;
const PICTURE = solidPng(320, 240, [90, 120, 160]);

/** PalmDOC compression at its simplest: every byte that could mean something else is given as itself. */
function palmDoc(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at]!;
    if (byte === 0 || (byte >= 9 && byte < 0x80)) out.push(byte);
    else {
      const run = bytes.subarray(at, at + 8);
      out.push(run.length, ...run);
      at += run.length - 1;
    }
  }
  return Uint8Array.from(out);
}

const inRecords = (bytes: Uint8Array): Uint8Array[] =>
  Array.from({ length: Math.ceil(bytes.length / RECORD) }, (_, at) => bytes.slice(at * RECORD, (at + 1) * RECORD));

/** A PalmDOC back-reference to before the beginning: no reader gets past it. */
const DAMAGED = Uint8Array.of(...strToU8("damaged "), 0xbf, 0xff, 0xbf, 0xff);

/** Overwrite what lies at the start of a record. */
const scribble = (record: Uint8Array): Uint8Array => {
  const bytes = record.slice();
  bytes.fill(0xee, 0, Math.min(24, bytes.length));
  return bytes;
};

const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer());

/** Names the record its text begins in; the paragraphs of the record that is damaged are not missed. */
const TEXT_FAULTS = {
  compressed: "its text is compressed",
  damagedText: "a stretch of its text does not unpack",
  wrongTrailing: "it says its text records end in something they do not",
  moreText: "it says it has more text records than there are",
  wrongExth: "its metadata runs past its end",
  lostPicture: "it refers to pictures that are not there",
  otherName: "its name says it is an EPUB",
  cutShort: "the file is cut short",
} as const;

type TextFault = keyof typeof TEXT_FAULTS;

/** The text as records, with what is wrong with them. */
function textRecords(raw: Uint8Array, has: (fault: TextFault) => boolean): Uint8Array[] {
  const records = inRecords(raw).map((record) => (has("compressed") || has("damagedText") ? palmDoc(record) : record));
  if (has("damagedText")) records[Math.min(1, records.length - 1)] = DAMAGED;
  return records;
}

const headerOf = (
  version: 6 | 8,
  records: readonly Uint8Array[],
  raw: Uint8Array,
  has: (fault: TextFault) => boolean,
  options: { resourceStart: number; kf8?: { fdst: number; skel: number; frag: number }; title?: string },
) => {
  const bytes = header(
    version,
    options.resourceStart,
    has("compressed") || has("damagedText") ? 2 : 1,
    false,
    raw.length,
    {
      numTextRecords: records.length + (has("moreText") ? 400 : 0),
      recordSize: RECORD,
      trailingFlags: has("wrongTrailing") ? 0b111 : 0,
      kf8: options.kf8,
      title: options.title,
    },
  );
  // The first length in the metadata, where it says how long the author is.
  if (has("wrongExth")) bytes.set(uint32(0x00ffffff), (version === 8 ? 264 : 248) + 12 + 4);
  return bytes;
};

/**
 * The marks that are in the text for certain. Damage to a record takes the
 * paragraphs in it and may cut those around it; a book cut short ends somewhere.
 */
function certain(text: PlainText, raw: string, has: (fault: TextFault) => boolean): string[] {
  const marks = has("cutShort") || has("wrongTrailing") ? marksOf(text).slice(0, 1) : marksOf(text);
  if (!has("damagedText")) return marks;
  const bytes = strToU8(raw);
  const last = Math.ceil(bytes.length / RECORD) - 1;
  const damaged = Math.min(1, last);
  return marks.filter((mark) => {
    const at = strToU8(raw.slice(0, raw.indexOf(mark))).length;
    return Math.floor(at / RECORD) !== damaged && Math.floor((at + mark.length) / RECORD) !== damaged;
  });
}

const nameOf = (has: (fault: TextFault) => boolean, extension: string) =>
  `Messy Kindle${has("otherName") ? ".epub" : extension}`;

export const MOBI6 = messyFormat({
  faults: {
    ...TEXT_FAULTS,
    noBreaks: "nothing says where its chapters begin",
    unclosed: "its tags are not closed",
    linksIntoTags: "its links lead into the middle of tags and letters",
    linksNowhere: "its links lead past its end",
    brokenTags: "its text has loose angle brackets and ampersands",
    strangeCodePage: "it gives a code page of its own",
    textRead: "it is a PalmDOC text, older than Mobipocket",
  },
  async make(text: PlainText, has): Promise<MessyFile> {
    const close = has("unclosed") ? "" : "</p>";
    const body = chaptersOf(text)
      .map((paragraphs, at) => {
        const loose = has("brokenTags") ? `<p>1 < 2 & 3 > 2 <<b>x</b> <3 </i></p>` : "";
        const picture = `<p><img recindex="${has("lostPicture") ? 99 : 1}" width="320" height="240">${close}`;
        return `<h2>Chapter ${at}</h2>${loose}${paragraphs.map((paragraph) => `<p width="1em">${paragraph}${close}`).join("")}${picture}`;
      })
      .join(has("noBreaks") ? "" : "<mbp:pagebreak/>");
    const offset = (position: number) => String(position).padStart(10, "0");
    const places = (links: number[]) =>
      `<p>${links.map((at) => `<a filepos=${offset(at)}>To ${at}</a>`).join(" ")}</p><mbp:pagebreak/>`;
    const count = 6;
    const front = (links: number[]) => `<html><head><guide></guide></head><body>${places(links)}`;
    const start = strToU8(front(Array.from({ length: count }, () => 0))).length;
    const links = Array.from({ length: count }, (_, at) => {
      if (has("linksNowhere")) return 5_000_000 + at;
      // Right after an opening bracket, and one byte into a letter of three.
      if (has("linksIntoTags")) return start + 2 + at * 7;
      return start;
    });
    const raw = `${front(links)}${body}</body></html>`;
    const bytes = strToU8(raw);
    if (has("textRead")) {
      // A PalmDOC file has neither markup nor a header that says more than how long it is.
      const plain = chaptersOf(text).flat().join("\n\n");
      const records = inRecords(strToU8(plain)).map(palmDoc);
      const head = new Uint8Array(16);
      const view = new DataView(head.buffer);
      view.setUint16(0, 2);
      view.setUint32(4, strToU8(plain).length);
      view.setUint16(8, records.length);
      view.setUint16(10, RECORD);
      const file = await bytesOf(pack([head, ...records], text.title ?? "Messy Kindle"));
      file.set(strToU8("TEXtREAd"), 60);
      return { name: "Messy Kindle.prc", bytes: file, words: marksOf(text) };
    }
    const records = textRecords(bytes, has);
    const first = headerOf(6, records, bytes, has, { resourceStart: records.length + 1, title: text.title });
    if (has("strangeCodePage")) first.set(uint32(0), 28);
    const file = await bytesOf(pack([first, ...records, PICTURE], text.title ?? "Messy Kindle"));
    return {
      name: nameOf(has, ".mobi"),
      bytes: has("cutShort") ? cutShort(file, 0.6) : file,
      words: certain(text, raw, has),
    };
  },
});

type Tags = Array<[tag: number, values: number]>;
/** An index of many entries: the record that describes it, those with its entries, and its strings. */
function indexOf(
  tags: Tags,
  entries: Array<[name: string, values: number[][]]>,
  strings: readonly string[] = [],
): Uint8Array[] {
  const specs = tags.map(([tag, values], at) => Uint8Array.of(tag, values, 1 << at, 0));
  const tagx = joinBytes(
    writeStruct(TAGX_HEADER, { magic: "TAGX", length: 12 + (specs.length + 1) * 4, numControlBytes: 1 }, 12),
    ...specs,
    Uint8Array.of(0, 0, 0, 1),
  );
  const packed = entries.map(([name, values]) =>
    joinBytes(
      Uint8Array.of(name.length),
      strToU8(name),
      Uint8Array.of((1 << tags.length) - 1),
      ...values.flat().map(variableInteger),
    ),
  );
  let at = 56;
  const offsets = packed.map((entry) => {
    const offset = at;
    at += entry.length;
    return Uint8Array.of(offset >> 8, offset & 255);
  });
  const data = joinBytes(
    writeStruct(INDX_HEADER, { magic: "INDX", length: 56, numRecords: entries.length, idxt: at, encoding: 65001 }, 56),
    ...packed,
    strToU8("IDXT"),
    ...offsets,
  );
  const main = joinBytes(
    writeStruct(
      INDX_HEADER,
      { magic: "INDX", length: 56, numRecords: 1, numCncx: strings.length ? 1 : 0, encoding: 65001 },
      56,
    ),
    tagx,
  );
  if (!strings.length) return [main, data];
  return [
    main,
    data,
    joinBytes(...strings.flatMap((string) => [variableInteger(string.length), strToU8(string)]), new Uint8Array(3)),
  ];
}

export const KF8 = messyFormat({
  faults: {
    ...TEXT_FAULTS,
    entities: "it uses HTML entities in XHTML",
    emptyTitle: "a chapter of it is no XML, and its title closes itself",
    brokenChapters: "the index of its chapters is damaged",
    brokenFragments: "the index of its fragments is damaged",
    chapterPastEnd: "a chapter of it lies past the end of the text",
    brokenFlows: "the table of its flows is damaged",
    lostFlow: "a stylesheet it refers to is not there",
    brokenContents: "its contents are damaged",
    lostFont: "its fonts are not there",
  },
  async make(text: PlainText, has): Promise<MessyFile> {
    const chapters = chaptersOf(text);
    const parts: string[] = [];
    const skeletons: Array<[string, number[][]]> = [];
    const fragments: Array<[string, number[][]]> = [];
    let at = 0;
    for (const [index, paragraphs] of chapters.entries()) {
      const title = has("emptyTitle") && index === 1 ? "<title/>" : `<title>${index}</title>`;
      const sheet = has("lostFlow") ? "0009" : "0001";
      const font = has("lostFont") ? `<style>@font-face { font-family: f; src: url(kindle:embed:00AA) }</style>` : "";
      const skeleton = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head>${title}<link rel="stylesheet" type="text/css" href="kindle:flow:${sheet}?mime=text/css"/>${font}</head><body aid="b${index}"></body></html>`;
      const loose = has("entities") || (has("emptyTitle") && index === 1) ? "<p>Fish&nbsp;& chips</p>" : "";
      const fragment = `<h2 aid="h${index}">Chapter ${index}</h2>${loose}${paragraphs.map((paragraph, p) => `<p aid="c${index}p${p}">${paragraph}</p>`).join("")}<p><img src="kindle:embed:${has("lostPicture") ? "00AA" : "0001"}?mime=image/png" alt=""/></p>`;
      const size = strToU8(skeleton).length;
      const insert = at + strToU8(skeleton.slice(0, skeleton.indexOf("</body>"))).length;
      const past = has("chapterPastEnd") && index === 1 ? 9_000_000 : 0;
      skeletons.push([`SKEL${String(index).padStart(10, "0")}`, [[1], [at + past, size]]]);
      fragments.push([
        String(insert + past).padStart(10, "0"),
        [[0], [0], [index], [index], [0, strToU8(fragment).length]],
      ]);
      parts.push(skeleton, fragment);
      at += size + strToU8(fragment).length;
    }
    const css = "p { margin: 0 0 1em; }";
    const raw = parts.join("") + css;
    const bytes = strToU8(raw);
    const records = textRecords(bytes, has);
    const fdst = joinBytes(
      writeStruct(FDST_HEADER, { magic: "FDST", numEntries: 2 }, 12),
      ...[0, at, at, bytes.length].map(uint32),
    );
    let skeletonIndex = indexOf(
      [
        [1, 1],
        [6, 2],
      ],
      skeletons,
    );
    let fragmentIndex = indexOf(
      [
        [2, 1],
        [3, 1],
        [4, 1],
        [5, 1],
        [6, 2],
      ],
      fragments,
      ["P-//*[@aid='b0']"],
    );
    if (has("brokenChapters")) skeletonIndex = skeletonIndex.map(scribble);
    if (has("brokenFragments")) fragmentIndex = fragmentIndex.map(scribble);
    const contents = indexOf(
      [
        [1, 1],
        [2, 1],
        [3, 1],
        [4, 1],
        [6, 2],
      ],
      chapters.map((_, index) => [String(index).padStart(3, "0"), [[0], [10], [0], [0], [index, 0]]]),
      ["Chapter"],
    ).map((record) => (has("brokenContents") ? scribble(record) : record));
    const first = 1 + records.length;
    const skel = first + 1;
    const frag = skel + skeletonIndex.length;
    const ncx = frag + fragmentIndex.length;
    const resourceStart = ncx + contents.length;
    const head = headerOf(8, records, bytes, has, {
      resourceStart,
      kf8: { fdst: first, skel, frag },
      title: text.title,
    });
    head.set(uint32(ncx), 244);
    const file = await bytesOf(
      pack(
        [
          head,
          ...records,
          has("brokenFlows") ? scribble(fdst) : fdst,
          ...skeletonIndex,
          ...fragmentIndex,
          ...contents,
          PICTURE,
        ],
        text.title ?? "Messy Kindle",
      ),
    );
    // What is cut off its end is what says where its chapters are; the text comes first.
    const words = certain(text, raw, has).filter((mark) => !has("chapterPastEnd") || !mark.startsWith("c1p"));
    return { name: nameOf(has, ".azw3"), bytes: has("cutShort") ? cutShort(file, 0.6) : file, words };
  },
});
