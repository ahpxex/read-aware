import type * as Geometry from "../../foliate-js/src/paginator-geometry";

type Result = { name: string; passed: boolean; details?: string };

const paragraph = (index: number) =>
  index % 7 === 0
    ? `<p>Paragraph ${index} has <em>emphasis</em>, <a href="#p${index}">a link</a> and more words to wrap the line.</p>`
    : index % 11 === 0
      ? `<p id="p${index}">Line one of ${index}<br/>line two<br/>line three of a broken paragraph.</p>`
      : `<p>Paragraph ${index}. ${"Reading text runs on across the column. ".repeat(1 + (index % 4))}</p>`;

export async function runVisibleRangeRegressions(geometry: typeof Geometry): Promise<Result[]> {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("Run this suite inside Tauri");
  const results: Result[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      results.push({ name, passed: true });
    } catch (error) {
      results.push({ name, passed: false, details: String(error) });
    }
  };
  const frame = async (html: string, rootStyle: string, rtl = false) => {
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;left:0;top:0;width:600px;height:800px;border:0;opacity:0;z-index:-1";
    const url = URL.createObjectURL(
      new Blob(
        [
          `<!doctype html><html${rtl ? ' dir="rtl"' : ""}><head><style>
            html { ${rootStyle} }
            body { margin: 0; font: 18px/1.6 serif; }
            [data-foliate-defer] { display: none !important; }
          </style></head><body><div class="wrapper">${html}</div></body></html>`,
        ],
        { type: "text/html" },
      ),
    );
    document.body.append(iframe);
    await new Promise((resolve) => {
      iframe.addEventListener("load", resolve, { once: true });
      iframe.src = url;
    });
    const doc = iframe.contentDocument!;
    return {
      doc,
      dispose: () => {
        iframe.remove();
        URL.revokeObjectURL(url);
      },
    };
  };

  // Pages as the paginator lays them out (`columnize`): one column per page,
  // half the gap padded on either side of it.
  const columns = "box-sizing:border-box;width:600px;height:800px;column-gap:40px;column-fill:auto;margin:0";
  await check("a hidden element far down the chapter is not part of the first page's range", async () => {
    const body = [
      `<div style="display:contents"><p>Opening words inside a box-less wrapper.</p></div>`,
      ...Array.from({ length: 60 }, (_, index) => paragraph(index)),
      `<aside style="display:none"><p>Hidden footnote</p></aside>`,
    ].join("\n");
    const { doc, dispose } = await frame(body, `${columns};column-width:560px;padding:0 20px`);
    try {
      const range = geometry.getVisibleRange(doc, 0, 600, ({ left, right }) => ({ left, right }));
      const text = range.toString();
      if (!text.startsWith("Opening words")) throw new Error(`The range starts at "${text.slice(0, 40)}"`);
      if (text.includes("Hidden") || text.includes("Paragraph 59"))
        throw new Error(`The first page's range runs on to the chapter's end (${text.length} characters)`);
    } finally {
      dispose();
    }
  });

  return results;
}
