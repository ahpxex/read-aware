import type { BookFile } from "@foliate/book";
import { makePDFFixture, makeScannedPDFFixture } from "../fixtures/foliate-pdf";
import { anchorRangeOf, canvasPixels } from "./runtime-assertions";

type Modules = {
  pdf: typeof import("@foliate/pdf");
  view: typeof import("@foliate/view");
  fixed: typeof import("@foliate/fixed-layout");
};
type Result = { name: string; passed: boolean; details?: string };

export async function runPDFRegressions(modules: Modules): Promise<Result[]> {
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
  const equal = (actual: unknown, expected: unknown, what?: string) => {
    if (actual !== expected)
      throw new Error(`${what ? `${what}: ` : ""}Expected ${String(expected)}, received ${String(actual)}`);
  };
  const waitFor = async (stage: string, condition: () => boolean) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${stage} (window hidden: ${document.hidden})`);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };
  const bytes = await makePDFFixture();
  const file = new File([bytes], "fixture.pdf", { type: "application/pdf" });

  await check("PDF restores a later page before the first scroll layout", async () => {
    const book = await modules.pdf.makePDF(file);
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    try {
      await view.open(book);
      const renderer = view.renderer;
      if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
      renderer.setLayout("scrolled", 1);
      // Do not measure the host or wait for a frame before restoring: the
      // real opening path can arrive before the shadow stylesheet is applied.
      await view.goTo("epubcfi(/6/6)");
      equal(renderer.index, 2);
      equal(view.lastLocation?.section.current, 2);
      if (!renderer.getContents().some((content) => content.index === 2))
        throw new Error("Saved page was not rendered");
    } finally {
      await view.close();
      view.remove();
      await book.destroy();
    }
  });

  await check(
    "PDF: an address inside a page is gone to once the page has its text, and shown from its start",
    async () => {
      // Enough pages that only those near the reader are live.
      const long = new File([await makePDFFixture([600, 800], 20)], "long.pdf", { type: "application/pdf" });
      const book = await modules.pdf.makePDF(long);
      const view = new modules.view.View();
      view.style.cssText =
        "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
      document.body.append(view);
      try {
        await view.open(book);
        const renderer = view.renderer;
        if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
        renderer.setLayout("scrolled", 1);
        const target = 18;
        const page = () => renderer.getContents().find((content) => content.index === target)?.doc;
        const lines = () => Array.from(page()?.querySelectorAll(".textLayer span") ?? []);
        await view.goTo(target);
        await waitFor("the target page's text", () => lines().length >= 2);
        // Both typeset lines of the page: one unit of text across a line break.
        const range = page()!.createRange();
        range.setStart(lines()[0].firstChild!, 0);
        range.setEnd(lines()[1].firstChild!, lines()[1].textContent!.length);
        const cfi = view.getCFI(target, range);
        // Far away, the page is torn down; its text is gone with it.
        await view.goTo(0);
        await waitFor("the target page to leave", () => !page());
        await view.goTo(cfi);
        equal(renderer.index, target);
        if (lines().length < 2) throw new Error("The jump returned before the page had its text");
        const host = renderer.getBoundingClientRect();
        const frame = page()!.defaultView!.frameElement!.getBoundingClientRect();
        const top = frame.top + lines()[0].getBoundingClientRect().top - host.top;
        const bottom = frame.top + lines()[1].getBoundingClientRect().bottom - host.top;
        // From its start, a little below the top of the reading area — all of it.
        if (top < 20 || top > 110) throw new Error(`The address was shown ${top}px below the top`);
        if (bottom > renderer.clientHeight) throw new Error(`The address ends ${bottom}px down, out of view`);
        // The same through a zoom: a range gone to on a page already live.
        renderer.setZoom({ fit: "width", factor: 2 });
        await waitFor("the zoomed text", () => lines().length >= 2 && !!lines()[0].firstChild);
        const again = page()!.createRange();
        again.setStart(lines()[0].firstChild!, 0);
        again.setEnd(lines()[1].firstChild!, 3);
        renderer.scrollTop -= 400;
        await renderer.scrollToAnchor(again);
        const zoomedFrame = page()!.defaultView!.frameElement!.getBoundingClientRect();
        const zoomedTop =
          zoomedFrame.top + lines()[0].getBoundingClientRect().top - renderer.getBoundingClientRect().top;
        if (zoomedTop < 20 || zoomedTop > 110)
          throw new Error(`Zoomed, the range was shown ${zoomedTop}px below the top`);
      } finally {
        await view.close();
        view.remove();
        await book.destroy();
      }
    },
  );

  await check("PDF: the renderer is at the book's start or end only on its first or last page's edge", async () => {
    const book = await modules.pdf.makePDF(new File([await makePDFFixture([600, 800], 4)], "start.pdf"));
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    try {
      await view.open(book);
      const renderer = view.renderer;
      if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
      renderer.setLayout("scrolled", 1);
      await view.goTo(0);
      await waitFor("the scrolled stack", () => renderer.viewSize > renderer.clientHeight);
      equal(renderer.atStart, true);
      // Scrolled flow: the stack holds the whole book, so any way down is past its start.
      renderer.scrollTop = 40;
      equal(renderer.atStart, false);
      await view.goTo(2);
      equal(renderer.atStart, false);
      await view.goTo(0);
      equal(renderer.atStart, true);
      equal(renderer.atEnd, false);
      // The foot of the stack is the book's end; a little above it is not.
      renderer.scrollTop = renderer.viewSize;
      equal(renderer.atEnd, true);
      equal(renderer.atStart, false);
      renderer.scrollTop -= 40;
      equal(renderer.atEnd, false);

      const last = book.sections.length - 1;
      renderer.setLayout("paginated", 1);
      await view.goTo(0);
      equal(renderer.atStart, true);
      equal(renderer.atEnd, false);
      await view.next();
      equal(renderer.atStart, false);
      await view.prev();
      equal(renderer.atStart, true);
      await view.goTo(last);
      equal(renderer.atEnd, true);
      await view.prev();
      equal(renderer.atEnd, false);
      await view.next();
      equal(renderer.atEnd, true);
    } finally {
      await view.close();
      view.remove();
      await book.destroy();
    }
  });

  await check("PDF: a two-page spread shown a page at a time ends on its last page, not its first", async () => {
    // Spreads pair pages as [p0], [p1 p2], [p3 p4]: with five pages the last
    // spread is whole, with four its second side is blank. A tall view shows
    // one side at a time, so the spread's first side still has a page after it.
    for (const pages of [5, 4]) {
      const book = await modules.pdf.makePDF(new File([await makePDFFixture([600, 800], pages - 3)], "spread.pdf"));
      const view = new modules.view.View();
      view.style.cssText =
        "display:block;position:fixed;left:0;top:0;width:400px;height:800px;opacity:0;pointer-events:none;z-index:-1";
      document.body.append(view);
      try {
        const renderer = new modules.fixed.FixedLayout();
        equal(renderer.atEnd, false, "A renderer showing nothing is not at the end");
        await view.open(book);
        const shown = view.renderer;
        if (!(shown instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
        shown.setLayout("paginated", 2);
        await view.goTo(0);
        equal(shown.atStart, true, `${pages} pages: atStart on the first page`);
        equal(shown.atEnd, false, `${pages} pages: atEnd on the first page`);
        await view.goTo(3);
        equal(shown.index, 3, "The tall view does not show one page of the spread at a time");
        equal(shown.atEnd, pages === 4, `${pages} pages: the spread's first side`);
        if (pages === 5) {
          await view.next();
          equal(shown.index, 4, "Turning on did not reveal the spread's other page");
          equal(shown.atEnd, true, "atEnd on the spread's second side");
          await view.prev();
          equal(shown.index, 3, "Turning back did not return to the first side");
          equal(shown.atEnd, false, "atEnd back on the spread's first side");
        }
      } finally {
        await view.close();
        view.remove();
        await book.destroy();
      }
    }
  });

  await check("PDF: a turn past either end reports the book's edge, and none before it does", async () => {
    for (const [flow, columns, width] of [
      ["scrolled", 1, 900],
      ["paginated", 1, 900],
      ["paginated", 2, 900],
      // One page of a spread at a time.
      ["paginated", 2, 400],
    ] as const) {
      const what = `${flow}, ${columns} across, ${width}px`;
      const book = await modules.pdf.makePDF(new File([await makePDFFixture([600, 800], 2)], "edges.pdf"));
      const view = new modules.view.View();
      view.style.cssText = `display:block;position:fixed;left:0;top:0;width:${width}px;height:600px;opacity:0;pointer-events:none;z-index:-1`;
      document.body.append(view);
      try {
        await view.open(book);
        const renderer = view.renderer;
        if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
        renderer.setLayout(flow, columns);
        await view.goTo(0);
        const edges: number[] = [];
        renderer.addEventListener("edge", (event) => edges.push((event as CustomEvent<{ dir: number }>).detail.dir));
        let turns = 0;
        for (; turns < 30 && !renderer.atEnd; turns++) await view.next();
        equal(renderer.atEnd, true, `${what}: turning on reached the end`);
        equal(edges.join(), "", `${what}: edges reported on the way`);
        const index = renderer.index;
        await view.next();
        equal(edges.join(), "1", `${what}: a turn past the end`);
        equal(renderer.index, index, `${what}: page after a turn past the end`);
        equal(renderer.atEnd, true, `${what}: still at the end`);
        for (; turns < 60 && !renderer.atStart; turns++) await view.prev();
        equal(renderer.atStart, true, `${what}: turning back reached the start`);
        equal(edges.join(), "1", `${what}: edges reported on the way back`);
        await view.prev();
        equal(edges.join(), "1,-1", `${what}: a turn before the start`);
      } finally {
        await view.close();
        view.remove();
        await book.destroy();
      }
    }
  });

  await check("PDF: a wheel the reader claimed over a page does not also scroll the stack", async () => {
    const book = await modules.pdf.makePDF(file);
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    try {
      await view.open(book);
      const renderer = view.renderer;
      if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
      renderer.setLayout("scrolled", 1);
      await view.goTo(1);
      const doc = renderer.getContents().find((content) => content.index === 1)?.doc;
      if (!doc) throw new Error("The page is not live");
      const WheelEventOfPage = (doc.defaultView as Window & typeof globalThis).WheelEvent;
      const wheel = () =>
        doc.body.dispatchEvent(new WheelEventOfPage("wheel", { deltaY: 90, bubbles: true, cancelable: true }));
      const top = renderer.scrollTop;
      wheel();
      equal(renderer.scrollTop, top + 90);
      // A listener on the page's document — where the reader puts its own —
      // is asked before the stack scrolls.
      const claim = (event: Event) => event.preventDefault();
      doc.addEventListener("wheel", claim, { passive: false });
      wheel();
      doc.removeEventListener("wheel", claim);
      equal(renderer.scrollTop, top + 90);
    } finally {
      await view.close();
      view.remove();
      await book.destroy();
    }
  });

  await check("PDF parses through byte ranges, extracts text and resolves outline sections", async () => {
    let slices = 0;
    const source: BookFile = {
      name: file.name,
      size: file.size,
      type: file.type,
      arrayBuffer: () => {
        throw new Error("Whole-file reads are not allowed");
      },
      slice: (start, end, type) => {
        slices++;
        return file.slice(start, end, type);
      },
    };
    const book = await modules.pdf.makePDF(source);
    let pageURL: string | undefined;
    try {
      equal(book.metadata.title, "PDF Engine Fixture");
      equal(book.sections.length, 3);
      equal(await book.sections[1].getText(), "Hello PDF world\nGo to final chapter");
      const [chapterHref, firstHref] = [book.toc?.[1]?.href, book.toc?.[0]?.href];
      if (!chapterHref || !firstHref) throw new Error("PDF outline entries have no destinations");
      equal((await book.resolveHref(chapterHref))?.index, 2);
      equal((await book.splitTOCHref(firstHref))?.[0], "page:2");
      if (slices < 1) throw new Error("Range transport was not used");
      const [a, b] = await Promise.all([book.sections[1].load(), book.sections[1].load()]);
      equal(a.src, b.src);
      pageURL = a.src;
      const cover = await book.getCover();
      equal(cover?.type, "image/png");
      if (!cover || cover.size < 100) throw new Error("Leading blank leaf hid the cover");
    } finally {
      await book.destroy();
    }
    let revoked = false;
    try {
      await fetch(pageURL!);
    } catch {
      revoked = true;
    }
    equal(revoked, true);
  });

  // 8598aa0d: WKWebView runs no animation frames while the window is
  // occluded. A cover rendered with PDF.js's display intent paces itself on
  // them, so every cover of a batch imported while the reader looked at
  // another window timed out, and the shelf stayed blank.
  await check("PDF cover renders while the window runs no animation frames", async () => {
    const book = await modules.pdf.makePDF(file);
    const { requestAnimationFrame, cancelAnimationFrame } = window;
    window.requestAnimationFrame = () => 0;
    window.cancelAnimationFrame = () => {};
    try {
      const cover = await book.getCover();
      equal(cover?.type, "image/png", "cover type");
      if (!cover || cover.size < 100) throw new Error("No cover without animation frames");
    } finally {
      window.requestAnimationFrame = requestAnimationFrame;
      window.cancelAnimationFrame = cancelAnimationFrame;
      await book.destroy();
    }
  });

  await check("PDF raster, CFI, annotations and dark palette survive redraws", async () => {
    const book = await modules.pdf.makePDF(file);
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    try {
      await view.open(book);
      const renderer = view.renderer;
      if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
      renderer.setLayout("paginated", 1);
      await view.goTo(1);
      const content = () => renderer.getContents().find((content) => content.index === 1);
      await waitFor("initial PDF raster and text", () => !!content()?.doc.querySelector(".textLayer span"));
      const doc = content()!.doc;
      const text = Array.from(doc.querySelectorAll(".textLayer span")).find(
        (span) => span.textContent === "Hello PDF world",
      )?.firstChild;
      if (!text) throw new Error("PDF text layer is missing fixture text");
      const range = doc.createRange();
      range.setStart(text, 10);
      range.setEnd(text, 15);
      const cfi = view.getCFI(1, range);
      equal(anchorRangeOf(view.resolveCFI(cfi), doc).toString(), "world");
      const originalCount = doc.querySelectorAll(".textLayer span").length;
      const original = doc.querySelector("canvas");
      if (!original) throw new Error("PDF has no canvas");
      const pixels = canvasPixels(original);
      if (!pixels.some((value, i) => i % 4 !== 3 && value < 80)) throw new Error("Blank PDF raster");
      renderer.setPageColors({ background: "#101010", foreground: "#eeeeee" });
      await waitFor(
        "PDF palette redraw",
        () =>
          doc.querySelector("canvas") !== original && doc.querySelectorAll(".textLayer span").length === originalCount,
      );
      equal(anchorRangeOf(view.resolveCFI(cfi), doc).toString(), "world");
      const canvas = doc.querySelector("canvas")!;
      const background = canvasPixels(canvas, 5, 5, 1, 1);
      if (Math.abs(background[0] - 16) > 2) throw new Error(`Wrong painted PDF background: ${background[0]}`);
      const link = doc.querySelector<HTMLAnchorElement>(".annotationLayer a");
      if (!link) throw new Error("PDF link annotation is missing");
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await waitFor("PDF link navigation", () => renderer.index === 2);
    } finally {
      await view.close();
      view.remove();
      await book.destroy();
    }
  });

  await check("PDF: a light palette colors the paper, whether or not the page paints its own", async () => {
    const book = await modules.pdf.makePDF(file);
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    try {
      await view.open(book);
      const renderer = view.renderer;
      if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
      // Before the first page shows, as the reader applies its palette.
      renderer.setPageColors({ background: "#f4ecd8" });
      renderer.setLayout("scrolled", 1);
      await view.goTo(0);
      const raster = (index: number) =>
        renderer
          .getContents()
          .find((content) => content.index === index)
          ?.doc.querySelector<HTMLCanvasElement>("#canvas > canvas");
      const pixel = (index: number, x: number, y: number) => {
        const canvas = raster(index)!;
        return Array.from(canvasPixels(canvas, x * canvas.width, y * canvas.height, 1, 1).slice(0, 3));
      };
      const near = (actual: number[], expected: number[], what: string) => {
        if (actual.some((channel, i) => Math.abs(channel - expected[i]) > 3))
          throw new Error(`${what}: expected ${expected.join(",")}, received ${actual.join(",")}`);
      };
      await waitFor("both pages to raster", () => !!raster(0) && !!raster(1));
      // The page that paints a white sheet of its own, and the one that leaves its paper bare.
      near(pixel(0, 0.5, 0.5), [244, 236, 216], "paper of a page that paints its own");
      near(pixel(1, 0.9, 0.9), [244, 236, 216], "paper of a page that paints none");
      // Ink stays ink: the middle of the fixture's black square (30–230 × 200–400 from the top).
      near(pixel(1, 130 / 600, 300 / 800), [0, 0, 0], "black ink on tinted paper");
      // And as authored again when the palette is let go.
      renderer.setPageColors(null);
      const tinted = raster(0);
      await waitFor("the page redrawn as authored", () => !!raster(0) && raster(0) !== tinted);
      near(pixel(0, 0.5, 0.5), [255, 255, 255], "paper as authored");
    } finally {
      await view.close();
      view.remove();
      await book.destroy();
    }
  });

  for (const flow of ["paginated", "scrolled"] as const)
    await check(`PDF ${flow}: the pictures of pages left behind are let go of as the book is read`, async () => {
      const pages = 40;
      const book = await modules.pdf.makePDF(new File([await makeScannedPDFFixture(pages)], "scan.pdf"));
      // The decoded pictures PDF.js draws the pages from; a closed one has no width.
      const pictures = new Set<ImageBitmap>();
      const context = CanvasRenderingContext2D.prototype;
      const drawImage = context.drawImage;
      context.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
        if (args[0] instanceof ImageBitmap) pictures.add(args[0]);
        return Reflect.apply(drawImage, this, args);
      } as typeof drawImage;
      const held = () => [...pictures].filter((picture) => picture.width > 0).length;
      // The pages' own canvases, which only the garbage collector would free otherwise.
      const canvases = new Set<HTMLCanvasElement>();
      const drawn = () => [...canvases].filter((canvas) => canvas.width > 0).length;
      const view = new modules.view.View();
      view.style.cssText =
        "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
      document.body.append(view);
      try {
        await view.open(book);
        const renderer = view.renderer;
        if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
        renderer.setLayout(flow, 1);
        for (let page = 0; page < pages; page++) {
          await view.goTo(page);
          const doc = () => renderer.getContents().find((content) => content.index === page)?.doc;
          await waitFor(`page ${page}`, () => !!doc()?.querySelector("#canvas canvas"));
          for (const { doc: shown } of renderer.getContents())
            for (const canvas of shown.querySelectorAll("canvas")) canvases.add(canvas);
        }
        if (pictures.size < pages) throw new Error(`Only ${pictures.size} of ${pages} pictures were drawn`);
        // The renderer keeps some pages warm around the reader, never the book.
        await waitFor(`the pictures to go, ${held()} held`, () => held() <= 14);
        if (canvases.size < pages) throw new Error(`Only ${canvases.size} of ${pages} canvases were seen`);
        await waitFor(`the canvases to go, ${drawn()} held`, () => drawn() <= 14);
        // The pages still shown are drawn, and need what they were drawn from no more.
        await waitFor(`the pictures of the shown pages to go, ${held()} held`, () => held() === 0);
        if (drawn() === 0) throw new Error("The shown page is no longer drawn");
        // Drawn anew at another size, a page is decoded again.
        const decoded = pictures.size;
        renderer.setZoom({ ...renderer.zoom, factor: 1.5 });
        await waitFor("the shown page drawn anew", () => pictures.size > decoded);
        await waitFor("its picture to go again", () => held() === 0);
        // One read again is decoded again.
        await view.goTo(0);
        await waitFor("the first page again", () => {
          const first = renderer.getContents().find((content) => content.index === 0)?.doc;
          return !!first?.querySelector("#canvas canvas");
        });
      } finally {
        context.drawImage = drawImage;
        await view.close();
        view.remove();
        await book.destroy();
      }
      equal(held(), 0, "pictures held once the book is closed");
      equal(drawn(), 0, "canvases held once the book is closed");
    });

  // What a drawn page costs is its pixels: pages as wide as a large screen
  // may not be kept by the dozen, however short the document.
  for (const flow of ["paginated", "scrolled"] as const)
    await check(
      `PDF ${flow}: the pages kept drawn share a budget, and a book at rest keeps the shown one`,
      async () => {
        const pages = 10;
        const book = await modules.pdf.makePDF(new File([await makeScannedPDFFixture(pages)], "scan.pdf"));
        const view = new modules.view.View();
        const [width, height] = [2800, 2000].map((pixels) => Math.round(pixels / devicePixelRatio));
        view.style.cssText = `display:block;position:fixed;left:0;top:0;width:${width}px;height:${height}px;opacity:0;pointer-events:none;z-index:-1`;
        document.body.append(view);
        try {
          await view.open(book);
          const renderer = view.renderer;
          if (!(renderer instanceof modules.fixed.FixedLayout)) throw new Error("Wrong renderer");
          renderer.setLayout(flow, 1);
          renderer.setZoom({ fit: "width", factor: 1 });
          // Every page drawn so far, wherever the renderer keeps it.
          const canvases = new Map<HTMLCanvasElement, number>();
          renderer.addEventListener("rendered", (event) => {
            const { index } = (event as CustomEvent<{ index: number }>).detail;
            for (const { doc, index: at } of renderer.getContents())
              if (at === index) for (const canvas of doc.querySelectorAll("canvas")) canvases.set(canvas, index);
          });
          const kept = () => [
            ...new Set([...canvases].filter(([canvas]) => canvas.width > 0).map(([, index]) => index)),
          ];
          const settled = async () => {
            let last = "";
            await waitFor("the pages around the reader", () => {
              const now = kept().join();
              const same = !!now && now === last;
              last = now;
              return same;
            });
            await new Promise((resolve) => setTimeout(resolve, 300));
          };
          for (let page = 0; page < 6; page++) {
            await view.goTo(page);
            await waitFor(`page ${page}`, () => kept().includes(page));
          }
          await settled();
          if (kept().length > 4) throw new Error(`${kept().length} pages of ${pages} stay drawn: ${kept().join(", ")}`);
          renderer.setAtRest(true);
          await waitFor(`only the shown page, ${kept().join(", ")} kept`, () => kept().length === 1);
          equal(kept()[0], 5, "the page kept at rest");
          renderer.setAtRest(false);
          await waitFor("the next page again", () => kept().includes(6));
        } finally {
          await view.close();
          view.remove();
          await book.destroy();
        }
      },
    );

  for (const synchronous of [false, true])
    await check(
      `PDF ${synchronous ? "synchronous" : "asynchronous"} range read failures reject instead of hanging`,
      async () => {
        const source: BookFile = {
          name: "broken.pdf",
          size: file.size,
          type: "application/pdf",
          arrayBuffer: () => {
            const error = new Error("Expected fixture read failure");
            if (synchronous) throw error;
            return Promise.reject(error);
          },
          slice: () => source,
        };
        let failed = false;
        try {
          const book = await modules.pdf.makePDF(source);
          await book.destroy();
        } catch (error) {
          failed = String(error).includes("Expected fixture read failure");
        }
        equal(failed, true);
      },
    );
  return results;
}
