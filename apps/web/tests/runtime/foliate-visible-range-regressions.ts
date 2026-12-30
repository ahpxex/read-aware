import type * as Geometry from "@foliate/paginator-geometry";

type Result = { name: string; passed: boolean; details?: string };
type RectMapper = Geometry.RectMapper;

/**
 * The visible range as a walk over every node of the document finds it: the
 * engine's way before it searched long runs of children, and the reference
 * the searched version must agree with wherever blocks follow the flow. A
 * node without a box is not visible (its children may be).
 */
function walkedVisibleRange(doc: Document, start: number, end: number, mapRect: RectMapper): Range {
  const { FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP, SHOW_ELEMENT, SHOW_TEXT, SHOW_CDATA_SECTION } = NodeFilter;
  const box = (target: Element | Range) => (target.getClientRects().length ? target.getBoundingClientRect() : null);
  const acceptNode = (node: Node): number => {
    const element = node.nodeType === 1 ? (node as Element) : null;
    const name = element?.localName.toLowerCase();
    if (name === "script" || name === "style") return FILTER_REJECT;
    if (element) {
      if (element.hasAttribute("data-foliate-defer")) return FILTER_REJECT;
      const rect = box(element);
      if (!rect) return FILTER_SKIP;
      const { left, right } = mapRect(rect);
      if (right < start || left > end) return FILTER_REJECT;
      if (left >= start && right <= end) return FILTER_ACCEPT;
    } else {
      if (!node.nodeValue?.trim()) return FILTER_SKIP;
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rect = box(range);
      if (!rect) return FILTER_SKIP;
      const { left, right } = mapRect(rect);
      if (right >= start && left <= end) return FILTER_ACCEPT;
    }
    return FILTER_SKIP;
  };
  const walker = doc.createTreeWalker(doc.body, SHOW_ELEMENT | SHOW_TEXT | SHOW_CDATA_SECTION, { acceptNode });
  const nodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  const from = nodes[0] ?? doc.body;
  const to = nodes[nodes.length - 1] ?? from;
  // The offsets inside the end nodes are computed by the same code either way;
  // the search only changes which nodes are found.
  const range = doc.createRange();
  range.setStart(from, 0);
  range.setEnd(to, 0);
  return range;
}

const paragraph = (index: number) =>
  index % 7 === 0
    ? `<p>Paragraph ${index} has <em>emphasis</em>, <a href="#p${index}">a link</a> and more words to wrap the line.</p>`
    : index % 11 === 0
      ? `<p id="p${index}">Line one of ${index}<br/>line two<br/>line three of a broken paragraph.</p>`
      : `<p>Paragraph ${index}. ${"Reading text runs on across the column. ".repeat(1 + (index % 4))}</p>`;

/** A long chapter with what real books put between their paragraphs. */
function chapter({ deferHead = 0, deferTail = 0 }: { deferHead?: number; deferTail?: number }) {
  const blocks: string[] = [];
  for (let index = 0; index < 360; index++) {
    if (index % 50 === 0) blocks.push(`<h2>Part ${index / 50 + 1}</h2>`);
    if (index % 37 === 0) blocks.push(`<a id="anchor${index}"></a>`);
    if (index % 41 === 0) blocks.push(`<p style="display:none">Hidden ${index}</p>`);
    if (index % 53 === 0) blocks.push(`<!-- a comment ${index} -->`);
    if (index % 61 === 0)
      blocks.push(`<div><img alt="" width="120" height="90" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/></div>`);
    if (index % 67 === 0) blocks.push(`<p style="float:left;width:30%">A floated aside ${index}.</p>`);
    if (index === 120)
      blocks.push(`<section>${Array.from({ length: 48 }, (_, n) => paragraph(1000 + n)).join("\n")}</section>`);
    blocks.push(paragraph(index));
  }
  const total = blocks.length;
  const marked = blocks.map((block, index) =>
    index < deferHead || index >= total - deferTail ? block.replace(/^<(\w+)/, "<$1 data-foliate-defer") : block,
  );
  return marked.join("\n");
}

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
  const describe = (node: Node) => {
    const text = node.nodeType === 1 ? (node as Element).outerHTML : (node.nodeValue ?? "");
    return `${node.nodeName} "${text.slice(0, 60)}"`;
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
  // half the gap padded on either side of it, so a page's window runs from
  // gap to gap and never cuts through a column. Scrolled windows start anywhere.
  const columns = "box-sizing:border-box;width:600px;height:800px;column-gap:40px;column-fill:auto;margin:0";
  type Layout = {
    name: string;
    root: string;
    map: RectMapper;
    page: number;
    paginated: boolean;
    rtl?: boolean;
  };
  const layouts: Layout[] = [
    {
      name: "paginated",
      root: `${columns};column-width:560px;padding:0 20px`,
      map: ({ left, right }) => ({ left, right }),
      page: 600,
      paginated: true,
    },
    {
      name: "paginated right-to-left",
      root: `${columns};column-width:560px;padding:0 20px`,
      map: ({ left, right }) => ({ left: 600 - right, right: 600 - left }),
      page: 600,
      paginated: true,
      rtl: true,
    },
    {
      name: "paginated vertical",
      root: `${columns};column-width:760px;padding:20px 0;writing-mode:vertical-rl`,
      map: ({ top, bottom }) => ({ left: top, right: bottom }),
      page: 800,
      paginated: true,
    },
    {
      name: "scrolled",
      root: "margin:0;padding:0",
      map: ({ top, bottom }) => ({ left: top, right: bottom }),
      page: 800,
      paginated: false,
    },
  ];
  /** Every page and two-page spread, or scroll positions half a screen apart. */
  const windowsOf = (layout: Layout, full: number): [number, number][] => {
    const windows: [number, number][] = [];
    if (layout.paginated)
      for (let start = 0; start < full; start += layout.page)
        windows.push([start, start + layout.page], [start, start + 2 * layout.page]);
    else for (let start = 0; start < full; start += layout.page / 2) windows.push([start, start + layout.page]);
    return windows;
  };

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

  for (const layout of layouts)
    for (const deferred of [{}, { deferTail: 200 }, { deferHead: 150, deferTail: 120 }])
      await check(
        `${layout.name}${"deferHead" in deferred ? ", deferred on both sides" : "deferTail" in deferred ? ", deferred after" : ""}: the searched visible range finds the nodes a full walk finds`,
        async () => {
          const { doc, dispose } = await frame(chapter(deferred), layout.root, layout.rtl);
          try {
            // Where the laid-out text ends along the flow: WebKit counts a
            // trailing empty column into the root's scroll extent.
            const content = doc.createRange();
            content.selectNodeContents(doc.body);
            const full = layout.map(content.getBoundingClientRect()).right;
            const windows = windowsOf(layout, full);
            for (const [start, end] of windows) {
              const expected = walkedVisibleRange(doc, start, end, layout.map);
              const actual = geometry.getVisibleRange(doc, start, end, layout.map);
              if (expected.startContainer !== actual.startContainer || expected.endContainer !== actual.endContainer)
                throw new Error(
                  `[${start}, ${end}] of ${full}: expected ${describe(expected.startContainer)} … ${describe(expected.endContainer)}, found ${describe(actual.startContainer)} … ${describe(actual.endContainer)}`,
                );
              if (expected.startContainer === doc.body) throw new Error(`[${start}, ${end}] of ${full} shows nothing`);
            }
            if (windows.length < 20) throw new Error(`Only ${windows.length} windows covered a ${full}px document`);
          } finally {
            dispose();
          }
        },
      );

  // What a page shows is what its place is saved as: going there again must
  // lead to that page, be it full of text or of one picture.
  for (const layout of layouts.filter(({ paginated }) => paginated))
    await check(`${layout.name}: the place a page gives leads back to that page`, async () => {
      const picture = (inner: string) => `<div style="break-before:column;break-after:column">${inner}</div>`;
      const image = `<img alt="" width="300" height="200" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/>`;
      const body = Array.from({ length: 80 }, (_, index) =>
        index % 20 === 9
          ? picture(image)
          : index % 20 === 14
            ? picture(`\n<a href="#p11" id="picture${index}">${image}</a>\n`)
            : paragraph(index),
      ).join("\n");
      const { doc, dispose } = await frame(`${body}${picture(image)}`, layout.root, layout.rtl);
      try {
        const content = doc.createRange();
        content.selectNodeContents(doc.body);
        const full = layout.map(content.getBoundingClientRect()).right;
        let pictures = 0;
        for (let start = 0; start < full; start += layout.page) {
          const range = geometry.getVisibleRange(doc, start, start + layout.page, layout.map);
          if (!range.toString().trim()) pictures++;
          const rect = geometry.anchorRect(range);
          const page = rect && Math.floor(layout.map(rect).left / layout.page);
          if (page !== start / layout.page)
            throw new Error(`Page ${start / layout.page} of ${full / layout.page} leads to page ${page}`);
        }
        if (pictures < 8) throw new Error(`Only ${pictures} pages held a picture alone`);
      } finally {
        dispose();
      }
    });

  return results;
}
