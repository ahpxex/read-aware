import { expect, test } from "bun:test";
import { decodeAddress, decodeName } from "@foliate/escapes";
import { hrefMatches } from "@/features/reader/lib/epub-utils";

test("what a percent sign escapes is decoded, and one that escapes nothing stays", () => {
  for (const [written, name] of [
    ["%E7%AC%AC%201.xhtml", "第 1.xhtml"],
    ["100%.xhtml", "100%.xhtml"],
    ["100%25.xhtml", "100%.xhtml"],
    ["100%%20sure.xhtml", "100% sure.xhtml"],
    ["50%zz", "50%zz"],
    ["%", "%"],
    // Latin-1 escapes are of no UTF-8.
    ["caf%E9.xhtml", "caf%E9.xhtml"],
  ]) {
    expect(decodeAddress(written!)).toBe(name!);
    expect(decodeName(written!)).toBe(name!);
  }
  // An address keeps the escape of what would end its path.
  expect(decodeAddress("a%23b")).toBe("a%23b");
  expect(decodeName("a%23b")).toBe("a#b");
});

test("a chapter whose name has a bare percent sign is found by its link", () => {
  expect(hrefMatches("OEBPS/100%.xhtml#50%", "100%25.xhtml")).toBe(true);
});
