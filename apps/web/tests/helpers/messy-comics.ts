/** Comics as they come: folders of scans packed by whatever was at hand. */
import { strToU8, zipSync, type Zippable } from "fflate";
import { joinBytes } from "../fixtures/foliate-mobi";
import { crc32, solidPng } from "../fixtures/solid-png";
import { cutShort, messyFormat, type MessyFile } from "./messy-format";
import type { PlainText } from "./messy-text";
import { pictureWord } from "./picture-word";
import { damageEntry, withoutDirectory } from "./zip-damage";

/** What can be wrong with the pages, whatever they are packed in. */
const PAGE_FAULTS = {
  upperExtension: "its pages are .PNG",
  macFiles: "a Mac left its own files beside the pages",
  folders: "its pages lie in folders, with names in Chinese",
  emptyPage: "a page has no bytes",
  textPage: "a page is no picture",
  wrongExtension: "its pages are PNGs called .jpg",
  noExtensions: "its pages have no extension",
  otherPictures: "its pages are .jfif and .jpe",
  sharpNames: "the names of its pages have #, ? and % in them",
  tallPage: "a page is a strip as long as thirty",
  onePage: "it has one page",
} as const;
type PageFault = keyof typeof PAGE_FAULTS;

type Page = { name: string; bytes: Uint8Array; broken?: boolean };

/** The files of an archive, its pages and whatever else lies there, and what its pages show. */
function pagesOf(text: PlainText, has: (fault: PageFault) => boolean): { files: Page[]; words: string[] } {
  const count = has("onePage") ? 1 : Math.max(3, text.chapters * 2);
  const extension = has("noExtensions") ? "" : has("wrongExtension") ? ".jpg" : has("upperExtension") ? ".PNG" : ".png";
  const words: string[] = [];
  const pages = Array.from({ length: count }, (_, at): Page => {
    // No two of a size: a page is known by it.
    const [width, height] = at === 2 && has("tallPage") ? [200, 9000] : [300 + at, 420];
    const sharp = has("sharpNames") ? ` #${at}? 50%` : "";
    const ending = has("otherPictures") ? (at % 2 ? ".jfif" : ".jpe") : extension;
    // 10 after 9, as people count.
    const name = `${has("folders") ? `第 ${Math.floor(at / 4) + 1} 话/` : ""}page${at + 1}${sharp}${ending}`;
    const broken = at === 1 && (has("emptyPage") || has("textPage"));
    if (broken)
      return { name, bytes: has("emptyPage") ? new Uint8Array() : strToU8("<html>404 Not Found</html>"), broken };
    words.push(pictureWord(width, height));
    return { name, bytes: solidPng(width, height, [(at * 40) % 256, 120, 160]) };
  });
  const files = [...pages];
  if (has("macFiles"))
    files.push(
      ...pages.map(({ name }) => ({
        name: `__MACOSX/${name.replace(/([^/]*)$/, "._$1")}`,
        bytes: strToU8("\0\x05\x16\x07 Mac OS X"),
      })),
      { name: ".DS_Store", bytes: strToU8("\0\0\0\x01Bud1") },
      { name: "Thumbs.db", bytes: strToU8("thumbs") },
    );
  return { files, words };
}

/** Stored, as packers leave pictures, unless they are `packed` once more. */
const zipOf = (
  files: readonly Page[],
  { folders, packed = false }: { folders: boolean; packed?: boolean },
): Uint8Array => {
  const entries: Zippable = {};
  if (folders)
    for (const { name } of files) if (name.includes("/")) entries[name.replace(/[^/]*$/, "")] = new Uint8Array();
  for (const { name, bytes } of files) entries[name] = [bytes, { level: packed ? 6 : 0 }];
  return zipSync(entries);
};

/** POSIX tar: a header block for every file, its bytes filled up to whole blocks. */
export function tarOf(files: readonly Page[]): Uint8Array<ArrayBuffer> {
  const blocks = files.flatMap(({ name, bytes }) => {
    const header = new Uint8Array(512);
    const put = (at: number, value: string) => header.set(strToU8(value), at);
    put(0, name);
    put(100, "0000644\0");
    put(108, "0000000\0");
    put(116, "0000000\0");
    put(124, `${bytes.length.toString(8).padStart(11, "0")}\0`);
    put(136, "00000000000\0");
    put(148, " ".repeat(8));
    put(156, "0");
    put(257, "ustar\x0000");
    const sum = header.reduce((total, byte) => total + byte, 0);
    put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
    return [header, bytes, new Uint8Array((512 - (bytes.length % 512)) % 512)];
  });
  return joinBytes(...blocks, new Uint8Array(1024));
}

/** RAR 4, with every file stored as it is. */
export function rarOf(files: readonly Page[]): Uint8Array<ArrayBuffer> {
  const block = (type: number, flags: number, fields: Uint8Array, data: Uint8Array = new Uint8Array()) => {
    const head = new Uint8Array(7 + fields.length);
    const view = new DataView(head.buffer);
    head[2] = type;
    view.setUint16(3, flags, true);
    view.setUint16(5, head.length, true);
    head.set(fields, 7);
    view.setUint16(0, crc32(head.subarray(2)) & 0xffff, true);
    return joinBytes(head, data);
  };
  const entries = files.map(({ name, bytes }) => {
    const raw = strToU8(name.replaceAll("/", "\\"));
    // A name outside ASCII is stored as UTF-8 when the flag says it is Unicode without a second form.
    const fields = new Uint8Array(25 + raw.length);
    const view = new DataView(fields.buffer);
    view.setUint32(0, bytes.length, true);
    view.setUint32(4, bytes.length, true);
    fields[8] = 2; // Windows
    view.setUint32(9, crc32(bytes), true);
    fields[17] = 29; // the version needed
    fields[18] = 0x30; // stored
    view.setUint16(19, raw.length, true);
    view.setUint32(21, 0x20, true);
    fields.set(raw, 25);
    return block(0x74, 0x8000 | 0x0200, fields, bytes);
  });
  return joinBytes(
    Uint8Array.of(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00),
    block(0x73, 0, new Uint8Array(6)),
    ...entries,
    block(0x7b, 0x4000, new Uint8Array()),
  );
}

/** What is certain to be left: the first page, unless the cut may be in it. */
const beforeCut = (files: readonly Page[], words: string[]): Pick<MessyFile, "words" | "hopeless"> =>
  files.length > 1 ? { words: words.slice(0, 1) } : { words: [], hopeless: "maybe" };

export const COMIC_ZIP = messyFormat({
  drawn: true,
  faults: {
    ...PAGE_FAULTS,
    corruptPage: "a page's bytes in the archive are damaged",
    trailingBytes: "the archive has a few bytes after its end",
    reallyTar: "it is a tar called .cbz",
    reallyRar: "it is a RAR called .cbz",
    packed: "its pages are compressed once more",
    noDirectory: "the archive lost the list of its pages",
    cutShort: "the archive is cut short",
  },
  make(text, has): MessyFile {
    const { files, words } = pagesOf(text, has);
    const name = "Messy Comic.cbz";
    if (has("reallyTar")) return { name, bytes: tarOf(files), words };
    if (has("reallyRar")) return { name, bytes: rarOf(files), words };
    let bytes = zipOf(files, { folders: has("folders"), packed: has("packed") });
    if (has("corruptPage")) {
      damageEntry(bytes, files[0]!.name);
      words.shift();
    }
    if (has("trailingBytes")) bytes = joinBytes(bytes, strToU8("\r\n\0\0"));
    // Its directory is at its end: what is left are the pages before the cut.
    if (has("cutShort")) return { name, bytes: cutShort(bytes, 0.7), ...beforeCut(files, words) };
    if (has("noDirectory")) bytes = withoutDirectory(bytes);
    return { name, bytes, words };
  },
});

/** What is left of a tar or a RAR that is cut short: the files before the cut, each with its header. */
const ARCHIVE_FAULTS = {
  ...PAGE_FAULTS,
  reallyZip: "it is a ZIP with another name",
  cutShort: "the archive is cut short",
} as const;

const archive = (extension: string, pack: (files: readonly Page[]) => Uint8Array) =>
  messyFormat({
    drawn: true,
    faults: ARCHIVE_FAULTS,
    make(text, has): MessyFile {
      const { files, words } = pagesOf(text, has);
      const name = `Messy Comic${extension}`;
      if (has("reallyZip")) return { name, bytes: zipOf(files, { folders: has("folders") }), words };
      const bytes = pack(files);
      return {
        name,
        bytes: has("cutShort") ? cutShort(bytes, 0.7) : bytes,
        ...(has("cutShort") ? beforeCut(files, words) : { words }),
      };
    },
  });

export const COMIC_TAR = archive(".cbt", tarOf);
export const COMIC_RAR = archive(".cbr", rarOf);
