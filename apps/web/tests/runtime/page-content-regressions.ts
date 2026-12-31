import type { View } from "@foliate/view";
import type { LoadDetail } from "@foliate/renderer";
import {
  createPageContentController,
  type PageContentController,
  type PageContentFailure,
} from "@/features/reader/lib/page-content-controller";
import { sideOf } from "@/features/reader/lib/page-content-choice";
import type {
  PluginPageNote,
  PluginPagePlacement,
  PluginPageRequest,
  RegisteredPageContent,
} from "@/features/plugins/lib/plugin-types";
import { buildReaderContentCss, readerPageLayout } from "@/features/settings/lib/reader-css";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "@/features/settings/lib/reader-settings";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";
import { rendererOf } from "./runtime-assertions";

type Result = { name: string; passed: boolean; details?: string };
type Mode = ReaderSettings["readingMode"];
type Direction = "ltr" | "rtl" | "vertical-rl";
type Provide = (request: PluginPageRequest) => Record<string, PluginPageNote>;

const sentence = (index: number, count: number) => `Paragraph ${index} goes on and says a little more. `.repeat(count);
const BODY = [
  "<h1>A chapter</h1>",
  ...Array.from({ length: 60 }, (_, index) => {
    if (index % 13 === 5)
      return `<ul><li>Item ${index} with <b>bold</b> words<ul><li>A nested item ${index}</li></ul></li><li>Second item ${index}</li></ul>`;
    if (index % 17 === 7) return `<blockquote><p>${sentence(index, 2)}</p></blockquote>`;
    if (index % 19 === 9) return `<table><tr><td>Cell ${index} one</td><td>Cell ${index} two</td></tr></table>`;
    return `<p id="p${index}">${sentence(index, 1 + (index % 5))}</p>`;
  }),
].join("\n");

/** As long as a translation can be against its original, and shorter ones between them. */
const translate: Provide = ({ passages }) =>
  Object.fromEntries(
    passages.map(({ id, text }, index) => [
      id,
      { kind: "text", text: text.toUpperCase().repeat(1 + (index % 3)), language: "en" },
    ]),
  );
const mark: Provide = ({ passages }) =>
  Object.fromEntries(
    passages.flatMap(({ id, text }) => {
      const start = text.indexOf("goes");
      return start < 0
        ? []
        : [[id, { kind: "words", words: [{ start, end: start + 4, text: "moves" }], language: "en" }] as const];
    }),
  );

export async function runPageContentRegressions(ViewClass: typeof View, only: string | null): Promise<Result[]> {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("Run inside foreground Tauri");
  const results: Result[] = [];
  const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  const open = async ({
    mode = "paginated-single",
    direction = "ltr",
    body = BODY,
    width = 1200,
    height = 800,
    provide = translate,
    placements = ["below", "beside", "margin"],
  }: {
    mode?: Mode;
    direction?: Direction;
    body?: string;
    width?: number;
    height?: number;
    provide?: Provide;
    placements?: PluginPagePlacement[];
  }) => {
    const settings: ReaderSettings = { ...DEFAULT_READER_SETTINGS, fontFamily: "system:serif", readingMode: mode };
    const view = new ViewClass();
    view.style.cssText = `position:fixed;display:block;left:0;top:0;width:${width}px;height:${height}px;opacity:0;pointer-events:none;z-index:-1`;
    document.body.append(view);
    const urls = [body, `<h1>The next chapter</h1><p>${sentence(1000, 3)}</p>`].map((content) =>
      URL.createObjectURL(
        new Blob(
          [
            `<!doctype html><html lang="en"${direction === "rtl" ? ' dir="rtl"' : ""}><head><style>body {${direction === "vertical-rl" ? "writing-mode:vertical-rl;" : ""}}</style></head><body>${content}</body></html>`,
          ],
          { type: "text/html" },
        ),
      ),
    );
    await view.open({ sections: urls.map((url, index) => ({ id: String(index), size: 1000, load: () => url })) });
    const renderer = rendererOf(view);
    assert("updateInsets" in renderer, "The view has no paginator");
    const requests: PluginPageRequest[] = [];
    let failures: ReadonlyMap<string, PageContentFailure> = new Map();
    let nothingHere = false;
    const controller: PageContentController = createPageContentController({
      view,
      book: { id: "book", title: "Book" },
      describe: () => ({ message: "It failed", retry: "Again" }),
      onStatus: (report) => {
        failures = report.failures;
        nothingHere = report.nothingHere.has("plugin:content");
      },
    });
    const content: RegisteredPageContent = {
      id: "content",
      key: "plugin:content",
      pluginId: "plugin",
      pluginName: "Plugin",
      title: "Content",
      placements,
      state: { revision: 0, visible: true, enabled: true },
      provide: async (request) => {
        requests.push(request);
        return provide(request);
      },
    };
    const lay = (placement: PluginPagePlacement | null) => {
      const layout = readerPageLayout(settings, mode, width, height, sideOf(placement));
      renderer.setLayoutAttributes({ flow: mode === "scroll" ? "scrolled" : "paginated", ...layout.attributes });
      controller.layOut(layout);
      return layout;
    };
    lay(null);
    renderer.setStyles(buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm }));
    view.addEventListener("load", (event) => controller.sectionLoaded((event as CustomEvent<LoadDetail>).detail.doc));
    view.addEventListener("create-overlay", () => controller.overlayReady());
    view.addEventListener("relocate", () => controller.relocated());
    controller.setActive(true);
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const doc = () => renderer.getContents()[0]!.doc;
    const insets = () => [...doc().querySelectorAll<HTMLElement>("foliate-inset")];
    const shown = (inset: HTMLElement) => inset.shadowRoot?.textContent ?? "";
    /** Until everything asked for is answered and on the page. */
    const settle = async () => {
      const until = performance.now() + 8_000;
      for (let quiet = 0, before = -1; quiet < 4; ) {
        assert(performance.now() < until, "The page never came to rest");
        await new Promise((resolve) => setTimeout(resolve, 60));
        const now = requests.length;
        quiet = now === before && insets().every((inset) => shown(inset) !== "…") ? quiet + 1 : 0;
        before = now;
      }
      await frames();
    };
    await view.goTo(0);
    await renderer.waitForCurrentRender();
    if ("whenLaidOut" in renderer) await (renderer.whenLaidOut as () => Promise<void>)();
    await frames();
    return {
      view,
      renderer,
      controller,
      content,
      requests,
      failures: () => failures,
      nothingHere: () => nothingHere,
      doc,
      insets,
      shown,
      settle,
      async show(placement: PluginPagePlacement | null) {
        const layout = lay(placement);
        controller.show(placement ? [{ content, placement }] : []);
        await settle();
        return layout;
      },
      close() {
        controller.close();
        void view.close();
        view.remove();
        for (const url of urls) URL.revokeObjectURL(url);
      },
    };
  };
  type Opened = Awaited<ReturnType<typeof open>>;

  const check = async (name: string, options: Parameters<typeof open>[0], run: (page: Opened) => Promise<void>) => {
    if (only && !name.includes(only)) return;
    let page: Opened | undefined;
    try {
      page = await open(options);
      await run(page);
      results.push({ name, passed: true });
    } catch (error) {
      results.push({
        name,
        passed: false,
        details: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
    } finally {
      page?.close();
    }
  };

  /** Each text node of a document, with a position in the middle of it. */
  const middles = (doc: Document) => {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const ranges: Range[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue?.trim() ? node.nodeValue.length : 0;
      if (!length) continue;
      const range = doc.createRange();
      range.setStart(node, length >> 1);
      range.setEnd(node, length);
      ranges.push(range);
    }
    return ranges;
  };
  const visibleText = (view: View) => view.lastLocation?.range?.toString().replace(/\s+/g, " ").trim() ?? "";
  /** The first box of a range on the page in front of the reader. */
  const firstBox = (target: Element | Range) =>
    [...target.getClientRects()].find(({ width, height }) => width > 0 && height > 0);

  for (const direction of ["ltr", "rtl", "vertical-rl"] as const)
    for (const mode of ["scroll", "paginated-single", "paginated-double"] as const)
      for (const placement of ["below", "beside", "margin"] as const)
        await check(
          `${direction}/${mode}/${placement}: positions, text and place are the book's own, and it goes without a trace`,
          { mode, direction },
          async ({ view, renderer, doc, insets, show, content, requests }) => {
            const source = doc().body.innerHTML;
            const text = doc().body.textContent;
            const cfis = middles(doc()).map((range) => view.getCFI(0, range));
            for (let turn = 0; turn < 3; turn += 1) await renderer.next();
            await new Promise((resolve) => setTimeout(resolve, 300));
            const first = visibleText(view).slice(0, 24);
            assert(first.length > 10, `Nothing to hold on to: ${first}`);
            await show(placement);
            assert(
              insets().length > 4,
              `Only ${insets().length} notes for ${requests.length} requests of ${content.id}`,
            );
            assert(doc().body.textContent === text, "The document's text changed");
            const after = middles(doc()).map((range) => view.getCFI(0, range));
            const moved = after.findIndex((cfi, index) => cfi !== cfis[index]);
            assert(moved < 0, `Position ${moved} became ${after[moved]} from ${cfis[moved]}`);
            assert(visibleText(view).includes(first), `Was at “${first}”, is at “${visibleText(view).slice(0, 80)}”`);
            await show(null);
            assert(insets().length === 0, "Notes stayed after they were turned off");
            assert(doc().body.innerHTML === source, "The document kept something of the notes");
            assert(visibleText(view).includes(first), `Turned off, is at “${visibleText(view).slice(0, 80)}”`);
          },
        );

  for (const direction of ["ltr", "rtl", "vertical-rl"] as const)
    for (const mode of ["scroll", "paginated-single"] as const)
      for (const placement of ["beside", "margin"] as const) {
        const height = direction === "vertical-rl" ? 1200 : 800;
        await check(
          `${direction}/${mode}/${placement}: notes stand level with their paragraph, beside it and clear of all other text`,
          { mode, direction, height },
          async ({ doc, insets, show }) => {
            await show(placement);
            const vertical = direction === "vertical-rl";
            const texts = middles(doc()).flatMap((range) => {
              range.setStart(range.startContainer, 0);
              return [...range.getClientRects()];
            });
            const beside = insets().filter((inset) => inset.dataset.raPlace === placement);
            assert(beside.length > 4, `Only ${beside.length} notes stand beside their paragraphs`);
            const apart: number[] = [];
            for (const inset of beside) {
              const own = doc().createRange();
              own.selectNodeContents(inset.parentElement!);
              own.setStartAfter(inset);
              const line = firstBox(own)!;
              const note = firstBox(inset)!;
              const level = vertical ? Math.abs(note.right - line.right) : Math.abs(note.top - line.top);
              // Notes in a margin wait for the one before them.
              if (placement === "beside")
                assert(level < 24, `A note stands ${level}px from its paragraph's first line`);
              // Past the end of the paragraph's lines, on whichever page both of them are.
              const block = [...inset.parentElement!.getClientRects()].find((box) =>
                vertical
                  ? box.right > note.left && box.left < note.right && Math.abs(box.top - note.top) < height / 2
                  : box.bottom > note.top && box.top < note.bottom && Math.abs(box.left - note.left) < 600,
              );
              if (!block) continue;
              const past = vertical
                ? note.top - block.bottom
                : direction === "rtl"
                  ? block.left - note.right
                  : note.left - block.right;
              const indented = inset.parentElement!.parentElement !== doc().body;
              if (placement === "beside" || past > -block.width)
                assert(
                  past > 20 && past < (indented ? 150 : 60),
                  `A note stands ${past}px past its “${inset.parentElement!.textContent!.slice(0, 20)}”`,
                );
              // The second column repeats the first: every note is as far from where its block's text starts.
              if (placement === "beside")
                apart.push(
                  -Math.round(Number.parseFloat(getComputedStyle(inset.parentElement!).paddingInlineStart)) +
                    Math.round(
                      vertical
                        ? note.top - block.top
                        : direction === "rtl"
                          ? block.right - note.right
                          : note.left - block.left,
                    ),
                );
              for (const box of inset.getClientRects())
                for (const other of texts) {
                  const across = Math.min(box.right, other.right) - Math.max(box.left, other.left);
                  const down = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
                  assert(!(across > 2 && down > 2), `A note lies ${across}×${down} over the book's own text`);
                }
            }
            const spread = apart.length ? Math.max(...apart) - Math.min(...apart) : 0;
            assert(spread <= 2, `The column of notes is ragged by ${spread}px: ${apart.join(" ")}`);
          },
        );
      }

  await check(
    "a narrow page puts what belongs beside the text under it",
    { width: 390, height: 780 },
    async ({ insets, show }) => {
      const layout = await show("beside");
      assert(layout.side === null, "Two columns were offered on a phone");
      assert(
        insets().length > 1 && insets().every((inset) => inset.dataset.raPlace === "below"),
        "A note is not below",
      );
    },
  );

  await check(
    "a note longer than a page is turned through, page by page, to the end of the chapter",
    {
      width: 500,
      height: 500,
      body: `<p>Before the long one.</p><p id="long">A short paragraph.</p><p>After the long one.</p>`,
      provide: ({ passages }) =>
        Object.fromEntries(
          passages.map(({ id, text }) => [
            id,
            { kind: "text", text: text.startsWith("A short") ? "Endless words follow. ".repeat(400) : "Short." },
          ]),
        ),
    },
    async ({ view, renderer, show }) => {
      await show("below");
      const pages = renderer.pages;
      assert(pages > 6, `The note takes ${pages} pages`);
      const seen: number[] = [];
      for (let turn = 0; turn < pages + 2 && !visibleText(view).includes("The next chapter"); turn += 1) {
        seen.push(renderer.page);
        await renderer.next();
        await new Promise((resolve) => setTimeout(resolve, 130));
      }
      assert(visibleText(view).includes("The next chapter"), `Never got past the note: pages ${seen.join(", ")}`);
      assert(
        seen.every((page, index) => index === 0 || page > seen[index - 1]!),
        `The pages went ${seen.join(", ")}`,
      );
    },
  );

  for (const direction of ["ltr", "vertical-rl"] as const)
    await check(
      `${direction}: words stand over the words they are about, and the lines stay where they broke`,
      { direction, provide: mark, placements: ["above", "margin", "below"] },
      async ({ doc, renderer, show, insets }) => {
        await show("above");
        assert(insets().length === 0, "Words over the text took room in it");
        const { overlayer } = renderer.getContents()[0]!;
        const words = [...overlayer!.element.querySelectorAll("text")];
        assert(words.length > 5, `Only ${words.length} words are shown`);
        const word = words[0]!;
        const range = doc().createRange();
        const node = [...doc().querySelectorAll("p")].find((p) => p.textContent?.includes("goes"))!.firstChild!;
        const at = node.nodeValue!.indexOf("goes");
        range.setStart(node, at);
        range.setEnd(node, at + 4);
        const below = range.getBoundingClientRect();
        const frame = doc().defaultView!.frameElement!.getBoundingClientRect();
        const box = word.getBoundingClientRect();
        const middle =
          direction === "ltr"
            ? box.left + box.width / 2 - frame.left - (below.left + below.width / 2)
            : box.top + box.height / 2 - frame.top - (below.top + below.height / 2);
        const gap = direction === "ltr" ? below.top - (box.bottom - frame.top) : box.left - frame.left - below.right;
        assert(Math.abs(middle) < 3, `The word stands ${middle}px off the middle of its own`);
        assert(gap > -6 && gap < 8, `The word stands ${gap}px over its own`);
        await show(null);
        assert(!overlayer!.element.querySelector("text"), "Words stayed after they were turned off");
      },
    );

  let refusals = 0;
  await check(
    "a failure is said once on the page, stops the asking, and asking again brings the notes",
    {
      provide: (request) => {
        if (refusals++ < 2) throw new Error("no network");
        return translate(request);
      },
    },
    async ({ failures, insets, shown, show, settle, requests }) => {
      await show("below");
      const said = insets().filter((inset) => shown(inset).includes("It failed"));
      assert(said.length === 1, `The failure is said ${said.length} times`);
      const before = requests.length;
      assert(before <= 2, `It went on asking: ${before} requests`);
      assert(failures().size === 1, "The failure was not reported");
      failures().get("plugin:content")!.retry();
      await settle();
      assert(!insets().some((inset) => shown(inset).includes("It failed")), "The failure stayed on the page");
      assert(insets().length > 2 && failures().size === 0, "Asking again brought nothing");
    },
  );

  let silent = true;
  await check(
    "a plugin with nothing to say about the page is told of, until it has something",
    { provide: (request) => (silent ? {} : translate(request)) },
    async ({ nothingHere, insets, show, settle, controller, content }) => {
      assert(!nothingHere(), "Nothing was missed before anything was asked for");
      await show("below");
      assert(nothingHere() && !insets().length, "The empty answer was not told of");
      silent = false;
      const revised = { ...content, state: { revision: 1, visible: true, enabled: true } };
      controller.show([{ content: revised, placement: "below" }]);
      await settle();
      assert(!nothingHere() && insets().length > 2, "What came later was not told of");
    },
  );

  await check(
    "only what is read and a little more is asked for, and nothing twice",
    {},
    async ({ requests, show, renderer, settle }) => {
      await show("below");
      const asked = () => requests.flatMap(({ passages }) => passages.map(({ text }) => text));
      const characters = asked().join("").length;
      assert(characters < 9_000, `${characters} characters were asked for at once`);
      await renderer.next();
      await settle();
      await show("beside");
      assert(new Set(asked()).size === asked().length, "A paragraph was asked for twice");
      assert(
        requests.every(({ passages }) => passages.length <= 8),
        "A request was too large",
      );
    },
  );

  return results;
}
