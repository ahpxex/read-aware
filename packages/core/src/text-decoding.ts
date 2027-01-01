/**
 * A text file as a string: a book, or a file the reader shows the assistant.
 * `text-encoding.ts` tells which encoding it is in, which it does not say.
 */
import { detectTextEncoding } from "./text-encoding";

/** Decode a plain-text book. Bytes that are no character are replaced, never refused: a book always opens. */
export function decodeTextBook(bytes: Uint8Array): string {
  // A NUL is no text; some converters end lines with one.
  return new TextDecoder(detectTextEncoding(bytes)).decode(bytes).replaceAll("\0", "");
}

/** No character of any of these encodings is longer. */
const LONGEST_CHARACTER = 4;
/** What no text holds: the control characters other than tabs, line breaks and page breaks. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it looks for
const NOT_TEXT = /[\u0000-\u0008\u000b\u000e-\u001a\u001c-\u001f]/;

/** The whole characters of a stretch that starts at one and may end inside another, and how many bytes they are. */
function decodeWhole(stretch: Uint8Array, encoding: string, last: boolean): { text: string; bytes: number } {
  const decode = (bytes: Uint8Array, stream = false) =>
    new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes, { stream });
  if (!last) {
    // A stream keeps back the character it ends in.
    const text = decode(stretch, true);
    for (let cut = 0; cut < LONGEST_CHARACTER; cut++) {
      const bytes = Math.max(0, stretch.length - cut);
      if (decode(stretch.subarray(0, bytes)) === text) return { text, bytes };
    }
  }
  return { text: decode(stretch), bytes: stretch.length };
}

/** Whether a later stretch starts inside a UTF-8 character: it would pass for another encoding, as nonsense. */
function startsInsideUtf8(stretch: Uint8Array): boolean {
  const inside = stretch.findIndex((byte) => byte < 0x80 || byte > 0xbf);
  if (inside <= 0 || inside >= LONGEST_CHARACTER) return false;
  const rest = stretch.subarray(inside);
  return rest.some((byte) => byte >= 0x80) && detectTextEncoding(rest, { cut: true }) === "utf-8";
}

/**
 * One stretch of a text file read in pieces: its text, and how many bytes that
 * took, which is where the next stretch starts. Null when it is not text.
 *
 * `head` is the start of the file. It settles the encoding, so that every
 * stretch is read in the same one; only when it is plain ASCII, which nearly
 * all of them share, does the stretch itself decide.
 */
export function decodeTextStretch(
  head: Uint8Array,
  stretch: Uint8Array,
  { first, last }: { first: boolean; last: boolean },
): { text: string; bytes: number } | null {
  let encoding = detectTextEncoding(head, { cut: true });
  // A file that starts with a control character holds no text, however much of a later stretch would decode.
  if (NOT_TEXT.test(decodeWhole(head, encoding, false).text)) return null;
  if (!encoding.startsWith("utf-16")) {
    if (!first && startsInsideUtf8(stretch)) return null;
    if (head.every((byte) => byte < 0x80)) encoding = detectTextEncoding(stretch, { cut: true });
  }
  const read = decodeWhole(stretch, encoding, last);
  if (NOT_TEXT.test(read.text)) return null;
  return first && read.text.startsWith("\ufeff") ? { ...read, text: read.text.slice(1) } : read;
}
