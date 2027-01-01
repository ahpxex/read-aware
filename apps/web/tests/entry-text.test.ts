import { expect, test } from "bun:test";
import { entryFinder } from "@foliate/entry-names.js";
import { decodeEntryText } from "@foliate/entry-text.js";

const bytes = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
const utf16 = (text: string, big: boolean) => {
  const out = new DataView(new ArrayBuffer(text.length * 2));
  for (let at = 0; at < text.length; at++) out.setUint16(at * 2, text.charCodeAt(at), !big);
  return new Uint8Array(out.buffer);
};

// The same bytes and answers as `text_is_read_in_the_encoding_it_was_written_in` (crates/store, book_archive.rs).
test("a document is read in the encoding it was written in", () => {
  for (const big of [false, true]) {
    expect(decodeEntryText(utf16("\ufeff<p>中</p>", big))).toBe("<p>中</p>");
    expect(decodeEntryText(utf16("<p>中</p>", big))).toBe("<p>中</p>");
  }
  const gbk = "<p>\xd6\xd0\xce\xc4</p>";
  expect(decodeEntryText(bytes(`<?xml version='1.0' encoding='gb2312'?>${gbk}`))).toEndWith("<p>中文</p>");
  expect(decodeEntryText(bytes(`<meta content='text/html; charset=GBK'>${gbk}`))).toEndWith("<p>中文</p>");
  expect(decodeEntryText(bytes("<p>\xd6\xd0</p>"))).toBe("<p>\ufffd\ufffd</p>");
  // Converted since, with the declaration left as it was.
  const converted = "<?xml version='1.0' encoding='gb2312'?><p>中文</p>";
  expect(decodeEntryText(new TextEncoder().encode(converted))).toBe(converted);
  // An encoding nobody knows, and one the document cannot be in.
  expect(decodeEntryText(bytes("<?xml encoding='none'?>\xe9"))).toEndWith("\ufffd");
  expect(decodeEntryText(bytes("<?xml encoding='utf-16'?>\xe9"))).toEndWith("\ufffd");
});

test("an entry is found however the book writes its name", () => {
  const find = entryFinder([
    "OPS\\Text\\one.xhtml",
    "OPS/Cafe\u0301.xhtml",
    "OPS/a b.xhtml",
    "OPS/100%.xhtml",
    "ops/Same.xhtml",
    "OPS/same.xhtml",
  ]);
  expect(find("OPS/text/One.XHTML")).toBe("OPS\\Text\\one.xhtml");
  expect(find("OPS/Caf\u00e9.xhtml")).toBe("OPS/Cafe\u0301.xhtml");
  expect(find("/OPS/a%20b.xhtml")).toBe("OPS/a b.xhtml");
  expect(find("./OPS/100%.xhtml")).toBe("OPS/100%.xhtml");
  // The name itself comes before one that is like it.
  expect(find("OPS/same.xhtml")).toBe("OPS/same.xhtml");
  expect(find("OPS/gone.xhtml")).toBeUndefined();
});
