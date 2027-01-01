import type { BookFile, BookMetadata } from "./book.js";
import { BookParseError, UnsupportedEncryptionError } from "./errors.js";
import { unescapeHTML } from "./mobi-html.js";
import { MOBI6 } from "./mobi6.js";
import { KF8 } from "./kf8.js";
import {
  PDB_HEADER,
  PALMDOC_HEADER,
  MOBI_HEADER,
  KF8_HEADER,
  MOBI_LANG,
  getStruct,
  getUint,
  getString,
  getEXTH,
  getDecoder,
  decodeField,
  isUTF8,
  decompressPalmDOC,
  removeTrailingEntries,
  huffcdic,
  getFont,
  getNCX,
} from "./mobi-binary.js";
import type { Struct, Unzlib, EXTH, TextRecord, Decompress } from "./mobi-binary.js";

type Headers = {
  palmdoc: Struct<typeof PALMDOC_HEADER>;
  mobi: Struct<typeof MOBI_HEADER> & { title: ArrayBuffer; language?: string };
  exth: EXTH | null;
  kf8: Struct<typeof KF8_HEADER> | null;
};
/** How the headers say the text records are coded; what a `PalmRecords` source decompresses them by. */
export type TextCoding = {
  /** PalmDOC header `compression`: 1 stored, 2 PalmDOC, 17480 HUFF/CDIC. */
  compression: number;
  trailingFlags: number;
  /** First HUFF record (absolute index) and how many records the tables span. */
  huffcdic: number;
  numHuffcdic: number;
};

/**
 * READAWARE: a Palm database read outside the engine — the app's native book
 * file, which stays where it is stored. The engine still parses the headers,
 * the indexes and the markup; the source hands it records by index, text
 * records already decompressed, and names images and fonts by URL. Record
 * indexes are the file's own (absolute).
 */
export type PalmRecords = {
  readonly name?: string;
  readonly type: string;
  /** The byte length of every record, in file order. */
  readonly recordLengths: readonly number[];
  /** The four-character tag a record starts with (`INDX`, `RESC`…), or "" when it has none. */
  recordMagic(index: number): string;
  loadRecord(index: number): Promise<ArrayBuffer>;
  /** Records `first..last` are about to be read: they may be fetched together. */
  expectRecords(first: number, last: number): void;
  /** Text records `first..last`, each with its trailing entries removed and decompressed as far as it goes. */
  loadTextRecords(first: number, last: number, coding: TextCoding): Promise<TextRecord[]>;
  /** A resource record as a page uses it: a font decoded, a media record without its header. */
  loadResource(index: number): Promise<ArrayBuffer>;
  /** A URL a page can load that resource from as it is, or null when the record does not exist. */
  resourceURL(index: number): string | null;
};

/** READAWARE: `TEXtREAd` is PalmDOC, which early Mobipocket books are; one that is nothing but text is `readPalmDoc`'s. */
export const isMOBI = async (file: BookFile) => {
  const magic = getString(await file.slice(60, 68).arrayBuffer());
  return magic === "BOOKMOBI" || magic === "TEXtREAd";
};

/**
 * READAWARE: the text of a PalmDOC file: a Palm database with no MOBI header,
 * whose records are plain text, or null when `file` is none.
 */
export const readPalmDoc = async (file: BookFile): Promise<Uint8Array | null> => {
  if (getString(await file.slice(60, 68).arrayBuffer()) !== "TEXtREAd") return null;
  return new PalmDoc().readText(file);
};

/**
 * READAWARE: the MOBI header as far as it goes. Each version of the format made
 * it longer, and what stands behind a short one is the metadata, not its fields.
 */
const getMOBIHeader = (buf: ArrayBuffer): Struct<typeof MOBI_HEADER> => {
  const { length } = getStruct({ length: MOBI_HEADER.length }, buf);
  // A length that holds not even itself is damage, and the fields are where they always were.
  const end = Math.min(length >= 24 ? length + 16 : Infinity, buf.byteLength);
  const fields = new Uint8Array(MOBI_HEADER.indx[0] + MOBI_HEADER.indx[1]);
  fields.set(new Uint8Array(buf, 0, Math.min(end, fields.length)));
  const header = getStruct(MOBI_HEADER, fields.buffer);
  const has = (field: keyof typeof MOBI_HEADER) => MOBI_HEADER[field][0] + MOBI_HEADER[field][1] <= end;
  if (!has("encoding")) header.encoding = 1252;
  if (!has("resourceStart")) header.resourceStart = 0xffffffff;
  if (!has("indx")) header.indx = 0xffffffff;
  return header;
};

/** READAWARE: as much text as a book is read for; the shell stops at the same (`MAX_RESPONSE_BYTES` in `palm_book.rs`). */
const MAX_TEXT_BYTES = 256 * 1024 * 1024;

/**
 * READAWARE: the records whose stated places can be believed: the most that
 * follow one another. A damaged place costs the record it belongs to, and no
 * two records share a part of the file, however its table is written.
 */
const inOrder = (starts: readonly number[], first: number): boolean[] => {
  // The last record of the best run of each length so far, and what comes before each record in its run.
  const ends: number[] = [];
  const before = new Int32Array(starts.length).fill(-1);
  for (const [index, start] of starts.entries()) {
    if (start < first) continue;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[ends[middle]] <= start) low = middle + 1;
      else high = middle;
    }
    if (low) before[index] = ends[low - 1];
    ends[low] = index;
  }
  const kept = new Array<boolean>(starts.length).fill(false);
  for (let index = ends.at(-1) ?? -1; index >= 0; index = before[index]) kept[index] = true;
  return kept;
};

class PDB {
  #file: BookFile | undefined;
  #records: PalmRecords | undefined;
  /** READAWARE: where each record lies; `cut` when that is not where its file says it does. */
  #offsets: Array<{ start: number; end: number; cut: boolean }> = [];
  /** The source reading the database outside the engine, when there is one. */
  protected get records(): PalmRecords | undefined {
    return this.#records;
  }
  get numRecords(): number {
    return this.#records ? this.#records.recordLengths.length : this.#offsets.length;
  }
  async load(file: BookFile | PalmRecords): Promise<void> {
    if ("recordLengths" in file) {
      this.#records = file;
      return;
    }
    this.#file = file;
    const head = await file.slice(0, 78).arrayBuffer();
    if (head.byteLength < 78) throw new BookParseError("Book file is not a Palm database");
    const { numRecords } = getStruct(PDB_HEADER, head);
    const buffer = await file.slice(78, 78 + numRecords * 8).arrayBuffer();
    const starts = Array.from({ length: Math.floor(buffer.byteLength / 8) }, (_, i) =>
      getUint(buffer.slice(i * 8, i * 8 + 4)),
    );
    // READAWARE: get start and end offsets for each record, within the file:
    // one that is cut short, or whose table is damaged, still has the others.
    // `palm_book.rs` (crates/store) places them the same way.
    const first = 78 + numRecords * 8;
    const kept = inOrder(starts, first);
    let next = file.size;
    let sound = true;
    for (let index = starts.length - 1; index >= 0; index--) {
      const end = Math.min(next, file.size);
      const start = kept[index] ? Math.min(starts[index], file.size) : end;
      this.#offsets[index] = { start, end, cut: !kept[index] || !sound || start !== starts[index] || end !== next };
      if (kept[index]) next = starts[index];
      sound = kept[index];
    }
    // Those wholly past the end are not there at all.
    while (this.#offsets.at(-1)?.cut && this.#offsets.at(-1)!.start >= file.size) this.#offsets.pop();
  }
  #offsetsOf(index: number) {
    const offsets = this.#offsets[index];
    if (!offsets || !this.#file) throw new BookParseError("Record index out of bounds");
    return { ...offsets, file: this.#file };
  }
  async loadRecord(index: number): Promise<ArrayBuffer> {
    if (this.#records) {
      this.checkIndex(index);
      return this.#records.loadRecord(index);
    }
    const { start, end, file } = this.#offsetsOf(index);
    return file.slice(start, end).arrayBuffer();
  }
  async loadMagic(index: number): Promise<string> {
    if (this.#records) {
      this.checkIndex(index);
      return this.#records.recordMagic(index);
    }
    const { start, end, file } = this.#offsetsOf(index);
    if (end - start < 4) return "";
    return getString(await file.slice(start, start + 4).arrayBuffer());
  }
  /** READAWARE: a record the file does not have is its own mistake, which a source outside need not be asked about. */
  protected checkIndex(index: number): void {
    if (!(index >= 0 && index < this.numRecords)) throw new BookParseError("Record index out of bounds");
  }
  protected isCut(index: number): boolean {
    return this.#offsets[index]?.cut ?? false;
  }
}

class PalmDoc extends PDB {
  async readText(file: BookFile): Promise<Uint8Array | null> {
    await this.load(file);
    const head = await this.loadRecord(0);
    if (head.byteLength < 16) throw new BookParseError("Missing PalmDOC header");
    if (head.byteLength >= 20 && getString(head.slice(16, 20)) === "MOBI") return null;
    const { compression, encryption } = getStruct(PALMDOC_HEADER, head);
    if (encryption) throw new UnsupportedEncryptionError("PalmDOC");
    if (compression !== 1 && compression !== 2) throw new BookParseError("Unknown PalmDOC compression type");
    const texts: Uint8Array[] = [];
    let total = 0;
    // Bookmarks may follow the text; the header counts what is text.
    const stated = getStruct(PALMDOC_HEADER, head).numTextRecords || this.numRecords - 1;
    for (let index = 1; index <= Math.min(stated, this.numRecords - 1); index++) {
      const record = new Uint8Array(await this.loadRecord(index));
      const text = compression === 2 ? decompressPalmDOC(record).bytes : record;
      if ((total += text.length) > MAX_TEXT_BYTES) throw new BookParseError("The text of the book is too large");
      texts.push(text);
    }
    const text = new Uint8Array(total);
    texts.reduce((offset, bytes) => (text.set(bytes, offset), offset + bytes.length), 0);
    return text;
  }
}

export class MOBI extends PDB {
  readonly unzlib: Unzlib;
  #headers: Headers | undefined;
  #start = 0;
  #resourceStart = 0;
  #decoder = new TextDecoder();
  #encoder = new TextEncoder();
  #decompress: Decompress | undefined;
  #coding: TextCoding | undefined;
  constructor({ unzlib }: { unzlib: Unzlib }) {
    super();
    this.unzlib = unzlib;
  }
  get headers(): Headers {
    if (!this.#headers) throw new Error("MOBI is not open");
    return this.#headers;
  }
  get recordCount() {
    return this.numRecords - this.#start;
  }
  /**
   * READAWARE: how many text records there are. The header is believed unless
   * the file has fewer records than that; then what else the headers point at
   * says where the text ends.
   */
  get numTextRecords(): number {
    const { palmdoc, mobi, kf8 } = this.headers;
    const present = Math.max(0, this.recordCount - 1);
    if (palmdoc.numTextRecords <= present) return palmdoc.numTextRecords;
    const behind = [mobi.resourceStart, mobi.indx, kf8?.fdst, kf8?.skel, kf8?.frag];
    if (palmdoc.compression === 17480) behind.push(mobi.huffcdic);
    return Math.min(present, ...behind.flatMap((index) => (index && index > 1 && index <= present ? [index - 1] : [])));
  }
  async open(file: BookFile | PalmRecords): Promise<MOBI6 | KF8> {
    await super.load(file);
    this.#headers = this.#getHeaders(await super.loadRecord(0));
    this.#resourceStart = this.headers.mobi.resourceStart;
    let isKF8 = this.headers.kf8 !== null;
    if (!isKF8) {
      const boundary = this.headers.exth?.boundary;
      if (boundary != null && boundary < 0xffffffff)
        try {
          // it's a "combo" MOBI/KF8 file; try to open the KF8 part
          const headers = this.#getHeaders(await super.loadRecord(boundary));
          if (!headers.kf8) throw new Error("Combo MOBI has no KF8 header at its boundary");
          this.#headers = headers;
          this.#start = boundary;
          isKF8 = true;
        } catch (e) {
          console.warn(e);
          console.warn("Failed to open KF8; falling back to MOBI");
        }
    }
    await this.#setup();
    return isKF8 ? new KF8(this).init() : new MOBI6(this).init();
  }
  #getHeaders(buf: ArrayBuffer): Headers {
    // Identify the header before trusting its fields: a combo file whose
    // KF8 boundary points at some other record would otherwise read that
    // record's bytes as an "encryption" flag and be reported as DRM.
    if (buf.byteLength < 20 || getString(buf.slice(16, 20)) !== "MOBI") throw new BookParseError("Missing MOBI header");
    const palmdoc = getStruct(PALMDOC_HEADER, buf);
    if (palmdoc.encryption) throw new UnsupportedEncryptionError("MOBI");
    const base = getMOBIHeader(buf);
    const lang = MOBI_LANG[base.localeLanguage];
    const mobi = {
      ...base,
      title: buf.slice(base.titleOffset, base.titleOffset + base.titleLength),
      language: lang?.[base.localeRegion >> 2] ?? lang?.[0] ?? undefined,
    };

    const exth = mobi.exthFlag & 0b100_0000 ? getEXTH(buf.slice(mobi.length + 16), mobi.encoding) : null;
    const kf8 = mobi.version >= 8 && buf.byteLength >= 264 ? getStruct(KF8_HEADER, buf) : null;
    return { palmdoc, mobi, exth, kf8 };
  }
  async #setup() {
    const { palmdoc, mobi } = this.headers;
    this.#decoder = getDecoder(mobi.encoding);
    // `TextEncoder` only supports UTF-8
    // we are only encoding ASCII anyway, so I think it's fine
    this.#encoder = new TextEncoder();

    // READAWARE: a source that reads the file where it is stored decompresses
    // there; it is told how, and no decompressor is built here.
    if (this.records) {
      const { compression } = palmdoc;
      if (compression !== 1 && compression !== 2 && compression !== 17480)
        throw new BookParseError("Unknown MOBI compression type");
      const huff = compression === 17480;
      this.#coding = {
        compression,
        trailingFlags: mobi.trailingFlags,
        // Meaningful only for HUFF/CDIC text; elsewhere the header says "no record".
        huffcdic: huff ? this.#start + mobi.huffcdic : 0,
        numHuffcdic: huff ? mobi.numHuffcdic : 0,
      };
      return;
    }

    // set up decompressor
    const { compression } = palmdoc;
    this.#decompress =
      compression === 1
        ? (bytes) => ({ bytes, damaged: false })
        : compression === 2
          ? decompressPalmDOC
          : compression === 17480
            ? await huffcdic(mobi, this.loadRecord.bind(this))
            : undefined;
    if (!this.#decompress) throw new BookParseError("Unknown MOBI compression type");
  }
  /** READAWARE: reads the book in the encoding it is in, where its header names another. `text` is the book's. */
  settleEncoding(text: Uint8Array) {
    if (this.#decoder.encoding !== "utf-8" && isUTF8(text)) this.#decoder = new TextDecoder();
  }
  decode(...args: Parameters<TextDecoder["decode"]>) {
    return this.#decoder.decode(...args);
  }
  encode(...args: Parameters<TextEncoder["encode"]>) {
    return this.#encoder.encode(...args);
  }
  override loadRecord(index: number) {
    return super.loadRecord(this.#start + index);
  }
  override loadMagic(index: number) {
    return super.loadMagic(this.#start + index);
  }
  async #loadTextRecord(index: number): Promise<TextRecord> {
    if (!this.#decompress) throw new Error("MOBI decompressor is not ready");
    const record = new Uint8Array(await this.loadRecord(index + 1));
    const text = this.#decompress(removeTrailingEntries(record, this.headers.mobi.trailingFlags));
    return this.isCut(this.#start + index + 1) ? { ...text, damaged: true } : text;
  }
  /**
   * READAWARE: a damaged record with as much text as it had. Links and, in KF8,
   * chapters are found by counting the bytes before them, so those behind the
   * damage stay where they are.
   */
  #inItsPlace({ bytes, damaged }: TextRecord, index: number): Uint8Array {
    const { textLength } = this.headers.palmdoc;
    const recordSize = Math.min(
      this.headers.palmdoc.recordSize,
      // However many are damaged, blank space is not more than a book is read for.
      Math.floor(MAX_TEXT_BYTES / this.numTextRecords),
    );
    if (!damaged || !recordSize) return bytes;
    const left = textLength - index * recordSize;
    const size = index === this.numTextRecords - 1 && left > 0 ? Math.min(left, recordSize) : recordSize;
    const whole = new Uint8Array(size).fill(0x20);
    whole.set(bytes.subarray(0, size));
    return whole;
  }
  loadText(index: number): Promise<Uint8Array> {
    return this.loadTexts(index, index).then(([text]) => text);
  }
  /** READAWARE: text records `first..last` in one request where the source reads them together. */
  async loadTexts(first: number, last: number): Promise<Uint8Array[]> {
    if (last < first) return [];
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0)
      throw new RangeError("Record index out of bounds");
    this.checkIndex(this.#start + last + 1);
    let served: TextRecord[] | undefined;
    if (this.records) {
      if (!this.#coding) throw new Error("MOBI decompressor is not ready");
      served = await this.records.loadTextRecords(this.#start + first + 1, this.#start + last + 1, this.#coding);
    }
    const texts: Uint8Array[] = [];
    let total = 0;
    for (let index = first; index <= last; index++) {
      const text = this.#inItsPlace(served ? served[index - first] : await this.#loadTextRecord(index), index);
      if ((total += text.length) > MAX_TEXT_BYTES) throw new BookParseError("The text of the book is too large");
      texts.push(text);
    }
    return texts;
  }
  /** READAWARE: records `first..last` (as `loadRecord` counts them) are about to be read. */
  expectRecords(first: number, last: number) {
    if (last >= first) this.records?.expectRecords(this.#start + first, this.#start + last);
  }
  /** READAWARE: a URL the resource can be loaded from as it is, when the source serves the file. */
  resourceURL(index: number): string | null {
    if (!Number.isSafeInteger(index) || index < 0) return null;
    return this.records?.resourceURL(this.#resourceStart + index) ?? null;
  }
  async loadResource(index: number) {
    this.checkIndex(this.#resourceStart + index);
    // Decoded where the file is read: a font arrives deobfuscated and inflated.
    if (this.records) return this.records.loadResource(this.#resourceStart + index);
    const buf = await super.loadRecord(this.#resourceStart + index);
    const magic = getString(buf.slice(0, 4));
    if (magic === "FONT") return getFont(buf, this.unzlib);
    if (magic === "VIDE" || magic === "AUDI") return buf.slice(12);
    return buf;
  }
  getNCX() {
    const index = this.headers.mobi.indx;
    if (index < 0xffffffff) return getNCX(index, this.loadRecord.bind(this));
  }
  getMetadata(): BookMetadata {
    const { mobi, exth } = this.headers;
    return {
      identifier: mobi.uid.toString(),
      title: unescapeHTML(exth?.title || decodeField(new Uint8Array(mobi.title), mobi.encoding)),
      author: exth?.creator?.map(unescapeHTML),
      publisher: unescapeHTML(exth?.publisher),
      language: exth?.language ?? mobi.language,
      published: exth?.date,
      description: unescapeHTML(exth?.description),
      subject: exth?.subject?.map(unescapeHTML),
      rights: unescapeHTML(exth?.rights),
      contributor: exth?.contributor,
    };
  }
  async getCover() {
    const { exth } = this.headers;
    const offset =
      exth?.coverOffset != null && exth.coverOffset < 0xffffffff
        ? exth.coverOffset
        : exth?.thumbnailOffset != null && exth.thumbnailOffset < 0xffffffff
          ? exth.thumbnailOffset
          : null;
    if (offset != null) {
      const buf = await this.loadResource(offset);
      return new Blob([buf]);
    }
  }
}
