/**
 * The reader's typography on random pages: any book markup and publisher
 * stylesheet, any settings, any window, set by the real paginator and measured.
 * Each check is a rule the reader keeps for every book, not a picture of one.
 *
 * A failure prints its seed and its shrunk page. `--cases=` runs longer and
 * `--seed=` runs the same pages again (see scripts/run-runtime-regressions.ts).
 */
import fc from "fast-check";
import type { Paginator } from "@foliate/paginator";
import {
  buildReaderContentCss,
  layoutForReadingMode,
  readerLayoutAttributes,
  readerTextMargins,
  resolveReaderTypography,
} from "@/features/settings/lib/reader-css";
import {
  READER_PAGE_MARGINS,
  type ReaderFontFamily,
  type ReaderSettings,
} from "@/features/settings/lib/reader-settings";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";
import { markReaderJustified, markReaderScript } from "@/features/reader/lib/reader-document-layout";
import {
  isAlphabet,
  presetSettings,
  readerSettings,
  type Script,
  script,
  typographyRuns,
  writing,
} from "@tests/helpers/reader-typography-arbitrary";

type Result = { name: string; passed: boolean; details?: string };

const PICTURE = (width: number, height: number) =>
  `<img width="${width}" height="${height}" alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'/%3E">`;

/** What publishers' stylesheets do to the elements these rules are about. */
const PUBLISHER_CSS = [
  "p { margin: 0; text-align: justify; }",
  "p { text-align: left; line-height: 1; }",
  "body { width: 480px; margin: 3em 5em; padding: 2em; }",
  "p { widows: 1; orphans: 1; }",
  "* { line-height: 1.1 !important; }",
  "h1, h2, h3, h4 { margin: 0; line-height: 0.9; font-size: 1em; }",
  "h2, h3 { margin: 3em 0 3em; font-size: 40px; }",
  "p { letter-spacing: 0.02em; word-spacing: 0.1em; }",
  "p { hyphens: auto; font-family: 'Publisher Body', serif; }",
  "figure { margin: 4em 0; } figcaption { margin-top: 3em; }",
  "html { font-size: 62.5%; }",
  "html { font-size: 22px; }",
  "blockquote { margin: 0 3em; font-style: italic; }",
];

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "figure"; width: number; height: number; caption: string }
  | { kind: "code"; text: string };

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

const markup = (block: Block): string => {
  switch (block.kind) {
    case "heading":
      return `<h${block.level}>${escape(block.text)}</h${block.level}>`;
    case "paragraph":
      return `<p>${escape(block.text)}</p>`;
    case "quote":
      return `<blockquote><p>${escape(block.text)}</p></blockquote>`;
    case "list":
      return `<ul>${block.items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`;
    case "figure":
      return `<figure>${PICTURE(block.width, block.height)}<figcaption>${escape(block.caption)}</figcaption></figure>`;
    case "code":
      return `<pre><code>${escape(block.text)}</code></pre>`;
  }
};

const blocks = (name: Script): fc.Arbitrary<Block[]> => {
  const text = (max: number) => writing(name, fc.integer({ min: 1, max }));
  const paragraph = fc.oneof(
    { weight: 8, arbitrary: text(900) },
    // An address or a formula nobody put a space in.
    { weight: 1, arbitrary: text(200).map((words) => `${words} https://example.com/${"path".repeat(40)}`) },
    { weight: 2, arbitrary: text(200).map((words) => `${words} 2026年12月 iPhone 17 ${words}`) },
  );
  return fc
    .tuple(
      // Enough to tell the script by, and more than a page of it.
      writing(name, fc.integer({ min: 300, max: 1500 })),
      fc.array(
        fc.oneof(
          { weight: 6, arbitrary: paragraph.map((words): Block => ({ kind: "paragraph", text: words })) },
          {
            weight: 3,
            arbitrary: fc
              .tuple(fc.integer({ min: 1, max: 4 }), text(50))
              .map(([level, words]): Block => ({ kind: "heading", level, text: words })),
          },
          { weight: 1, arbitrary: paragraph.map((words): Block => ({ kind: "quote", text: words })) },
          {
            weight: 1,
            arbitrary: fc
              .array(text(150), { minLength: 1, maxLength: 4 })
              .map((items): Block => ({ kind: "list", items })),
          },
          {
            weight: 1,
            arbitrary: fc
              .tuple(fc.integer({ min: 40, max: 1600 }), fc.integer({ min: 20, max: 300 }), text(60))
              .map(([width, height, caption]): Block => ({ kind: "figure", width, height, caption })),
          },
          { weight: 1, arbitrary: text(80).map((words): Block => ({ kind: "code", text: words })) },
        ),
        { minLength: 2, maxLength: 14 },
      ),
    )
    .map(([opening, rest]) => [{ kind: "paragraph", text: opening }, ...rest]);
};

type Page = {
  settings: ReaderSettings;
  width: number;
  height: number;
  script: Script;
  css: string[];
  blocks: Block[];
};

const page: fc.Arbitrary<Page> = script.chain((name) =>
  fc.record({
    settings: readerSettings,
    width: fc.integer({ min: 360, max: 2600 }),
    height: fc.integer({ min: 560, max: 1400 }),
    script: fc.constant(name),
    css: fc.subarray(PUBLISHER_CSS, { maxLength: 3 }),
    blocks: blocks(name),
  }),
);

const near = (what: string, actual: number, wanted: number, tolerance: number) => {
  if (!(Math.abs(actual - wanted) <= tolerance))
    throw new Error(`${what}: ${actual.toFixed(2)}, not ${wanted.toFixed(2)} (± ${tolerance})`);
};
const holds = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};

/** One page as the reader shows it: `Page` through the stylesheet, the marks and the paginator. */
async function show(PaginatorClass: typeof Paginator, { settings, width, height, css, blocks: content }: Page) {
  const renderer = new PaginatorClass();
  renderer.style.cssText = `display:block;position:fixed;left:0;top:0;width:${width}px;height:${height}px;opacity:0;pointer-events:none;z-index:-1`;
  document.body.append(renderer);
  const url = URL.createObjectURL(
    new Blob(
      [
        `<!doctype html><html><head><meta charset="utf-8"><style>${css.join("\n")}</style></head><body>${content.map(markup).join("")}</body></html>`,
      ],
      { type: "text/html" },
    ),
  );
  const close = () => {
    renderer.destroy();
    renderer.remove();
    URL.revokeObjectURL(url);
  };
  try {
    const mode = settings.readingMode;
    const { flow, maxColumnCount } = layoutForReadingMode(mode);
    const columns = width > height ? maxColumnCount : 1;
    renderer.setLayoutAttributes({
      flow,
      "max-column-count": String(maxColumnCount),
      ...readerLayoutAttributes(settings, mode, width, columns, height),
    });
    renderer.addEventListener("load", (event) =>
      markReaderScript((event as CustomEvent<{ doc: Document }>).detail.doc),
    );
    const sheet = buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm });
    renderer.setStyles(sheet);
    renderer.open({ sections: [{ id: 0, size: 100, load: () => url }] });
    await renderer.goTo({ index: 0 });
    const doc = renderer.getContents()[0]!.doc;
    markReaderJustified(doc);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { doc, columns, frame: doc.defaultView!.frameElement as HTMLElement, close };
  } catch (error) {
    close();
    throw error;
  }
}

/** What a CSS length of the header and footer strips comes to beside a reader this wide. */
function lengthIn(width: number, length: string): number {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:0;top:0;width:${width}px;--ra-safe-left:0px;--ra-safe-right:0px`;
  const inner = document.createElement("div");
  inner.style.cssText = `width:100%;box-sizing:border-box;padding-left:${length}`;
  box.append(inner);
  document.body.append(box);
  try {
    return parseFloat(getComputedStyle(inner).paddingLeft);
  } finally {
    box.remove();
  }
}

/** The boxes of an element's lines, those on one line joined. */
function linesOf(element: Element): DOMRect[] {
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  const lines: DOMRect[] = [];
  for (const box of range.getClientRects()) {
    if (!box.width || !box.height) continue;
    const last = lines.at(-1);
    if (last && Math.abs(last.bottom - box.bottom) < box.height / 2 && Math.abs(box.left - last.right) < 60)
      lines[lines.length - 1] = new DOMRect(
        Math.min(last.left, box.left),
        Math.min(last.top, box.top),
        Math.max(last.right, box.right) - Math.min(last.left, box.left),
        Math.max(last.bottom, box.bottom) - Math.min(last.top, box.top),
      );
    else lines.push(box);
  }
  return lines;
}

/** How wide the lines are and where they stand. */
function checkMeasure({ settings, width }: Page, shown: Awaited<ReturnType<typeof show>>) {
  const { doc, columns, frame } = shown;
  const mode = settings.readingMode;
  const opening = doc.querySelector("p")!;
  const fontSize = parseFloat(doc.defaultView!.getComputedStyle(opening).fontSize);
  const columnsOf = [...opening.getClientRects()];
  const [first, second] = columnsOf as [DOMRect, DOMRect | undefined];
  const { fontSizeRem } = resolveReaderTypography(settings);
  const bodySize = parseFloat(doc.defaultView!.getComputedStyle(doc.body).fontSize);
  near("The size of the text", bodySize, fontSizeRem * 16, 0.01);

  const left = frame.getBoundingClientRect().left + first.left;
  const strip = lengthIn(width, readerTextMargins(settings, mode, columns === 1).left);
  near("The text starts beside the header", left, strip, 2);

  const { measureEm } = READER_PAGE_MARGINS[settings.pageMargins];
  if (settings.typographyMode === "preset" && measureEm !== null)
    holds(first.width / bodySize < measureEm + 0.4, `A line is ${(first.width / bodySize).toFixed(2)}em long`);
  if (settings.typographyMode === "custom" && settings.customTypography) {
    const asked = settings.customTypography.pageMarginPercent;
    const margin = (left / width) * 100;
    holds(margin > (columns === 2 ? Math.min(asked, 25) : asked) - 1, `Asked for ${asked}%, the margin is ${margin}%`);
  }
  if (columns === 2 && second) {
    const padding = 2 * parseFloat(doc.defaultView!.getComputedStyle(doc.body).paddingLeft || "0");
    const between = second.left - first.right;
    holds(between > 0, "The two pages overlap");
    if (settings.typographyMode === "preset" && measureEm !== null)
      near("Left of the spread, and between its pages", between - padding / 2, left, 4);
  }
  return fontSize;
}

/** Nothing written runs out of its column. */
function checkInsideColumn(doc: Document) {
  for (const element of doc.querySelectorAll("p, h1, h2, h3, h4, li, figcaption")) {
    const columns = [...element.getClientRects()];
    for (const line of linesOf(element)) {
      const column = columns.find((box) => line.left > box.left - 2 && line.left < box.right + 2);
      holds(
        column !== undefined && line.right <= column.right + 2,
        `<${element.localName}> runs ${column ? (line.right - column.right).toFixed(1) : "?"}px out of its column`,
      );
    }
  }
}

/**
 * Whether this engine keeps a heading with the text under it. WebKit moves a
 * heading only with a block that moves whole, not with a paragraph whose first
 * line does (measured December 2026: 7 of 150 headings of a real book ended a
 * page), so the rule is held where the engine has it.
 */
let keepsHeadings: boolean | undefined;
function engineKeepsHeadings(): boolean {
  if (keepsHeadings !== undefined) return keepsHeadings;
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;left:0;top:0;width:100px;height:100px;column-width:100px;column-fill:auto;font:16px/20px serif";
  box.innerHTML =
    '<div style="height:75px"></div><div style="break-after:avoid;height:20px"></div><div>x<br>x<br>x</div>';
  document.body.append(box);
  const [, heading, text] = [...box.children].map((child) => child.getBoundingClientRect().left);
  box.remove();
  return (keepsHeadings = heading === text);
}

/** What is written before an element, out of the lists and quotes it opens. */
const before = (element: Element): Element | null =>
  element.previousElementSibling ??
  (element.parentElement && element.parentElement !== element.ownerDocument.body
    ? before(element.parentElement)
    : null);

/**
 * Whether only headings stand above an element on its page. They keep with it,
 * and there is nowhere before them to break: it is broken where it can be.
 */
function followsOnlyHeadings(element: Element): boolean {
  const { left } = element.getClientRects()[0]!;
  let above = before(element);
  if (!above || !/^h\d$/.test(above.localName)) return false;
  while (above && /^h\d$/.test(above.localName)) above = before(above);
  const end = above && [...above.getClientRects()].at(-1);
  return !end || end.right <= left;
}

/** Where the pages break. */
function checkBreaks(doc: Document) {
  const win = doc.defaultView!;
  for (const p of doc.querySelectorAll("p, li")) {
    const parts = [...p.getClientRects()].filter((box) => box.height > 0);
    if (parts.length < 2) continue;
    const lineHeight = parseFloat(win.getComputedStyle(p).lineHeight);
    // Three lines cannot be broken by the rule, and engines break them two and
    // one all the same where they should move them whole.
    if (linesOf(p).length <= 3 || followsOnlyHeadings(p)) continue;
    for (const part of parts)
      holds(
        part.height > lineHeight * 1.5,
        `<${p.localName}> is broken into parts of ${parts.map(({ height }) => (height / lineHeight).toFixed(1)).join(" + ")} lines, from ${parts[0]!.top.toFixed(0)}px down a page of ${win.innerHeight}px`,
      );
  }
  if (!engineKeepsHeadings()) return;
  for (const heading of doc.querySelectorAll("h1, h2, h3, h4")) {
    const next = heading.nextElementSibling;
    if (!next || next.localName !== "p") continue;
    const parts = [...heading.getClientRects()];
    const box = parts.at(-1);
    const [text] = next.getClientRects();
    if (!box || !text) continue;
    const height = parts.reduce((sum, part) => sum + part.height, 0);
    // What cannot fit on one page has to be broken somewhere.
    if (/^h\d$/.test(heading.previousElementSibling?.localName ?? "") || height > win.innerHeight / 3) continue;
    holds(parts.length === 1, "A heading is broken over two pages");
    holds(Math.abs(text.left - box.left) < box.width / 2, "A heading ends a page, its text starts the next");
  }
}

/** What stands near what. */
function checkDistances(doc: Document, settings: ReaderSettings) {
  const win = doc.defaultView!;
  const size = parseFloat(win.getComputedStyle(doc.body).fontSize);
  const below = (upper: Element, lower: Element) => {
    const a = [...upper.getClientRects()].at(-1);
    const b = lower.getClientRects()[0];
    return a && b && b.top >= a.bottom - 1 && Math.abs(a.left - b.left) < Math.max(a.width, b.width)
      ? b.top - a.bottom
      : null;
  };
  for (const heading of doc.querySelectorAll("h2, h3, h4")) {
    const before = heading.previousElementSibling;
    const next = heading.nextElementSibling;
    if (before?.localName !== "p" || next?.localName !== "p") continue;
    const above = below(before, heading);
    const under = below(heading, next);
    if (above === null || under === null) continue;
    holds(under >= size * 0.3, `A heading touches its text: ${under.toFixed(1)}px at ${size}px`);
    holds(
      above > under * 2,
      `A heading is ${above.toFixed(1)}px below one text and ${under.toFixed(1)}px above its own`,
    );
  }
  for (const figure of doc.querySelectorAll("figure")) {
    const caption = below(figure.querySelector("img")!, figure.querySelector("figcaption")!);
    const next = figure.nextElementSibling;
    const after = next ? below(figure.querySelector("figcaption")!, next) : null;
    if (caption === null) continue;
    holds(caption >= 0 && caption < size, `A caption is ${caption.toFixed(1)}px from its picture at ${size}px`);
    if (after !== null)
      holds(after > caption, `A caption is nearer the text (${after}px) than its picture (${caption}px)`);
  }
  const sizes = ["h1", "h2", "h3", "h4", "p"].map((tag) => {
    const probe = doc.querySelector(tag);
    return probe ? parseFloat(win.getComputedStyle(probe).fontSize) : null;
  });
  const steps = sizes.filter((value) => value !== null);
  if (settings.typographyMode === "preset" || size >= 12)
    for (const [index, value] of steps.entries())
      if (index > 0) holds(value <= steps[index - 1]! + 0.01, `Headings do not step down: ${steps.join(", ")}`);
}

/** What the script decides. */
function checkScript({ script: name, settings }: Page, doc: Document) {
  const win = doc.defaultView!;
  const root = doc.documentElement;
  const alphabet = isAlphabet(name);
  holds(
    root.hasAttribute("data-ra-alphabetic") === alphabet,
    `${name} is marked as ${alphabet ? "no " : "an "}alphabet`,
  );
  holds(root.hasAttribute("data-ra-han") === (name === "han"), `${name}: the mark for Chinese is wrong`);
  const typography = resolveReaderTypography(settings);
  for (const p of doc.querySelectorAll("body > p")) {
    const style = win.getComputedStyle(p);
    near(
      `The line height of ${name}`,
      parseFloat(style.lineHeight) / parseFloat(style.fontSize),
      Number(alphabet ? typography.alphabeticLineHeight : typography.lineHeight),
      0.02,
    );
    if (CSS.supports("text-wrap", "pretty"))
      holds(
        (style.getPropertyValue("text-wrap-style") === "pretty") === alphabet,
        `${name} is broken by ${style.getPropertyValue("text-wrap-style")}`,
      );
    if (CSS.supports("text-autospace", "normal"))
      holds((style.getPropertyValue("text-autospace") === "normal") === !alphabet, `${name}: autospace is wrong`);
    if (settings.textAlign !== "book") holds(style.textAlign === settings.textAlign, `Set ${style.textAlign}`);
  }
  for (const code of doc.querySelectorAll("pre, code")) {
    const style = win.getComputedStyle(code);
    holds(style.fontFamily.includes("monospace"), `Code is set in ${style.fontFamily}`);
    holds(style.hyphens !== "auto", "Code is hyphenated");
  }
}

export async function runTypographyFuzz(
  PaginatorClass: typeof Paginator,
  env: { cases: string | null; seed: string | null },
): Promise<Result[]> {
  const results: Result[] = [];
  const property = async (name: string, cases: number, build: fc.IAsyncProperty<unknown> | fc.IProperty<unknown>) => {
    const runs = typographyRuns(cases, { cases: env.cases ?? undefined, seed: env.seed ?? undefined });
    const outcome = await fc.check(build as fc.IAsyncProperty<unknown>, runs);
    results.push(
      outcome.failed
        ? { name, passed: false, details: `${String(outcome.errorInstance)}\n${fc.defaultReportMessage(outcome)}` }
        : { name, passed: true },
    );
  };

  await property(
    "any book in any settings and window keeps the rules of the page",
    80,
    fc.asyncProperty(page, async (input) => {
      const shown = await show(PaginatorClass, input);
      try {
        const fontSize = checkMeasure(input, shown);
        checkScript(input, shown.doc);
        // Exact margins can leave a phone's page a column of a few letters,
        // where a heading is longer than the page and a word wider than it.
        const [column] = shown.doc.querySelector("p")!.getClientRects();
        if (column!.width < fontSize * 12) return;
        checkInsideColumn(shown.doc);
        if (input.settings.readingMode !== "scroll") checkBreaks(shown.doc);
        checkDistances(shown.doc, input.settings);
      } finally {
        shown.close();
      }
    }),
  );

  // The name of a font comes from a file or a plugin, and lands in the stylesheet.
  const rules = (family: ReaderFontFamily, settings: ReaderSettings, plugin?: string) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      buildReaderContentCss(
        { ...settings, fontFamily: family },
        { palette: BUILTIN_READER_PALETTES.warm, pluginFont: plugin === undefined ? null : { family: plugin } },
      ),
    );
    return [...sheet.cssRules].map((rule) => rule.cssText.replace(/font-family: [^;]*;/g, "font-family;"));
  };
  await property(
    "no font name changes any other rule of the page",
    300,
    fc.property(
      presetSettings,
      fc.oneof(
        fc.string({ minLength: 1, unit: "binary" }),
        fc.string({ minLength: 1, unit: fc.constantFrom(..."\"'\\;{}<>()/*\n\r\f\t @!,a".split("")) }),
      ),
      fc.boolean(),
      (settings, name, plugin) => {
        const [odd, plain] = plugin
          ? [rules("plugin:x:y", settings, name), rules("plugin:x:y", settings, "Plain")]
          : [rules(`system:${name}`, settings), rules("system:Plain", settings)];
        holds(odd.length === plain.length, `${plain.length} rules became ${odd.length}`);
        for (const [index, rule] of plain.entries())
          holds(odd[index] === rule, `Rule ${index} changed:\n${rule}\n${odd[index]}`);
      },
    ),
  );
  return results;
}
