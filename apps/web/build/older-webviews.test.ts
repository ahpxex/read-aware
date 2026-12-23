import { expect, test } from "bun:test";
import postcss from "postcss";
import { olderWebViews } from "./older-webviews";

const css = async (source: string) =>
  (await postcss(olderWebViews()).process(source, { from: undefined })).css.replace(/\s+/g, " ").trim();

test("palette colours are written in sRGB", async () => {
  const out = await css(":root { --color-stone-300: oklch(86.9% 0.005 56.366); }");
  expect(out).toBe(":root { --color-stone-300: rgb(214, 211, 209); }");
});

test("a moved element gets an equivalent transform, only where the property is missing", async () => {
  const out = await css(".a { translate: var(--tw-translate-x) var(--tw-translate-y); } .b { scale: .985; }");
  expect(out).toContain(
    "@supports not (translate: none) { .a { --ra-older-translate: translate(var(--tw-translate-x), var(--tw-translate-y));" +
      " transform: var(--ra-older-translate, ) var(--ra-older-rotate, ) var(--ra-older-scale, ); } }",
  );
  expect(out).toContain("--ra-older-scale: scale(.985);");
  expect(out).toContain('@property --ra-older-translate { syntax: "*"; inherits: false; }');
  // The original stays for the engines that have it, ahead of the fallback.
  expect(out.indexOf(".a { translate:")).toBe(0);
});

test("a transition of the moved property animates the transform instead", async () => {
  const out = await css(".a { transition-property: opacity, translate, scale; }");
  expect(out).toContain("@supports not (translate: none) { .a { transition-property: opacity, transform; } }");
  expect(await css(".b { transition-property: opacity, transform; }")).not.toContain("@supports");
});

test("viewport units get a plain fallback before them, once", async () => {
  expect(await css(".a { max-height: calc(100dvh - 3rem); }")).toBe(
    ".a { max-height: calc(100vh - 3rem); max-height: calc(100dvh - 3rem); }",
  );
  const written = ".a { height: 90vh; height: 100dvh; }";
  expect(await css(written)).toBe(written);
});

test("an empty fallback is written with the space older engines need", async () => {
  expect(await css(".a { filter: var(--tw-blur,) var(--tw-invert,); color: var(--b,red); }")).toBe(
    ".a { filter: var(--tw-blur, ) var(--tw-invert, ); color: var(--b,red); }",
  );
});

test("styles that need nothing are left alone", async () => {
  const source = ".a { transform: translateX(1px); color: #fff; height: 100vh; }";
  expect(await css(source)).toBe(source);
});
