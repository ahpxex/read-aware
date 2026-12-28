import type { Paginator } from "@foliate/paginator";
import {
  buildReaderContentCss,
  layoutForReadingMode,
  readerLayoutAttributes,
  resolveReaderFontStack,
} from "@/features/settings/lib/reader-css";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "@/features/settings/lib/reader-settings";
import { markReaderJustified, markReaderScript } from "@/features/reader/lib/reader-document-layout";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";

type Result = { name: string; passed: boolean; details?: string };

/** The first family a font-family stack names, unquoted. */
const firstFamily = (stack: string) => (stack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");

/** Reader typography through the real paginator: measured margins, indent and the picked font. */
export async function runCustomTypographyRegressions(PaginatorClass: typeof Paginator): Promise<Result[]> {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("Run this suite inside foreground Tauri");
  const results: Result[] = [];
  const assert = (condition: boolean, message: string) => {
    if (!condition) throw new Error(message);
  };
  const custom = (extra: Partial<ReaderSettings["customTypography"] & object> = {}): ReaderSettings => ({
    ...DEFAULT_READER_SETTINGS,
    typographyMode: "custom",
    customTypography: {
      fontSizePx: 20,
      lineHeight: 1.7,
      paragraphSpacingEm: 0.8,
      pageMarginPercent: 10,
      textIndentEm: null,
      ...extra,
    },
  });
  const run = async (
    name: string,
    settings: ReaderSettings,
    mode: ReaderSettings["readingMode"],
    publisherCss: string,
    check: (doc: Document, frameLeft: number) => void,
    body = `<p id="prose">${"Four score and seven years ago our fathers brought forth. ".repeat(120)}</p>`,
  ) => {
    const renderer = new PaginatorClass();
    renderer.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:1200px;height:800px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(renderer);
    const url = URL.createObjectURL(
      new Blob([`<!doctype html><html><head><style>${publisherCss}</style></head><body>${body}</body></html>`], {
        type: "text/html",
      }),
    );
    try {
      const { flow, maxColumnCount } = layoutForReadingMode(mode);
      renderer.setLayoutAttributes({
        flow,
        "max-column-count": String(maxColumnCount),
        ...readerLayoutAttributes(settings, mode, 1200, maxColumnCount),
      });
      renderer.setStyles(buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm }));
      renderer.open({ sections: [{ id: 0, size: 100, load: () => url }] });
      await renderer.goTo({ index: 0 });
      const doc = renderer.getContents()[0]!.doc;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      check(doc, (doc.defaultView!.frameElement as HTMLElement).getBoundingClientRect().left);
      results.push({ name, passed: true });
    } catch (error) {
      results.push({ name, passed: false, details: String(error) });
    } finally {
      renderer.destroy();
      renderer.remove();
      URL.revokeObjectURL(url);
    }
  };

  // Found by reader-typography-fuzz.ts: a scrolled page let it run off the screen.
  for (const mode of ["paginated-single", "paginated-double", "scroll"] as const)
    await run(
      `${mode}: an address longer than a line is broken inside its column`,
      { ...DEFAULT_READER_SETTINGS, typographyMode: "preset" },
      mode,
      "",
      (doc) => {
        const prose = doc.getElementById("prose")!;
        const range = doc.createRange();
        range.selectNodeContents(prose);
        const [column] = prose.getClientRects();
        const right = Math.max(...[...range.getClientRects()].map((line) => line.right));
        assert(right <= column!.right + 1, `It runs ${(right - column!.right).toFixed(1)}px out of the column`);
      },
      `<p id="prose">See https://example.com/${"path".repeat(60)}</p>`,
    );

  for (const mode of ["paginated-single", "paginated-double", "scroll"] as const) {
    await run(
      `${mode}: custom pageMarginPercent lands the measured outer margin at 10% ± 1.5`,
      custom({ pageMarginPercent: 10 }),
      mode,
      "",
      (doc, frameLeft) => {
        const textLeft = doc.getElementById("prose")!.getBoundingClientRect().left;
        const marginPercent = ((frameLeft + textLeft) / 1200) * 100;
        assert(
          Math.abs(marginPercent - 10) <= 1.5,
          `Outer margin ${marginPercent.toFixed(2)}% is not ≈10% of the reader width`,
        );
      },
    );
  }
  for (const mode of ["paginated-single", "scroll"] as const)
    for (const fontSize of ["x-small", "large"] as const)
      await run(
        `${mode}: a ${fontSize} line is 38em long on a page with room to spare`,
        { ...DEFAULT_READER_SETTINGS, pageMargins: "wide", readingMode: mode, fontSize },
        mode,
        "",
        (doc, frameLeft) => {
          const prose = doc.getElementById("prose")!;
          const box = prose.getClientRects()[0]!;
          const em = box.width / parseFloat(doc.defaultView!.getComputedStyle(prose).fontSize);
          assert(em >= 38 && em < 38.3, `A line is ${em.toFixed(2)}em long`);
          const left = frameLeft + box.left;
          assert(Math.abs(left - (1200 - box.width) / 2) < 6, `The column starts at ${left}px, not centered`);
        },
      );
  await run(
    "paginated-double: the room a spread has to spare goes evenly left, right and between",
    { ...DEFAULT_READER_SETTINGS, pageMargins: "wide", readingMode: "paginated-double", fontSize: "xx-small" },
    "paginated-double",
    "",
    (doc, frameLeft) => {
      const prose = doc.getElementById("prose")!;
      const [first, second] = [...prose.getClientRects()] as [DOMRect, DOMRect];
      const em = first.width / parseFloat(doc.defaultView!.getComputedStyle(prose).fontSize);
      assert(em >= 38 && em < 38.3, `A line is ${em.toFixed(2)}em long`);
      const left = frameLeft + first.left;
      const between = second.left - first.right;
      const right = 1200 - (frameLeft + second.right);
      // The two pages meet with their paddings (12px each); the outer sides have one.
      for (const [side, px] of [
        ["left", left],
        ["right", right],
      ] as const)
        assert(Math.abs(between - 12 - px) < 3, `${side} ${px.toFixed(1)}px, between ${between.toFixed(1)}px`);
    },
  );
  const width = (doc: Document, id: string) => doc.getElementById(id)!.getBoundingClientRect().width;
  await run(
    "a Chinese page leaves air around Latin and figures, once, and none in code",
    { ...DEFAULT_READER_SETTINGS, readingMode: "scroll" },
    "scroll",
    "",
    (doc) => {
      markReaderScript(doc);
      if (!CSS.supports("text-autospace", "normal")) return;
      const size = parseFloat(doc.defaultView!.getComputedStyle(doc.getElementById("tight")!).fontSize);
      const added = width(doc, "tight") - width(doc, "off");
      assert(added > size * 0.15 && added < size * 0.55, `${added.toFixed(1)}px added at ${size}px`);
      assert(Math.abs(width(doc, "spaced") - width(doc, "spaced-off")) < 0.5, "A written space was widened");
      assert(Math.abs(width(doc, "code") - width(doc, "code-off")) < 0.5, "Code was spaced out");
    },
    `<p>${"这是一本中文书，我们在阅读时使用自己喜欢的字体。".repeat(4)}</p>
     <p><span id="tight">在56岁的</span></p><p><span id="off" style="text-autospace:no-autospace">在56岁的</span></p>
     <p><span id="spaced">在 56 岁的</span></p><p><span id="spaced-off" style="text-autospace:no-autospace">在 56 岁的</span></p>
     <p><code id="code">在56岁的</code></p><p><code id="code-off" style="text-autospace:no-autospace">在56岁的</code></p>`,
  );
  await run(
    "a caption stays by its picture, and a heading by its text",
    { ...DEFAULT_READER_SETTINGS, readingMode: "scroll" },
    "scroll",
    "",
    (doc) => {
      const box = (id: string) => doc.getElementById(id)!.getBoundingClientRect();
      const caption = box("caption").top - box("picture").bottom;
      assert(caption > 4 && caption < 16, `The caption is ${caption.toFixed(1)}px below its picture`);
      const under = box("below").top - box("heading").bottom;
      const between = box("next").top - box("below").bottom;
      const above = box("heading").top - box("next-above").bottom;
      assert(under < between && above > under * 3, `${above} above, ${under} below, ${between} between paragraphs`);
      const sub = box("subheading").top - box("title").bottom;
      assert(sub < between, `The subheading is ${sub}px from the heading over it`);
    },
    `<h2 id="title">Title</h2><h3 id="subheading">Subheading</h3><p id="next-above">Some text of the section before.</p>
     <h2 id="heading">Heading</h2><p id="below">Its text.</p><p id="next">More of its text.</p>
     <figure><img id="picture" width="200" height="100" alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100'/%3E"><figcaption id="caption">A caption</figcaption></figure>`,
  );
  for (const [align, hyphens] of [
    ["justify", "auto"],
    ["left", "manual"],
  ] as const)
    await run(
      `a book set ${align} has hyphens: ${hyphens}`,
      { ...DEFAULT_READER_SETTINGS, readingMode: "scroll" },
      "scroll",
      `p { text-align: ${align}; }`,
      (doc) => {
        markReaderScript(doc);
        markReaderJustified(doc);
        const value = doc.defaultView!.getComputedStyle(doc.getElementById("prose")!).hyphens;
        assert(value === hyphens, `hyphens is ${value}`);
      },
    );
  await run(
    "paginated-single: custom textIndent reaches computed style at 2×font-size",
    custom({ textIndentEm: 2 }),
    "paginated-single",
    "",
    (doc) => {
      const win = doc.defaultView!;
      const p = doc.getElementById("prose")!;
      const indent = parseFloat(win.getComputedStyle(p).textIndent);
      const fontSize = parseFloat(win.getComputedStyle(p).fontSize);
      assert(Math.abs(indent - fontSize * 2) < 0.5, `text-indent ${indent} ≠ 2×${fontSize}`);
    },
  );
  await run(
    "paginated-single: book indent leaves a publisher text-indent intact",
    { ...DEFAULT_READER_SETTINGS, textIndent: "book" },
    "paginated-single",
    "p { text-indent: 3em; }",
    (doc) => {
      const win = doc.defaultView!;
      const p = doc.getElementById("prose")!;
      const indent = parseFloat(win.getComputedStyle(p).textIndent);
      const fontSize = parseFloat(win.getComputedStyle(p).fontSize);
      assert(Math.abs(indent - fontSize * 3) < 0.5, `Publisher indent flattened: ${indent} ≠ 3×${fontSize}`);
    },
  );
  // Publisher sheets name a face on p, headings and classes (often an
  // embedded font), which beats anything body passes down by inheritance:
  // the picked font must reach every element. Code keeps a monospace face
  // and formulas keep the math font.
  const userFamily = firstFamily(resolveReaderFontStack(DEFAULT_READER_SETTINGS.fontFamily));
  await run(
    "paginated-single: the picked font beats publisher faces on text; code stays monospace, math keeps its face",
    DEFAULT_READER_SETTINGS,
    "paginated-single",
    `p { font-family: "Publisher Body", serif; }
     h1 { font-family: "Publisher Title", serif; }
     .aside { font-family: "Publisher Class", serif; }
     pre, code { font-family: "Publisher Code", serif; }`,
    (doc) => {
      const win = doc.defaultView!;
      const family = (id: string) => firstFamily(win.getComputedStyle(doc.getElementById(id)!).fontFamily);
      for (const id of ["heading", "prose", "aside"])
        assert(family(id) === userFamily, `#${id} is set in ${family(id)}, not the picked ${userFamily}`);
      for (const id of ["block", "inline"]) {
        const stack = win.getComputedStyle(doc.getElementById(id)!).fontFamily;
        assert(stack.includes("monospace"), `#${id} lost its monospace face: ${stack}`);
      }
      for (const id of ["formula", "variable"])
        assert(family(id) !== userFamily, `#${id} took the picked ${userFamily} instead of the math font`);
    },
    `<h1 id="heading">A heading</h1>
     <p id="prose">Body text with <code id="inline">inline code</code>.</p>
     <div class="aside" id="aside">A classed aside.</div>
     <pre id="block">bare preformatted text</pre>
     <math id="formula"><mi id="variable">x</mi></math>`,
  );
  return results;
}
