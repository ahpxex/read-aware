// Rebuilds public/foliate-js/vendor/pdfjs/{text,annotation}_layer_builder.css
// from the official PDF.js *legacy* stylesheet of the pinned `pdfjs-dist`
// (issue #59). Run via `bun run vendor:pdfjs-css` from apps/web; `--check`
// only verifies that the vendored files are what this script would write.
//
// The vendored runtime is PDF.js's legacy build (see VENDOR.md), and its
// stylesheets have to match it. The modern layer stylesheets are written with
// CSS nesting, which Chrome before 112 — the frozen system WebView of Android
// e-readers and tablets without Google Play — drops rule by rule: the text
// layer lost the rules that make its spans transparent and absolutely
// positioned, and every PDF page had its whole text painted over it. The
// legacy build ships the same rules flattened, but only inside its one
// `legacy/web/pdf_viewer.css`, which also carries the full viewer UI. Each
// layer is the contiguous run of top-level blocks that starts with the
// layer's own `.textLayer` / `.annotationLayer` rule and continues while the
// blocks are about that layer — selected by selector, not by line number.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findNestedRules } from "./css-nesting";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vendorDir = resolve(web, "public/foliate-js/vendor/pdfjs");

type Block = { prelude: string; text: string };

/** Top-level blocks of a stylesheet, each with the whitespace that follows it. */
function topLevelBlocks(css: string): Block[] {
  const blocks: Block[] = [];
  let depth = 0;
  let start = -1;
  let preludeEnd = -1;
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i]!;
    if (char === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) throw new Error("Unterminated comment in pdf_viewer.css");
      i = end + 1;
      continue;
    }
    if (depth === 0 && start === -1 && !/\s/.test(char)) start = i;
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== char) j += css[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (char === "{") {
      if (depth === 0) preludeEnd = i;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth < 0) throw new Error("Unbalanced braces in pdf_viewer.css");
      if (depth === 0) {
        let end = i + 1;
        while (end < css.length && /\s/.test(css[end]!)) end += 1;
        blocks.push({ prelude: css.slice(start, preludeEnd).trim(), text: css.slice(start, end) });
        start = -1;
        i = end - 1;
      }
    }
  }
  if (depth !== 0) throw new Error("Unbalanced braces in pdf_viewer.css");
  return blocks;
}

/** The run of blocks for `layer` (`textLayer` / `annotationLayer`). */
function layerRun(blocks: Block[], layer: string): { from: number; to: number } {
  const from = blocks.findIndex((block) => block.prelude === `.${layer}`);
  if (from === -1) throw new Error(`pdf_viewer.css has no top-level .${layer} rule`);
  const mentions = new RegExp(`\\.${layer}(?![\\w-])`);
  let to = from;
  while (to < blocks.length && mentions.test(blocks[to]!.text)) to += 1;
  return { from, to };
}

const licenseOf = (css: string): string => {
  const match = /^\/\*[\s\S]*?\*\//.exec(css);
  if (!match?.[0].includes("Licensed under the Apache License"))
    throw new Error("pdf_viewer.css lost its license header");
  return match[0];
};

/** The two layer stylesheets for the pinned pdfjs-dist, keyed by file name. */
export function pdfjsLayerStylesheets(): Map<string, string> {
  const manifest = JSON.parse(readFileSync(resolve(web, "package.json"), "utf8")) as {
    devDependencies: Record<string, string>;
  };
  const version = manifest.devDependencies["pdfjs-dist"];
  if (!version) throw new Error("pdfjs-dist is not an apps/web devDependency");
  // The stylesheets must come from the same PDF.js as the vendored runtime.
  const runtime = /pdfjsVersion = (\S+)/.exec(readFileSync(resolve(vendorDir, "pdf.mjs"), "utf8"))?.[1];
  if (runtime !== version)
    throw new Error(`vendored pdf.mjs is PDF.js ${runtime ?? "(unknown)"}, but pdfjs-dist is pinned to ${version}`);
  const installed = JSON.parse(readFileSync(Bun.resolveSync("pdfjs-dist/package.json", web), "utf8")) as {
    version: string;
  };
  if (installed.version !== version)
    throw new Error(`installed pdfjs-dist is ${installed.version}, expected ${version}; run bun install`);

  const sourcePath = Bun.resolveSync("pdfjs-dist/legacy/web/pdf_viewer.css", web);
  const source = readFileSync(sourcePath, "utf8");
  const blocks = topLevelBlocks(source);
  const text = layerRun(blocks, "textLayer");
  const annotation = layerRun(blocks, "annotationLayer");
  // pdf_viewer.css imports text_layer_builder.css, then annotation_layer_builder.css.
  if (text.to !== annotation.from)
    throw new Error("pdf_viewer.css no longer places the annotation layer right after the text layer; review the cut");

  const license = licenseOf(source);
  const output = new Map<string, string>();
  for (const [file, run] of [
    ["text_layer_builder.css", text],
    ["annotation_layer_builder.css", annotation],
  ] as const) {
    const css = blocks
      .slice(run.from, run.to)
      .map((block) => block.text)
      .join("")
      .trimEnd();
    const nested = findNestedRules(css);
    if (nested.length) throw new Error(`${file}: the legacy stylesheet still nests \`${nested[0]!.selector}\``);
    const banner =
      `/* PDF.js ${version} — the ${file.replace(".css", "")} rules of the official legacy\n` +
      ` * stylesheet (pdfjs-dist/legacy/web/pdf_viewer.css), flattened for engines\n` +
      ` * without CSS nesting (issue #59).\n` +
      ` * Regenerate: bun run vendor:pdfjs-css (apps/web/scripts/vendor-pdfjs-css.ts) */\n`;
    output.set(file, `${license}\n\n${banner}\n${css}\n`);
  }
  return output;
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  let stale = 0;
  for (const [file, css] of pdfjsLayerStylesheets()) {
    const path = resolve(vendorDir, file);
    if (check) {
      let current = "";
      try {
        current = readFileSync(path, "utf8");
      } catch {
        // A missing file is reported as stale below.
      }
      if (current !== css) {
        stale += 1;
        console.error(`${file} is stale; run bun run vendor:pdfjs-css`);
      }
    } else {
      writeFileSync(path, css);
      console.log(`wrote ${path} (${Buffer.byteLength(css)} bytes)`);
    }
  }
  if (stale) process.exit(1);
}
