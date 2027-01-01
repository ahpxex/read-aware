import { describe, expect, test } from "bun:test";
import { decodeTextBook, decodeTextStretch } from "./text-decoding";

const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (bytes: string) => new Uint8Array(Buffer.from(bytes.replace(/\s/gu, ""), "hex"));

/** 「海是一面镜子」 in GB18030, 「海是一面鏡子」 in Big5. */
const GBK = hex("baa3 cac7 d2bb c3e6 beb5 d7d3");
const BIG5 = hex("aefc ac4f a440 adb1 c3e8 a46c");

describe("decodeTextBook", () => {
  test("UTF-8 is UTF-8 whatever it holds", () => {
    for (const text of [
      // Paragraphs indented with no-break spaces, as text copied from a web page is.
      "\u00a0\u00a0\u00a0\u00a0He left.\n\u00a0\u00a0\u00a0\u00a0She stayed.\n",
      "\u00a0\u00a0他走了。\n\u00a0\u00a0她留下。\n",
      // Characters an earlier conversion lost, and a font's own.
      "na\ufffdve caf\ufffd",
      "\ue000\ue001 一",
    ])
      expect(decodeTextBook(utf8(text))).toBe(text);
  });

  test("the encodings Chinese files come in", () => {
    expect(decodeTextBook(GBK)).toBe("海是一面镜子");
    expect(decodeTextBook(new Uint8Array([...utf8("\ufeff海")]))).toBe("海");
  });
});

describe("decodeTextStretch", () => {
  /** The whole file read `size` bytes at a time, as read_file is called. */
  const readBy = (size: number, file: Uint8Array) => {
    let text = "";
    for (let offset = 0; offset < file.length; ) {
      const stretch = file.subarray(offset, offset + size);
      const read = decodeTextStretch(file.subarray(0, size), stretch, {
        first: offset === 0,
        last: offset + size >= file.length,
      });
      expect(read?.bytes).toBeGreaterThan(0);
      text += read!.text;
      offset += read!.bytes;
    }
    return text;
  };

  test("a file reads the same in pieces as whole, in every encoding", () => {
    const repeat = (bytes: Uint8Array) => new Uint8Array(Array.from({ length: 40 }, () => [...bytes, 0x0a]).flat());
    for (const size of [7, 16, 33]) {
      expect(readBy(size, repeat(GBK))).toBe("海是一面镜子\n".repeat(40));
      expect(readBy(size, repeat(utf8("海 is 🌊")))).toBe("海 is 🌊\n".repeat(40));
    }
    expect(readBy(64, repeat(BIG5))).toBe(decodeTextBook(repeat(BIG5)));
  });

  test("English first and Chinese later is still read as what it is", () => {
    const file = new Uint8Array([...utf8("Title: The Sea\n\n"), ...GBK]);
    expect(readBy(16, file)).toBe("Title: The Sea\n\n海是一面镜子");
  });

  test("what is not text is refused, from its start or from its middle", () => {
    const png = hex("89504e47 0d0a1a0a 0000000d 49484452");
    const whole = { first: true, last: true };
    expect(decodeTextStretch(png, png, whole)).toBeNull();
    expect(decodeTextStretch(png, utf8("IHDR"), { first: false, last: true })).toBeNull();
    expect(decodeTextStretch(new Uint8Array(2), new Uint8Array(2), whole)).toBeNull();
  });

  test("a stretch that starts inside a character is refused and not answered as nonsense", () => {
    const file = utf8("海是一面镜子");
    expect(decodeTextStretch(file, file.subarray(1), { first: false, last: true })).toBeNull();
  });
});
