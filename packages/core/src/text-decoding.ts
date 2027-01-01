/**
 * Decode a plain-text file, a book or one the reader shows the assistant, to a string.
 *
 * Text files carry no encoding declaration, and the ones people actually own
 * are not all UTF-8 — Chinese TXT books are routinely GB18030 or Big5, and
 * older Western ones are single-byte code pages. Guessing wrong does not fail
 * loudly; it produces a whole book of mojibake. So each candidate encoding is
 * tried in strict mode and the first one that decodes cleanly wins, with a
 * lossy Latin-1 pass as the last resort so a book always opens.
 */

/** Byte-order marks decide the encoding outright — no guessing needed. */
const BOMS: { bytes: number[]; encoding: string }[] = [
  { bytes: [0xef, 0xbb, 0xbf], encoding: "utf-8" },
  { bytes: [0xff, 0xfe], encoding: "utf-16le" },
  { bytes: [0xfe, 0xff], encoding: "utf-16be" },
];

/**
 * GB18030 covers GBK and GB2312 (it is a strict superset), so one candidate
 * serves every mainland-Chinese file. Big5 follows for traditional Chinese,
 * then Shift_JIS and EUC-KR. Strict decoding rejects the wrong ones: these
 * multi-byte schemes have illegal byte sequences that a mismatched file hits
 * almost immediately.
 */
const CANDIDATE_ENCODINGS = ["utf-8", "gb18030", "big5", "shift_jis", "euc-kr"];

/** The encoding a byte-order mark names. */
const declaredEncoding = (bytes: Uint8Array): string | undefined =>
  BOMS.find(({ bytes: bom }) => bom.every((byte, index) => bytes[index] === byte))?.encoding;

export function decodeTextBook(bytes: Uint8Array): string {
  const declared = declaredEncoding(bytes);
  if (declared) return stripBom(decodeOrNull(bytes, declared) ?? decodeLossy(bytes));

  for (const encoding of CANDIDATE_ENCODINGS) {
    const decoded = decodeOrNull(bytes, encoding);
    if (decoded != null && isBelievable(decoded, encoding)) return decoded;
  }

  return decodeLossy(bytes);
}

function decodeOrNull(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

function decodeLossy(bytes: Uint8Array): string {
  return new TextDecoder("windows-1252").decode(bytes);
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

/**
 * UTF-8 proves itself: bytes of another encoding do not happen to follow its
 * rules for a whole text. So what it decodes to is right even when it is full
 * of no-break spaces (text copied from a web page), private-use characters or
 * the replacement characters of an earlier wrong conversion. Judged by those,
 * such a file would be read as GB18030, a 聽 for every space.
 */
const isBelievable = (decoded: string, encoding: string) => encoding === "utf-8" || !looksLikeMojibake(decoded);

/**
 * A legacy CJK file can decode "successfully" as another CJK encoding while
 * producing nothing but rare ideographs and private-use characters. Real prose
 * in any language keeps a substantial share of ASCII (spaces, digits,
 * punctuation) or of common CJK; a page of replacement/private-use characters
 * means the candidate was wrong.
 */
function looksLikeMojibake(value: string): boolean {
  const sample = value.slice(0, 4096);
  if (!sample) return false;
  let suspicious = 0;
  for (const char of sample) {
    const code = char.codePointAt(0)!;
    if (code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff) || (code >= 0x0080 && code <= 0x00a0)) {
      suspicious++;
    }
  }
  return suspicious > sample.length * 0.02;
}

/** No character of any of these encodings is longer. */
const LONGEST_CHARACTER = 4;
/** What no text holds: the control characters other than tabs, line breaks and page breaks. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it looks for
const NOT_TEXT = /[\u0000-\u0008\u000b\u000e-\u001a\u001c-\u001f]/;

/** The whole characters of a stretch that starts at one and may end inside another. */
function decodeWhole(bytes: Uint8Array, encoding: string, last: boolean) {
  for (let cut = 0; cut < (last ? 1 : LONGEST_CHARACTER); cut++) {
    const text = decodeOrNull(bytes.subarray(0, bytes.length - cut), encoding);
    if (text !== null) return { text, bytes: bytes.length - cut };
  }
  return null;
}

/**
 * One stretch of a text file read in pieces: its text, and how many bytes that
 * took, which is where the next stretch starts. Null when it is not text.
 *
 * `head` is the start of the file. It settles the encoding, so that every
 * stretch is read in the same one; only when it is plain ASCII, which all of
 * these share, does the stretch itself decide.
 */
export function decodeTextStretch(
  head: Uint8Array,
  stretch: Uint8Array,
  { first, last }: { first: boolean; last: boolean },
): { text: string; bytes: number } | null {
  const read = (encoding: string) => {
    const decoded = decodeWhole(stretch, encoding, last);
    if (!decoded || NOT_TEXT.test(decoded.text)) return null;
    return first ? { ...decoded, text: stripBom(decoded.text) } : decoded;
  };
  const declared = declaredEncoding(head);
  if (declared) return read(declared);
  // In all the others a control byte is that character, so a file that starts with one holds no text,
  // however much of a later stretch would decode.
  if (NOT_TEXT.test(decodeLossy(head))) return null;
  const ascii = head.every((byte) => byte < 0x80);
  // A stretch that starts inside a UTF-8 character would pass for another encoding, as nonsense.
  const inside = stretch.findIndex((byte) => byte < 0x80 || byte > 0xbf);
  if (!first && inside > 0 && inside < LONGEST_CHARACTER) {
    const rest = decodeWhole(stretch.subarray(inside), "utf-8", last);
    if (rest && rest.text.length < rest.bytes) return null;
  }
  const suits = (bytes: Uint8Array, encoding: string) => {
    const decoded = decodeWhole(bytes, encoding, false);
    return decoded !== null && isBelievable(decoded.text, encoding);
  };
  const encoding = CANDIDATE_ENCODINGS.find((candidate) => suits(ascii ? stretch : head, candidate));
  return read(encoding ?? "windows-1252");
}
