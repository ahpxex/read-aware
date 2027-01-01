import type { Book } from "@foliate/book";
import type { Paginator } from "@foliate/paginator";
import type { LoadDetail, RelocateDetail } from "@foliate/renderer";
import { focusWithReadingSource, readingNativeInput } from "@/features/reader/lib/reading-document-input";
import { readingRenderActor } from "@/features/reader/lib/reading-render-context";
import { actorCause, causalActor } from "@/platform/domain-actor";

type Result = { name: string; passed: boolean; details?: string };

export async function runPaginatorRegressions(PaginatorClass: typeof Paginator): Promise<Result[]> {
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
  const equal = (actual: unknown, expected: unknown) => {
    if (actual !== expected) throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
  };
  const mount = () => {
    const renderer = new PaginatorClass();
    renderer.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(renderer);
    return renderer;
  };
  const page = (text: string, style = "") =>
    URL.createObjectURL(
      new Blob([`<!doctype html><html><head><style>${style}</style></head><body><p>${text}</p></body></html>`], {
        type: "text/html",
      }),
    );
  const dispose = (renderer: Paginator, urls: string[]) => {
    renderer.destroy();
    renderer.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };

  for (const flow of ["paginated", "scrolled"])
    await check(`${flow} navigation and expansion retain context while a native step starts a new one`, async () => {
      const urls = [page("First ".repeat(200)), page("Second ".repeat(200))],
        renderer = mount();
      const initial = {},
        target = {},
        events: RelocateDetail[] = [],
        loads: LoadDetail[] = [];
      renderer.addEventListener("relocate", (event) => events.push((event as CustomEvent<RelocateDetail>).detail));
      renderer.addEventListener("load", (event) => loads.push((event as CustomEvent<LoadDetail>).detail));
      try {
        renderer.setAttribute("flow", flow);
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0, context: initial });
        equal(events.at(-1)?.context, initial);
        equal(loads.at(-1)?.context, initial);
        await renderer.goTo({ index: 1, context: target });
        equal(events.at(-1)?.context, target);
        equal(loads.at(-1)?.context, target);
        renderer.render();
        equal(events.at(-1)?.context, target);
        const settings = {},
          dimensions = {};
        renderer.setStyles("body { font-size: 23px !important; line-height: 1.8 !important; }", settings);
        await renderer.getContents()[0]?.doc.fonts.ready;
        // CSS expansion keeps its operation while source-document font work settles.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        equal(events.at(-1)?.context, settings);
        renderer.setLayoutAttributes({ "max-inline-size": "470px", gap: "8%" }, dimensions);
        equal(events.at(-1)?.context, dimensions);
        await renderer.prev();
        equal(!!events.at(-1)?.context, true);
        equal(events.at(-1)?.context === dimensions, false);
      } finally {
        dispose(renderer, urls);
      }
    });

  await check(
    "native document focus retains its source and a later navigation retires the queued focus scroll",
    async () => {
      const urls = [page("Focusable content ".repeat(1500))],
        renderer = mount();
      const events: RelocateDetail[] = [];
      const frame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      renderer.addEventListener("relocate", (event) => events.push((event as CustomEvent<RelocateDetail>).detail));
      try {
        renderer.open({ sections: [{ id: 0, size: 20000, load: () => urls[0] }] });
        renderer.inputBridge = readingNativeInput;
        await renderer.goTo({ index: 0, context: {} });
        const doc = renderer.getContents()[0]!.doc;
        const first = doc.createElement("button"),
          second = doc.createElement("button");
        first.textContent = "First focus";
        second.textContent = "Superseded focus";
        doc.body.append(first, second);
        await frame();
        const origin = causalActor("plugin:focus-regression");
        const cause = (event?: RelocateDetail) =>
          event?.context ? actorCause(readingRenderActor(event.context)) : undefined;
        const start = events.length;
        focusWithReadingSource(first, origin);
        equal(doc.activeElement, first);
        await frame();
        equal(
          events.slice(start).some((event) => cause(event) === actorCause(origin)),
          true,
        );
        equal(cause(events.at(-1)), actorCause(origin));
        const old = causalActor("plugin:retired-focus"),
          current = {};
        const next = events.length;
        focusWithReadingSource(second, old);
        await renderer.goTo({ index: 0, anchor: 0, context: current });
        await frame();
        equal(
          events.slice(next).some((event) => cause(event) === actorCause(old)),
          false,
        );
        equal(events.at(-1)?.context, current);
      } finally {
        dispose(renderer, urls);
      }
    },
  );

  // The orientation and writing-mode caps on the column count live in the
  // paginator's shadow stylesheet. Written nested, Chrome < 112 dropped them
  // (issue #59): portrait views paired pages, and vertical books in a
  // landscape view took the horizontal spread.
  const vertical = "html { writing-mode: vertical-rl; }";
  for (const [name, [width, height], style, expected] of [
    ["a landscape view pairs horizontal pages", [900, 600], "", 2],
    ["a portrait view shows one horizontal page", [600, 900], "", 1],
    ["a landscape view shows one vertical page", [900, 600], vertical, 1],
    ["a portrait view pairs vertical pages", [600, 900], vertical, 2],
  ] as const)
    await check(`paginated: ${name} under a two-column cap`, async () => {
      const urls = [page("Columns of text ".repeat(3000), style)],
        renderer = mount();
      renderer.style.width = `${width}px`;
      renderer.style.height = `${height}px`;
      try {
        renderer.setLayoutAttributes({ flow: "paginated", "max-column-count": "2", "max-inline-size": "200px" }, {});
        renderer.open({ sections: [{ id: 0, size: 48000, load: () => urls[0]! }] });
        await renderer.goTo({ index: 0, context: {} });
        const root = renderer.getContents()[0]!.doc.documentElement;
        const extent = parseFloat(root.style.getPropertyValue(style ? "height" : "width"));
        const pitch =
          parseFloat(root.style.getPropertyValue("column-width")) +
          parseFloat(root.style.getPropertyValue("column-gap"));
        equal(Math.round(extent / pitch), expected);
      } finally {
        dispose(renderer, urls);
      }
    });

  await check("a touch settles only a drag, so a turn made by a tap keeps its page", async () => {
    const urls = [page("Tap to turn ".repeat(1500))],
      renderer = mount();
    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const touch = (type: string, screenX: number) => {
      const point = new Touch({
        identifier: 1,
        target: renderer,
        screenX,
        screenY: 300,
        clientX: screenX,
        clientY: 300,
      });
      const ended = type === "touchend";
      renderer.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: ended ? [] : [point],
          changedTouches: [point],
        }),
      );
    };
    try {
      renderer.setAttribute("flow", "paginated");
      renderer.open({ sections: [{ id: 0, size: 20000, load: () => urls[0] }] });
      await renderer.goTo({ index: 0, context: {} });
      await renderer.next();
      const before = renderer.page;
      // A tap: no movement, and the click it produces turns the page between
      // the lift and the frame where a drag would settle.
      touch("touchstart", 500);
      touch("touchend", 500);
      await renderer.next();
      await frame();
      await frame();
      equal(renderer.page, before + 1);
      // A short, slow-enough drag still settles back onto the page it left.
      const resting = renderer.start;
      touch("touchstart", 500);
      touch("touchmove", 490);
      touch("touchend", 490);
      equal(renderer.start === resting, false);
      await frame();
      await frame();
      equal(renderer.start, resting);
    } finally {
      dispose(renderer, urls);
    }
  });

  // At the book's last page the drag bound is closed, so a swipe can never
  // snap onto another page; only the engine's `edge` event tells the host the
  // reader pushed past the end, which is how it opens the page after
  // the last one. A swipe that merely arrives at the last page is not such a push.
  await check(
    "a swipe or a turn from the resting last page reports the book's edge; arriving there does not",
    async () => {
      const urls = [page("The last pages ".repeat(1500))],
        renderer = mount();
      const frame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const touch = (type: string, screenX: number) => {
        const point = new Touch({
          identifier: 1,
          target: renderer,
          screenX,
          screenY: 300,
          clientX: screenX,
          clientY: 300,
        });
        const ended = type === "touchend";
        renderer.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: ended ? [] : [point],
            changedTouches: [point],
          }),
        );
      };
      // A forward drag well past a quarter of the page: a turn anywhere else.
      const swipeForward = async () => {
        touch("touchstart", 700);
        for (let x = 650; x >= 300; x -= 50) touch("touchmove", x);
        touch("touchend", 300);
        // The settle waits a frame, then snaps.
        for (let i = 0; i < 3; i++) await frame();
      };
      const edges: number[] = [];
      renderer.addEventListener("edge", (event) => edges.push((event as CustomEvent<{ dir: number }>).detail.dir));
      try {
        renderer.setAttribute("flow", "paginated");
        renderer.open({ sections: [{ id: 0, size: 20000, load: () => urls[0] }] });
        await renderer.goTo({ index: 0, context: {} });
        for (let i = 0; i < 100 && !renderer.atEnd; i++) await renderer.next();
        equal(renderer.atEnd, true);
        if (edges.length) throw new Error(`Turning onto the last page reported the edge: ${edges.join()}`);
        const last = renderer.page;
        // Back one page, then swipe onto the last page: it arrives, nothing more.
        await renderer.prev();
        await frame();
        equal(renderer.atEnd, false);
        await swipeForward();
        equal(renderer.page, last);
        equal(renderer.atEnd, true);
        if (edges.length) throw new Error(`A swipe that arrived at the last page reported the edge: ${edges.join()}`);
        // From the resting last page the same swipe is a push past the end.
        await swipeForward();
        equal(renderer.page, last);
        equal(edges.join(), "1");
        // And so is a turn with nowhere to go, in either flow and either way.
        for (const flow of ["paginated", "scrolled"]) {
          edges.length = 0;
          renderer.setAttribute("flow", flow);
          await renderer.goTo({ index: 0, anchor: 1, context: {} });
          equal(renderer.atEnd, true);
          await renderer.next();
          equal(edges.join(), "1");
          equal(renderer.atEnd, true);
          await renderer.goTo({ index: 0, context: {} });
          equal(renderer.atStart, true);
          await renderer.prev();
          equal(edges.join(), "1,-1");
          equal(renderer.atStart, true);
        }
      } finally {
        dispose(renderer, urls);
      }
    },
  );

  await check("a discrete swipe (e-ink) holds the page still and turns once on release", async () => {
    const urls = [page("Swipe to turn ".repeat(1500))],
      renderer = mount();
    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const touch = (type: string, screenX: number) => {
      const point = new Touch({
        identifier: 1,
        target: renderer,
        screenX,
        screenY: 300,
        clientX: screenX,
        clientY: 300,
      });
      const ended = type === "touchend";
      renderer.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: ended ? [] : [point],
          changedTouches: [point],
        }),
      );
    };
    // A slow drag in steps: travel without the speed of a flick.
    const swipe = (from: number, to: number) => {
      touch("touchstart", from);
      const steps = 6;
      for (let i = 1; i <= steps; i++) touch("touchmove", from + ((to - from) * i) / steps);
      touch("touchend", to);
    };
    try {
      renderer.setAttribute("flow", "paginated");
      renderer.setAttribute("discrete-swipe", "");
      renderer.open({ sections: [{ id: 0, size: 20000, load: () => urls[0] }] });
      await renderer.goTo({ index: 0, context: {} });
      await renderer.next();
      const before = renderer.page,
        resting = renderer.start;
      // Short of deliberate: nothing moves during the drag or after it.
      touch("touchstart", 500);
      touch("touchmove", 480);
      equal(renderer.start, resting);
      touch("touchend", 480);
      await frame();
      await frame();
      equal(renderer.page, before);
      // A slow drag a continuous swipe would snap back from still turns, once,
      // and the page never followed the finger.
      touch("touchstart", 500);
      touch("touchmove", 470);
      touch("touchmove", 440);
      equal(renderer.start, resting);
      touch("touchend", 440);
      await frame();
      await frame();
      equal(renderer.page, before + 1);
      // And back.
      swipe(300, 400);
      await frame();
      await frame();
      equal(renderer.page, before);
    } finally {
      dispose(renderer, urls);
    }
  });

  await check("page boundaries skip non-linear sections and remain usable after a failed load", async () => {
    const urls = ["First", "Footnote", "Last"].map((text) => page(text));
    let fail = true;
    const unloaded: number[] = [];
    const book: Book = {
      sections: urls.map((url, index) => ({
        id: index,
        size: 10,
        linear: index === 1 ? "no" : "yes",
        load: async () => {
          if (index === 2 && fail) throw new Error("Expected fixture read failure");
          return url;
        },
        unload: () => {
          unloaded.push(index);
        },
      })),
    };
    const renderer = mount();
    try {
      renderer.open(book);
      await renderer.goTo({ index: 0 });
      await renderer.prev();
      equal(renderer.getContents()[0]?.index, 0);
      let rejected = false;
      try {
        await renderer.next();
      } catch {
        rejected = true;
      }
      equal(rejected, true);
      equal(renderer.getContents()[0]?.index, 0);
      fail = false;
      await renderer.next();
      equal(renderer.getContents()[0]?.index, 2);
      equal(unloaded.includes(0), true);
      await renderer.next();
      equal(renderer.getContents()[0]?.index, 2);
      await renderer.prev();
      equal(renderer.getContents()[0]?.index, 0);
    } finally {
      dispose(renderer, urls);
    }
  });

  await check("a newer navigation wins over a late section load", async () => {
    const urls = ["Slow", "Current"].map((text) => page(text));
    let complete: (url: string) => void = () => {
      throw new Error("Load not started");
    };
    const loading = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const renderer = mount();
    let released = 0;
    const old = {},
      current = {},
      observed: object[] = [];
    renderer.addEventListener("relocate", (event) => {
      const context = (event as CustomEvent<RelocateDetail>).detail.context;
      if (context) observed.push(context);
    });
    try {
      renderer.open({
        sections: [
          {
            id: 0,
            size: 10,
            load: () => loading,
            unload: () => {
              released++;
            },
          },
          { id: 1, size: 10, load: () => urls[1] },
        ],
      });
      const first = renderer.goTo({ index: 0, context: old });
      await Promise.resolve();
      await renderer.goTo({ index: 1, context: current });
      complete(urls[0]);
      await first;
      equal(renderer.getContents()[0]?.index, 1);
      equal(renderer.getContents()[0]?.doc.querySelector("p")?.textContent, "Current");
      equal(released, 1);
      equal(observed.includes(old), false);
      equal(observed.at(-1), current);
    } finally {
      dispose(renderer, urls);
    }
  });

  await check(
    "a jump made while a page turns is made once it has, the newest of several, and none after closing",
    async () => {
      const urls = [page("First ".repeat(3000)), page("Second ".repeat(3000)), page("Third ".repeat(300))],
        renderer = mount();
      const shown = () => renderer.getContents()[0]?.index;
      let open = true;
      try {
        renderer.setAttribute("flow", "paginated");
        renderer.setAttribute("animated", "");
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0, context: {} });
        const turn = renderer.next();
        await Promise.all([renderer.goTo({ index: 1, context: {} }), renderer.goTo({ index: 2, context: {} })]);
        equal(shown(), 2);
        equal(renderer.atEnd, true);
        await turn;
        equal(shown(), 2);
        // The rest after a turn that found nothing holds up no jump either.
        const pushed = renderer.next();
        await renderer.goTo({ index: 1, context: {} });
        equal(shown(), 1);
        await pushed;

        const last = renderer.next();
        const late = renderer.goTo({ index: 0, context: {} });
        renderer.destroy();
        open = false;
        await Promise.all([last, late]);
        equal(renderer.getContents().length, 0);
      } finally {
        if (open) dispose(renderer, urls);
        else {
          renderer.remove();
          urls.forEach((url) => URL.revokeObjectURL(url));
        }
      }
    },
  );

  await check("closing a paginator cancels late work and is safe before first navigation", async () => {
    const empty = mount();
    dispose(empty, []);
    const url = page("Late");
    let complete: (url: string) => void = () => {
      throw new Error("Load not started");
    };
    const loading = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const renderer = mount();
    try {
      renderer.open({ sections: [{ id: 0, size: 10, load: () => loading }] });
      const pending = renderer.goTo({ index: 0 });
      await Promise.resolve();
      renderer.destroy();
      complete(url);
      await pending;
      equal(renderer.getContents().length, 0);
    } finally {
      dispose(renderer, [url]);
    }
  });

  for (const vertical of [false, true])
    await check(
      `${vertical ? "vertical" : "horizontal"} scroll: a chapter near EOF aligns at the viewport start without a blank next step`,
      async () => {
        const styles = `body { margin:0; font:18px/28px serif; ${vertical ? "writing-mode:vertical-rl;" : ""} } p,h2 { margin:0; }`;
        const first = URL.createObjectURL(
          new Blob(
            [
              `<!doctype html><html><head><style>${styles}</style></head><body><p>${"Previous chapter text. ".repeat(600)}</p><h2 id="chapter">New chapter</h2><p>Short opening fragment.</p></body></html>`,
            ],
            { type: "text/html" },
          ),
        );
        const second = page("The chapter continues in the next source file.", styles);
        const renderer = mount();
        const events: RelocateDetail[] = [];
        renderer.addEventListener("relocate", (event) => events.push((event as CustomEvent<RelocateDetail>).detail));
        try {
          renderer.setLayoutAttributes({ flow: "scrolled", margin: "40px" });
          renderer.open({
            sections: [first, second].map((url, index) => ({ id: index, size: 1000, load: () => url })),
          });
          await renderer.goTo({ index: 0 });
          const doc = renderer.getContents()[0]!.doc;
          await doc.fonts.ready;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const contentSize = renderer.viewSize;
          const chapter = doc.getElementById("chapter")!;
          const target = { index: 0, anchor: (doc: Document) => doc.getElementById("chapter") };
          const verify = () => {
            const rect = chapter.getBoundingClientRect();
            const offset = vertical ? renderer.viewSize - rect.right - 80 : rect.top;
            // The configured outer margin is 40px per side; viewSize includes it.
            if (Math.abs(renderer.start - offset) > 1)
              throw new Error(`Target was clamped: ${renderer.start} vs ${offset}`);
            if (!events.at(-1)?.range?.toString().trim().startsWith("New chapter"))
              throw new Error("Previous chapter remains above the selected chapter");
            equal(renderer.viewSize, contentSize);
          };
          await renderer.goTo(target);
          verify();
          renderer.render();
          renderer.render();
          verify();
          // Fraction/end navigation must not land in the temporary trailing space.
          await renderer.goTo({ index: 0, anchor: 1 });
          if (renderer.end > contentSize + 1) throw new Error("End navigation landed after the content");
          await renderer.goTo(target);
          verify();
          await renderer.next();
          equal(renderer.getContents()[0]?.index, 1);
          await renderer.prev();
          equal(renderer.getContents()[0]?.index, 0);
          const previous = renderer.getContents()[0]!.doc;
          if (!events.at(-1)?.range?.toString().includes("Short opening fragment."))
            throw new Error("Returning to the previous section lost its last text");
          // Switching flow retires the trailing space, keeping paged geometry finite.
          await renderer.goTo(target);
          renderer.setAttribute("flow", "paginated");
          if (!Number.isFinite(renderer.pages) || renderer.pages <= 2 || previous !== renderer.getContents()[0]?.doc)
            throw new Error("Flow switch broke the current section");
          const view = previous.defaultView?.frameElement?.parentElement;
          if (!view || parseFloat(view.style.marginBottom) !== 0 || parseFloat(view.style.marginLeft) !== 0)
            throw new Error("Scroll-only space leaked into pagination");
        } finally {
          dispose(renderer, [first, second]);
        }
      },
    );

  await check("paginated margins count space the host already reserved instead of stacking on it", async () => {
    const urls = [page("Edge to edge ".repeat(800))],
      renderer = mount();
    const bands = () => {
      const host = renderer.getBoundingClientRect();
      const frame = (
        renderer.getContents()[0]?.doc.defaultView?.frameElement as HTMLElement | null
      )?.getBoundingClientRect();
      if (!frame) throw new Error("Missing section frame");
      return `${Math.round(frame.top - host.top)}/${Math.round(host.bottom - frame.bottom)}`;
    };
    try {
      renderer.setAttribute("flow", "paginated");
      renderer.setAttribute("margin", "48px");
      renderer.open({ sections: [{ id: 0, size: 1000, load: () => urls[0] }] });
      await renderer.goTo({ index: 0 });
      equal(bands(), "48/48");
      renderer.style.setProperty("--foliate-reserved-top", "62px");
      renderer.style.setProperty("--foliate-reserved-bottom", "34px");
      renderer.render();
      equal(bands(), "0/14");
    } finally {
      dispose(renderer, urls);
    }
  });

  await check("text keeps clear of the room the host reserves beside it, in every flow and direction", async () => {
    // A turned phone: a notch at the left, a navigation bar at the right.
    const [left, right] = [150, 110];
    const urls = [
      page("Clear of the notch ".repeat(400)),
      page("纵向排版测试。".repeat(250), "body { writing-mode: vertical-rl; line-height: 2; }"),
    ];
    const renderer = mount();
    /** How near the text on screen comes to the view's left and right sides. */
    const sides = () => {
      const doc = renderer.getContents()[0]?.doc;
      const frame = doc?.defaultView?.frameElement;
      const scroller = frame?.parentElement?.parentElement;
      if (!doc || !frame || !scroller) throw new Error("Missing section frame");
      const host = renderer.getBoundingClientRect();
      const shown = scroller.getBoundingClientRect();
      const origin = frame.getBoundingClientRect();
      const range = doc.createRange();
      range.selectNodeContents(doc.body);
      const lines = Array.from(range.getClientRects(), (line) => ({
        left: Math.max(line.left + origin.left, shown.left),
        right: Math.min(line.right + origin.left, shown.right),
      })).filter((line) => line.right > line.left);
      if (!lines.length) throw new Error("No text on screen");
      return {
        left: Math.round(Math.min(...lines.map((line) => line.left)) - host.left),
        right: Math.round(host.right - Math.max(...lines.map((line) => line.right))),
      };
    };
    try {
      renderer.open({ sections: urls.map((url, index) => ({ id: index, size: 1000, load: () => url })) });
      for (const flow of ["paginated", "scrolled"])
        for (const index of [0, 1]) {
          renderer.style.removeProperty("--foliate-reserved-left");
          renderer.style.removeProperty("--foliate-reserved-right");
          renderer.setAttribute("flow", flow);
          await renderer.goTo({ index });
          const free = sides();
          if (free.left >= left) throw new Error(`${flow} ${index}: the text starts ${free.left}px in on its own`);
          renderer.style.setProperty("--foliate-reserved-left", `${left}px`);
          renderer.style.setProperty("--foliate-reserved-right", `${right}px`);
          renderer.render();
          await renderer.goTo({ index });
          const kept = sides();
          // Half a pixel of rounding, and the gap's own share of a narrower container.
          if (kept.left < left - 8 || kept.right < right - 8)
            throw new Error(`${flow} ${index}: text ${kept.left}/${kept.right}px from the sides, not ${left}/${right}`);
        }
    } finally {
      dispose(renderer, urls);
    }
  });

  await check("scrolled text runs through the room above and below, and is read as in the area between", async () => {
    const [top, bottom] = [62, 34];
    const urls = [page("Up to the very edge ".repeat(900)), page("Und so weiter ".repeat(300))];
    // One view with the room reserved in it, one that has only the area between.
    const through = mount(),
      between = mount();
    through.style.setProperty("--foliate-reserved-top", `${top}px`);
    through.style.setProperty("--foliate-reserved-bottom", `${bottom}px`);
    between.style.top = `${top}px`;
    between.style.height = `${600 - top - bottom}px`;
    const frameOf = (renderer: Paginator) => {
      const frame = renderer.getContents()[0]?.doc.defaultView?.frameElement;
      if (!frame) throw new Error("Missing section frame");
      return frame;
    };
    const place = (renderer: Paginator) => {
      const { top, bottom } = frameOf(renderer).getBoundingClientRect();
      return [renderer.start, renderer.end, renderer.viewSize, top, bottom].map(Math.round).join(" ");
    };
    const same = (when: string) => {
      if (place(through) !== place(between))
        throw new Error(`${when}: ${place(through)} with the room, ${place(between)} between`);
    };
    const both = async (act: (renderer: Paginator) => unknown) => {
      for (const renderer of [through, between]) await act(renderer);
    };
    try {
      await both((renderer) => {
        renderer.setAttribute("flow", "scrolled");
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        return renderer.goTo({ index: 0 });
      });
      same("at the start");
      equal(through.cutOff.top, 0);
      equal(through.cutOff.bottom > 0, true);
      // A screen on: all of it but a line, and what the host fades at either edge.
      const body = through.getContents()[0]?.doc.body;
      if (!body) throw new Error("Missing section");
      body.style.setProperty("line-height", "30px");
      // The new lines are laid out, and the place found again among them, a frame later.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await both((renderer) => renderer.goTo({ index: 0 }));
      await through.next();
      equal(Math.round(through.start), 600 - top - bottom - 30);
      through.style.setProperty("--foliate-edge-fade", "24px");
      await through.goTo({ index: 0 });
      await through.next();
      equal(Math.round(through.start), 600 - top - bottom - 30 - 48);
      equal(Math.round(through.cutOff.top), Math.round(through.start));
      await through.next(100);
      equal(Math.round(through.start), 600 - top - bottom - 30 - 48 + 100);
      through.style.removeProperty("--foliate-edge-fade");
      body.style.removeProperty("line-height");
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await both((renderer) => renderer.goTo({ index: 0 }));
      await both((renderer) => renderer.next());
      same("a screen on");
      equal(through.start > 0, true);
      // The text is there to be seen in the whole of the view.
      const scroller = frameOf(through).parentElement?.parentElement?.getBoundingClientRect();
      equal(`${scroller?.top} ${scroller?.bottom}`, "0 600");
      await both((renderer) => renderer.goTo({ index: 0, anchor: 0.6 }));
      same("within the chapter");
      await both((renderer) => renderer.goTo({ index: 0, anchor: 1 }));
      await both(async (renderer) => {
        while (renderer.viewSize - renderer.end > 2) await renderer.next();
      });
      same("at the end");
      equal(through.cutOff.bottom <= 2, true);
      equal(Math.round(frameOf(through).getBoundingClientRect().bottom) <= 600 - bottom, true);
      await both((renderer) => renderer.goTo({ index: 1 }));
      same("in the next chapter");

      // The room may change under the reader: a status bar that comes or goes.
      await both((renderer) => renderer.goTo({ index: 0, anchor: 0.5 }));
      through.style.setProperty("--foliate-reserved-top", "0px");
      between.style.top = "0px";
      between.style.height = `${600 - bottom}px`;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      same("without the room above");
    } finally {
      between.destroy();
      between.remove();
      dispose(through, urls);
    }
  });

  await check("scrolled images have finite limits and vertical/RTL pages retain readable geometry", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 2000;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing fixture canvas");
    context.fillStyle = "red";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const imageSource = canvas.toDataURL();
    const image = page(`<img alt="test" src="${imageSource}">`);
    const vertical = page("纵向排版测试。".repeat(250), "body { writing-mode: vertical-rl; line-height: 2; }");
    const rtl = page("نص عربي للقراءة ".repeat(250), "body {direction:rtl;line-height:2}");
    const renderer = mount();
    try {
      renderer.open({
        sections: [image, vertical, rtl].map((url, index) => ({ id: index, size: 1000, load: () => url })),
      });
      renderer.setAttribute("flow", "scrolled");
      await renderer.goTo({ index: 0 });
      const img = renderer.getContents()[0]?.doc.querySelector("img");
      if (!img) throw new Error("Missing image");
      equal(img.naturalWidth, 1000);
      const maxHeight = parseFloat(img.style.maxHeight);
      if (!Number.isFinite(maxHeight) || maxHeight <= 0) throw new Error(`Invalid image limit: ${img.style.maxHeight}`);
      renderer.setAttribute("flow", "paginated");
      await renderer.goTo({ index: 1 });
      equal(renderer.sideProp, "height");
      equal(renderer.scrollProp, "scrollTop");
      if (!Number.isFinite(renderer.pages) || renderer.pages <= 2) throw new Error("Vertical content did not paginate");
      await renderer.goTo({ index: 2 });
      equal(renderer.getAttribute("dir"), "rtl");
      equal(renderer.scrollProp, "scrollLeft");
      if (!Number.isFinite(renderer.start)) throw new Error("Invalid RTL geometry");
    } finally {
      dispose(renderer, [image, vertical, rtl]);
    }
  });
  for (const flow of ["paginated", "scrolled"]) {
    await check(`${flow} section reveal waits for the fonts its text uses`, async () => {
      const fontUrl = URL.createObjectURL(
        new Blob(
          [await (await fetch("/foliate-js/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf")).arrayBuffer()],
          {
            type: "font/ttf",
          },
        ),
      );
      const urls = [page("First ".repeat(50)), page("Second ".repeat(50))];
      const renderer = mount();
      try {
        renderer.setAttribute("flow", flow);
        renderer.setStyles(
          `@font-face{font-family:"RA Reveal Test";font-display:swap;src:url("${fontUrl}") format("truetype")}` +
            `body{font-family:"RA Reveal Test", serif !important}`,
        );
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0 });
        await renderer.goTo({ index: 1 });
        // Synchronously after goTo: the shown document's fonts are settled and
        // the iframe is revealed — no leftover visibility override.
        const doc = renderer.getContents().find((content) => content.index === 1)!.doc;
        equal(doc.fonts.status, "loaded");
        const face = [...doc.fonts].find((f) => f.family === "RA Reveal Test");
        equal(face?.status, "loaded");
        const frame = doc.defaultView?.frameElement as HTMLElement | null;
        equal(frame?.style.visibility ?? "", "");
      } finally {
        dispose(renderer, urls);
        URL.revokeObjectURL(fontUrl);
      }
    });
    await check(`${flow} section reveal still resolves when a font fails`, async () => {
      const badUrl = URL.createObjectURL(new Blob(["not a font"], { type: "font/ttf" }));
      URL.revokeObjectURL(badUrl);
      const urls = [page("First ".repeat(50)), page("Second ".repeat(50))];
      const renderer = mount();
      try {
        renderer.setAttribute("flow", flow);
        renderer.setStyles(
          `@font-face{font-family:"RA Reveal Broken";font-display:swap;src:url("${badUrl}") format("truetype")}` +
            `body{font-family:"RA Reveal Broken", serif !important}`,
        );
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0 });
        // A failed face is a fallback, not a load error: goTo still resolves.
        await renderer.goTo({ index: 1 });
        const doc = renderer.getContents().find((content) => content.index === 1)!.doc;
        const frame = doc.defaultView?.frameElement as HTMLElement | null;
        equal(frame?.style.visibility ?? "", "");
      } finally {
        dispose(renderer, urls);
      }
    });
    await check(`${flow} new rules leave the faces loaded, though their address no longer answers`, async () => {
      const fontUrl = URL.createObjectURL(
        new Blob(
          [await (await fetch("/foliate-js/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf")).arrayBuffer()],
          { type: "font/ttf" },
        ),
      );
      const fontFaces = `@font-face{font-family:"RA Kept Test";src:url("${fontUrl}") format("truetype")}`;
      const rules = (color: string) =>
        `body{color:${color} !important;font-family:"RA Kept Test", monospace !important}`;
      const urls = [page("First ".repeat(50))];
      const renderer = mount();
      try {
        renderer.setAttribute("flow", flow);
        renderer.setStyles({ fontFaces, rules: rules("rgb(10, 20, 30)") });
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0 });
        const { doc } = renderer.getContents()[0]!;
        const faces = [...doc.fonts];
        equal(faces.map((face) => face.status).join(), "loaded");
        // The process that held the bytes is gone.
        URL.revokeObjectURL(fontUrl);
        renderer.setStyles({ fontFaces, rules: rules("rgb(40, 50, 60)") });
        equal(getComputedStyle(doc.body).color, "rgb(40, 50, 60)");
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if ([...doc.fonts][0] !== faces[0]) throw new Error("The face was loaded again for a change of color");
        equal(faces[0]?.status, "loaded");
      } finally {
        dispose(renderer, urls);
      }
    });
    await check(`${flow} a font set that reports loading with no face loading lays the section out once`, async () => {
      const urls = [page("First ".repeat(200))];
      const renderer = mount();
      try {
        renderer.setAttribute("flow", flow);
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0 });
        const { doc } = renderer.getContents()[0]!;
        // WebKit on iOS can go on reporting "loading" once a batch has
        // settled, with faces left unloaded or failed, while handing out that
        // batch's settled promise. Past 50 reads this stops, so the unbounded
        // loop it used to cause fails this check, not the suite.
        let status: FontFaceSetLoadStatus = "loading",
          reads = 0;
        const settled = Promise.resolve(doc.fonts);
        Object.defineProperty(doc.fonts, "status", { configurable: true, get: () => status });
        Object.defineProperty(doc.fonts, "ready", {
          configurable: true,
          get: () => {
            if (++reads > 50) status = "loaded";
            return settled;
          },
        });
        let relocations = 0;
        renderer.addEventListener("relocate", () => relocations++);
        renderer.setStyles("body { font-size: 19px !important; }");
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (reads > 2) throw new Error(`The layout pass waited on the settled batch ${reads} times`);
        if (relocations > 2) throw new Error(`The layout relocated ${relocations} times`);
      } finally {
        dispose(renderer, urls);
      }
    });
    await check(`${flow} a face that arrives after the pass lays the section out again`, async () => {
      const fontUrl = URL.createObjectURL(
        new Blob(
          [await (await fetch("/foliate-js/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf")).arrayBuffer()],
          { type: "font/ttf" },
        ),
      );
      const urls = [page("Wide words take more room ".repeat(120))];
      const renderer = mount();
      try {
        renderer.setAttribute("flow", flow);
        renderer.open({ sections: urls.map((url, id) => ({ id, size: 1000, load: () => url })) });
        await renderer.goTo({ index: 0 });
        const { doc } = renderer.getContents()[0]!;
        await doc.fonts.ready;
        // As WebKit on iOS does, the set hands out its earlier, settled
        // promise while the new face loads: the arrival must not depend on it.
        // Waiting on it relaid the section in every microtask; past 50 reads
        // the read throws, so that loop fails this check, not the suite.
        const settled = doc.fonts.ready;
        let readyReads = 0;
        Object.defineProperty(doc.fonts, "ready", {
          configurable: true,
          get: () => {
            if (++readyReads > 50) throw new Error("The layout kept waiting on a settled batch");
            return settled;
          },
        });
        // Each layout pass asks whether faces are still loading; a resize
        // re-measures without one, so this counts the passes themselves.
        const status = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(doc.fonts), "status")!.get!;
        let passes = 0;
        Object.defineProperty(doc.fonts, "status", {
          configurable: true,
          get: () => {
            passes++;
            return status.call(doc.fonts) as FontFaceSetLoadStatus;
          },
        });
        renderer.setStyles(
          `@font-face{font-family:"RA Late Face";src:url("${fontUrl}") format("truetype")}` +
            `body{font-family:"RA Late Face", monospace !important; font-size: 21px !important}`,
        );
        // New styles are laid out in the next frame.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const face = [...doc.fonts].find((candidate) => candidate.family === "RA Late Face");
        if (!face) throw new Error("The late face is not in the document");
        if (face.status !== "loading") throw new Error(`The late face was ${face.status} after the pass`);
        await face.loaded;
        const arrived = passes;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (readyReads > 50) throw new Error("The layout kept waiting on a settled batch");
        if (passes === arrived) throw new Error("The face arrived, and the section was not laid out again");
      } finally {
        dispose(renderer, urls);
        URL.revokeObjectURL(fontUrl);
      }
    });
  }
  return results;
}
