// READAWARE: the text of an archive's document, in whatever encoding it was written.
//
// EPUB allows UTF-8 and UTF-16. Old converters also left files in the encoding
// of the country they worked in, which the file declares; and files that were
// converted since still declare what they once were. So bytes that are UTF-8
// are read as UTF-8 whatever they say, and the declaration counts only for the
// rest. `BookArchive::read_text` (crates/store) reads an entry the same way.

/** Where a document names its encoding: an XML declaration, a `<meta>` of HTML, a stylesheet's first rule. */
const DECLARATION = /(?:encoding\s*=|charset\s*=|@charset)\s*["']?\s*([\w.:-]+)/i;
const DECLARATION_BYTES = 1024;

const decodes = (bytes: Uint8Array, encoding: string, fatal = false): string | null => {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    return null;
  }
};

/** UTF-16 tells itself by its mark, or by the `<` every markup starts with. */
function utf16(bytes: Uint8Array): string | null {
  const [first, second] = bytes;
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) return "utf-16le";
  if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) return "utf-16be";
  return null;
}

/** The text, when the bytes or what they declare tell how to read them; null when neither does. */
export function declaredEntryText(bytes: Uint8Array): string | null {
  const wide = utf16(bytes);
  if (wide) return new TextDecoder(wide).decode(bytes);
  const text = decodes(bytes, "utf-8", true);
  if (text !== null) return text;
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, DECLARATION_BYTES));
  const declared = DECLARATION.exec(head)?.[1];
  // A document that could be read for its declaration is not in UTF-16.
  return declared && !/^utf-?16/i.test(declared) ? decodes(bytes, declared) : null;
}

export const decodeEntryText = (bytes: Uint8Array): string =>
  declaredEntryText(bytes) ?? new TextDecoder().decode(bytes);
