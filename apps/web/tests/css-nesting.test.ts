import { describe, expect, test } from "bun:test";
import { embeddedStylesheets, findNestedRules } from "../scripts/css-nesting";

const selectors = (css: string) => findNestedRules(css).map((rule) => rule.selector);

describe("findNestedRules", () => {
  test("reports style rules nested in style rules, with or without `&`", () => {
    const css = `.textLayer {
      position: absolute;
      &.highlighting { touch-action: none; }
      :is(span, br) { color: transparent; }
      > :not(.markedContent) { z-index: 1; }
      span[role="img"] { cursor: default; }
    }`;
    expect(selectors(css)).toEqual(["&.highlighting", ":is(span, br)", "> :not(.markedContent)", 'span[role="img"]']);
    expect(findNestedRules(css)[0]).toMatchObject({ parent: ".textLayer", line: 3 });
  });

  test("reports conditional group rules nested in a style rule, and what they nest", () => {
    const css = "#top { --a: 1; @container (orientation: portrait) { & { --a: 2; } } }";
    expect(selectors(css)).toEqual(["@container (orientation: portrait)"]);
  });

  test("accepts flat CSS, including style rules inside at-rules", () => {
    const css = `/* { not a block } */
      .a { color: red; }
      @media screen and (forced-colors: active) { .a .b { color: CanvasText; } }
      @supports (color: color-mix(in srgb, red, blue)) { .c { color: red; } }
      @keyframes spin { from { rotate: 0deg; } to { rotate: 1turn; } }
      .textLayer :is(span, br) { color: transparent; }
      .d::before { content: "{ }"; background: url("data:image/svg+xml,<svg style='a{b:c}'/>"); }`;
    expect(findNestedRules(css)).toEqual([]);
  });

  test("counts lines through comments and strings", () => {
    const css = '/* one\ntwo */\n.a { content: "x\\\ny";\n  .b { color: red; } }';
    expect(findNestedRules(css)).toEqual([{ line: 5, selector: ".b", parent: ".a" }]);
  });
});

describe("embeddedStylesheets", () => {
  test("extracts every <style> body of an HTML template", () => {
    const html = '<!doctype html><style>.a { color: red; }</style><div></div><style media="print">.b{}</style>';
    expect(embeddedStylesheets(html)).toEqual([".a { color: red; }", ".b{}"]);
  });

  test("takes a bare stylesheet, as passed to replaceSync", () => {
    const css = `:host {
            width: 100%;
        }`;
    expect(embeddedStylesheets(css)).toEqual([css]);
    expect(embeddedStylesheets("@media print { .a { color: red; } }")).toHaveLength(1);
    expect(embeddedStylesheets(':host([flow="scrolled"]) #c { overflow: auto; }')).toHaveLength(1);
  });

  test("ignores strings that are not stylesheets", () => {
    for (const text of [
      '{"a":{"b":1}}',
      "if (a) { b: for (;;) { break b; } }",
      "Select {count} books",
      "function f(a) { return a; }",
      "<div>{text}</div>",
    ])
      expect(embeddedStylesheets(text)).toEqual([]);
  });
});
