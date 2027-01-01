/**
 * Text in the encodings of before Unicode, which a browser reads and does not
 * write. Each letter is looked up in what the decoder makes of the bytes.
 */
const singleByte = (encoding: string) => {
  const letters = new Map<string, number>();
  const decoder = new TextDecoder(encoding);
  for (let byte = 255; byte >= 0; byte--) letters.set(decoder.decode(Uint8Array.of(byte)), byte);
  return letters;
};
const doubleByte = (encoding: string) => {
  const letters = new Map<string, number>();
  const decoder = new TextDecoder(encoding);
  for (let lead = 0xfe; lead >= 0x81; lead--)
    for (let trail = 0xfe; trail >= 0x40; trail--) {
      const letter = decoder.decode(Uint8Array.of(lead, trail));
      if (Array.from(letter).length === 1 && letter !== "\ufffd") letters.set(letter, (lead << 8) | trail);
    }
  for (let byte = 0; byte < 0x80; byte++) letters.set(String.fromCharCode(byte), byte);
  return letters;
};

const tables = new Map<string, Map<string, number>>();
/** `text` in `encoding`; a letter it does not have becomes a question mark. */
export function encodeLegacy(text: string, encoding: string): Uint8Array {
  let table = tables.get(encoding);
  if (!table) {
    table = /^(windows|koi8|iso|ibm)/.test(encoding) ? singleByte(encoding) : doubleByte(encoding);
    tables.set(encoding, table);
  }
  const bytes: number[] = [];
  for (const letter of text) {
    const code = table.get(letter) ?? 0x3f;
    if (code > 255) bytes.push(code >> 8);
    bytes.push(code & 255);
  }
  return Uint8Array.from(bytes);
}

export const windows1251 = (text: string) => encodeLegacy(text, "windows-1251");
