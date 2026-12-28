import type { Paginator } from "@foliate/paginator";
import {
  buildReaderContentCss,
  layoutForReadingMode,
  readerLayoutAttributes,
  resolveReaderFontStack,
} from "@/features/settings/lib/reader-css";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "@/features/settings/lib/reader-settings";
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
