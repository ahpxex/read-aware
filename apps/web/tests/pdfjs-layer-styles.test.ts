import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { findNestedRules } from "../scripts/css-nesting";
import { pdfjsLayerStylesheets } from "../scripts/vendor-pdfjs-css";

const vendored = (file: string) =>
  readFileSync(new URL(`../public/foliate-js/vendor/pdfjs/${file}`, import.meta.url), "utf8");

// Issue #59: the layer stylesheets reach the webview verbatim, and Chrome
// before 112 drops nested rules — the text layer then paints its text over
// the page.
describe("vendored PDF.js layer stylesheets", () => {
  test("are the legacy build's rules for the pinned pdfjs-dist", () => {
    for (const [file, css] of pdfjsLayerStylesheets()) expect(vendored(file)).toBe(css);
  });

  test("keep the text layer's spans transparent and absolutely positioned without nesting", () => {
    const css = vendored("text_layer_builder.css");
    expect(findNestedRules(css)).toEqual([]);
    expect(findNestedRules(vendored("annotation_layer_builder.css"))).toEqual([]);
    const spans = /\.textLayer :is\(span,\s*br\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(spans).toMatch(/color:\s*transparent/);
    expect(spans).toMatch(/position:\s*absolute/);
  });
});
