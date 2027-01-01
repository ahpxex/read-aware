import { isPicture } from "@foliate/comic-pages";
import type { BookFile } from "@foliate/book";
import type { BookFormat } from "./library-types";
import { readPalmDocFormat } from "./palmdb-header";

/** How far into a ZIP its first files are looked at. */
const ZIP_HEAD_BYTES = 64 * 1024;

/**
 * Detect a book's format from its leading bytes.
 *
 * Some files have no name that says what they are — most notably Android SAF
 * picks, where the dialog returns an opaque `content://` URI — and others have
 * the wrong one (`settleFormat`). Returns `null` when the bytes match no
 * supported format. The native import decides the same way
 * (`crates/store/src/book_format.rs`).
 */
export async function sniffBookFormat(file: BookFile): Promise<BookFormat | null> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  if (head.length < 8) return null;

  const ascii = new TextDecoder("latin1").decode(head);

  // PDF — the spec allows junk before the header, within the first 1024 bytes.
  if (ascii.slice(0, 1024).includes("%PDF-")) return "pdf";

  if (ascii.startsWith(ZIP_ENTRY)) return zipFormat(new Uint8Array(await file.slice(0, ZIP_HEAD_BYTES).arrayBuffer()));

  // RAR, 7z and tar: comic archives are the only such files this app reads.
  if (ascii.startsWith("Rar!")) return "cbr";
  if (ascii.startsWith("7z\xbc\xaf\x27\x1c")) return "cb7";
  if (ascii.slice(257, 262) === "ustar") return "cbt";

  // PalmDB: the type/creator code sits at offset 60. "BOOKMOBI" covers both
  // MOBI 6 and the KF8 (AZW3) family, so the record-0 headers decide which one
  // this actually is. "TEXtREAd" is PalmDOC, which the MOBI loader accepts.
  const palmType = ascii.slice(60, 68);
  if (palmType === "BOOKMOBI") return readPalmDocFormat(file, head);
  if (palmType === "TEXtREAd") return "mobi";

  // Text in UTF-16 says so; what it is shows once it is text.
  const wide =
    head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : null;
  if (!wide) return textFormat(head, ascii);
  const text = new TextEncoder().encode(new TextDecoder(wide).decode(head.subarray(0, head.length & ~1)));
  return textFormat(text, new TextDecoder("latin1").decode(text));
}

function textFormat(head: Uint8Array, ascii: string): BookFormat | null {
  // Bare FictionBook XML (optionally after a BOM / XML declaration).
  if (/[<:]FictionBook/.test(ascii)) return "fb2";

  // RTF is 7-bit text that opens with its own group: `{\rtf1`.
  if (/^(?:\xef\xbb\xbf)?[\t\n\f\r ]*\{\\rtf/.test(ascii)) return "rtf";

  // Plain text, Markdown and single-file HTML carry no magic number. HTML is
  // recognized by its markup; text is whatever decodes cleanly as UTF-8 prose,
  // Markdown included: only its extension tells it apart.
  return sniffTextualFormat(head, ascii);
}

const ZIP_ENTRY = "PK\x03\x04";

/**
 * What a ZIP holds, told by the names its first files bring with them. EPUB and
 * OpenDocument mean to be told by a first file called `mimetype`; packers put
 * it anywhere, or leave it out.
 */
function zipFormat(head: Uint8Array): BookFormat | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  // A letter for every byte: the decoder called latin1 is that of Windows, which reads the same letters here.
  const ascii = new TextDecoder("latin1").decode(head);
  const names: string[] = [];
  for (let at = 0; at >= 0; at = ascii.indexOf(ZIP_ENTRY, at + 1)) {
    // A local file header is 30 bytes before its name.
    if (at + 30 > head.length) break;
    const start = at + 30 + view.getUint16(at + 26, true);
    if (start > head.length) break;
    const name = new TextDecoder().decode(head.subarray(at + 30, start));
    if (name === "mimetype") {
      const from = start + view.getUint16(at + 28, true);
      const data = ascii.slice(from, from + 128);
      if (data.startsWith("application/epub+zip")) return "epub";
      // Its size is the length of its name alone: a template's goes on.
      if (data.startsWith("application/vnd.oasis.opendocument")) {
        const size = view.getUint32(at + 18, true);
        return data.slice(0, size) === "application/vnd.oasis.opendocument.text" ? "odt" : null;
      }
    }
    names.push(name.toLowerCase().replaceAll("\\", "/"));
  }
  if (names.some((name) => name.endsWith("meta-inf/container.xml") || name.endsWith(".opf"))) return "epub";
  if (names.includes("word/document.xml")) return "docx";
  if (names.some((name) => name.endsWith(".fb2"))) return "fb2";
  if (names.some(isPicture) && !names.some((name) => /\.(?:x?html|htm|ncx|css)$/.test(name))) return "cbz";
  return null;
}

/**
 * The format of a file whose name says one thing and whose bytes another.
 *
 * Files are renamed, and saved under the name of what they should have been. A
 * container shows what it is in its first bytes, and nothing opens it as
 * anything else, so there the bytes are right. Text is text: whether it is
 * Markdown or a page of HTML is for its name to say. A name of a container over
 * plain text or HTML is a download that brought something else. `settle_format`
 * (crates/store) is the same rule.
 */
export function settleFormat(named: BookFormat | null, sniffed: BookFormat | null): BookFormat | null {
  if (!named || !sniffed) return named ?? sniffed;
  return NAME_DECIDES[named]?.includes(sniffed) ? named : sniffed;
}

/** What the bytes may look like where the name still says what the file is. */
const NAME_DECIDES: Partial<Record<BookFormat, readonly BookFormat[]>> = {
  // What the two are called by is a matter of taste, and the engine asks neither.
  mobi: ["azw3"],
  azw3: ["mobi"],
  // An article on PDF may begin with what a PDF begins with.
  txt: ["html", "fb2", "pdf"],
  md: ["txt", "html", "fb2", "pdf"],
  html: ["txt", "fb2", "pdf"],
  // What an FB2 begins with may come late, or in an encoding the sniffer does not read.
  fb2: ["txt"],
  // Pictures are seen first in any archive that has them.
  epub: ["cbz"],
  docx: ["cbz"],
  odt: ["cbz"],
};

/** HTML/XHTML markup within the head window, ignoring leading whitespace/BOM. */
function looksLikeHtml(ascii: string): boolean {
  const start = ascii.slice(0, 1024).toLowerCase();
  return (
    start.includes("<!doctype html") || start.includes("<html") || (start.includes("<head") && start.includes("<body"))
  );
}

function sniffTextualFormat(head: Uint8Array, ascii: string): BookFormat | null {
  if (looksLikeHtml(ascii)) return "html";

  // Valid UTF-8 with no control bytes other than the usual whitespace reads as
  // plain text. A truncated multi-byte sequence at the window edge would fail
  // the strict decode, so the last few bytes are dropped before decoding.
  const trimmed = head.subarray(0, Math.max(0, head.length - 4));
  if (trimmed.length < 4) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(trimmed);
    if (!text.trim()) return null;
    for (const char of text) {
      const code = char.codePointAt(0)!;
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return null;
    }
    return "txt";
  } catch {
    return null;
  }
}
