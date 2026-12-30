import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { FoliateView } from "../lib/foliate-engine";
import { createBookEnd, type BookEnd } from "../lib/book-end";
import { createTouchNav } from "../lib/touch-nav";
import type { ReadingMode } from "@/features/settings/lib/reader-settings";
import { useReaderPagination } from "./useReaderPagination";

type Pagination = ReturnType<typeof useReaderPagination>;

type Harness = {
  state: () => Pagination;
  viewRef: { current: FoliateView | null };
  bookEnd: BookEnd;
  /** What a turn that failed said. */
  failures: unknown[];
};

/** Mount the hook against `view` in a JSDOM window and run `body`. */
async function withPagination(
  view: FoliateView | null,
  body: (harness: Harness) => Promise<void>,
  readingMode: ReadingMode = "scroll",
) {
  const dom = new JSDOM("<div id='root'></div>", { pretendToBeVisual: true });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const globals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const viewRef: { current: FoliateView | null } = { current: view };
  let state!: Pagination;
  const bookEnd = createBookEnd();
  const failures: unknown[] = [];
  const options = {
    viewRef,
    readingModeRef: { current: readingMode },
    shellVisibleRef: { current: false },
    onContentScrollRef: { current: undefined },
    clearSelection: () => {},
    bookEnd,
    onTurnFailed: (error: unknown) => failures.push(error),
  };
  function Harness() {
    state = useReaderPagination(options);
    return null;
  }
  try {
    await act(async () => {
      root.render(<Harness />);
    });
    await body({ state: () => state, viewRef, bookEnd, failures });
  } finally {
    await act(async () => {
      root.unmount();
    });
    dom.window.close();
    for (const [key, value] of globals) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

/** A navigation that settles only when the test says so. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("chapter crossing suspends native scrolling before fading and resumes after success or failure", async () => {
  let suspended = false,
    pauses = 0,
    resumes = 0,
    stepped = 0;
  const view = {
    renderer: {
      // Scrolled to the end of its section.
      scrolled: true,
      start: 1_200,
      end: 2_000,
      viewSize: 2_000,
      suspendScroll: () => {
        suspended = true;
        pauses++;
        return () => {
          suspended = false;
          resumes++;
        };
      },
    },
    next: async () => {
      stepped++;
    },
    prev: async () => {
      stepped++;
    },
  } as unknown as FoliateView;
  await withPagination(view, async ({ state }) => {
    for (const fail of [false, true]) {
      await act(async () => {
        const navigation = state().crossTo(async () => {
          expect(suspended).toBe(true);
          if (fail) throw Error("Navigation failed");
        });
        expect(suspended).toBe(true); // Already locked during the outgoing fade.
        // A wheel still running mid-crossing is the same push's momentum.
        state().handleWheelCrossing(4_000);
        await navigation;
      });
      expect(suspended).toBe(false);
      expect(state().isCrossing).toBe(false);
    }
    expect(stepped).toBe(0);
    expect(pauses).toBe(2);
    expect(resumes).toBe(2);
  });
});

test("a jump requested mid-crossing lands after it, latest wins, still behind the fade", async () => {
  const landed: string[] = [];
  let pauses = 0,
    suspended = false;
  const view = {
    renderer: {
      suspendScroll: () => {
        pauses++;
        suspended = true;
        return () => {
          suspended = false;
        };
      },
    },
  } as unknown as FoliateView;
  await withPagination(view, async ({ state }) => {
    const first = deferred();
    // The fade's scroll suspension spans the whole hidden phase, so a jump
    // that runs while it holds ran before the reveal.
    const observed: { hidden: boolean | null } = { hidden: null };
    let settled: Promise<void>[] = [];
    await act(async () => {
      settled.push(
        state().crossTo(async () => {
          landed.push("first");
          await first.promise;
        }),
      );
      // The fade has not even finished; the first jump has not started yet.
      settled.push(
        state().crossTo(() => {
          landed.push("superseded");
        }),
      );
      settled.push(
        state().crossTo(() => {
          landed.push("latest");
          observed.hidden = suspended;
        }),
      );
      // Let the fade elapse so the first navigation is in flight, then queue more.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(landed).toEqual(["first"]);
      settled.push(
        state().crossTo(() => {
          landed.push("also superseded");
        }),
      );
      settled.push(
        state().crossTo(() => {
          landed.push("newest");
          observed.hidden = suspended;
        }),
      );
      first.resolve();
      await Promise.all(settled);
    });
    // Only the running jump and the newest request ran; nothing in between.
    expect(landed).toEqual(["first", "newest"]);
    expect(observed.hidden).toBe(true);
    expect(pauses).toBe(1); // one crossing: the queued jump rode the same fade
    expect(state().isCrossing).toBe(false);

    // Every caller's promise settles only once the view is at rest — a
    // superseded caller must not believe its jump is done while another runs.
    const second = deferred();
    let firstCallerDone = false;
    settled = [];
    await act(async () => {
      const early = state().crossTo(() => second.promise);
      void early.then(() => {
        firstCallerDone = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const later = state().crossTo(() => {
        landed.push("after second");
      });
      second.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(firstCallerDone).toBe(false);
      await Promise.all([early, later]);
    });
    expect(firstCallerDone).toBe(true);
    expect(landed.at(-1)).toBe("after second");
  });
});

test("a jump requested during the settle runs as its own crossing", async () => {
  const landed: string[] = [];
  let pauses = 0;
  const view = {
    renderer: {
      suspendScroll: () => {
        pauses++;
        return () => {};
      },
    },
  } as unknown as FoliateView;
  await withPagination(view, async ({ state }) => {
    await act(async () => {
      const first = state().crossTo(() => {
        landed.push("first");
      });
      // Past the fade (140ms) and into the settle (120ms more).
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(landed).toEqual(["first"]);
      const late = state().crossTo(() => {
        landed.push("late");
      });
      await Promise.all([first, late]);
    });
    expect(landed).toEqual(["first", "late"]);
    expect(pauses).toBe(2);
    expect(state().isCrossing).toBe(false);
  });
});

test("a jump queued for a replaced engine is discarded; the new engine's jumps start fresh", async () => {
  const landed: string[] = [];
  const renderer = { suspendScroll: () => () => {} };
  const oldView = { renderer } as unknown as FoliateView;
  const newView = { renderer } as unknown as FoliateView;
  await withPagination(oldView, async ({ state, viewRef }) => {
    await act(async () => {
      const running = deferred();
      const first = state().crossTo(async () => {
        landed.push("old");
        await running.promise;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const stale = state().crossTo(() => {
        landed.push("stale");
      });
      // The book is replaced while the old crossing is still navigating.
      viewRef.current = newView;
      state().resetCrossing();
      const fresh = state().crossTo(() => {
        landed.push("new");
      });
      running.resolve();
      await Promise.all([first, stale, fresh]);
    });
    expect(landed).toEqual(["old", "new"]);
    expect(state().isCrossing).toBe(false);
  });
});

/** A paginated engine holding `pages`, each turn an animation the test ends. Like the real one it drops what comes mid-turn, and says when there is nothing left. */
function pagedEngine(pages: number, bookEnd: () => BookEnd, dir?: "rtl") {
  let page = 0;
  let animation: ReturnType<typeof deferred> | null = null;
  const asked: string[] = [];
  const step = (by: 1 | -1) => async () => {
    asked.push(by === 1 ? "next" : "prev");
    if (animation) throw Error("a turn was asked of an engine in the middle of one");
    if (page + by < 0) return;
    if (page + by >= pages) return bookEnd().open();
    animation = deferred();
    await animation.promise;
    page += by;
  };
  return {
    view: { book: { dir }, renderer: {}, next: step(1), prev: step(-1) } as unknown as FoliateView,
    asked,
    page: () => page + 1,
    /** Let the turn on screen come to rest. */
    settle: () =>
      act(async () => {
        const running = animation;
        animation = null;
        running?.resolve();
      }),
  };
}

test("turns requested during a turn keep only the newest, which runs once the turn settles", async () => {
  let end!: BookEnd;
  const engine = pagedEngine(9, () => end);
  await withPagination(
    engine.view,
    async ({ state, bookEnd }) => {
      end = bookEnd;
      await act(async () => {
        state().turn(1);
        // A rapid swipe and two key repeats land mid-animation.
        state().turn(1);
        state().turn(1);
        // A reversal replaces the stale queued turn: no bounce after it.
        state().turn(-1);
      });
      expect(engine.asked).toEqual(["next"]);
      await engine.settle();
      expect(engine.asked).toEqual(["next", "prev"]);
      await engine.settle();
      expect(engine.page()).toBe(1);
      // Nothing else was waiting; the next request runs at once.
      await act(async () => state().turn(1));
      expect(engine.asked).toEqual(["next", "prev", "next"]);
    },
    "paginated-single",
  );
});

test("a turn that fails says so, and still lets the queued one run", async () => {
  const turns: string[] = [];
  const first = deferred();
  const view = {
    next: async () => {
      turns.push("next");
      await first.promise;
      throw Error("No page");
    },
    prev: async () => {
      turns.push("prev");
    },
  } as unknown as FoliateView;
  await withPagination(
    view,
    async ({ state, failures }) => {
      await act(async () => {
        state().turn(1);
        state().turn(-1);
      });
      await act(async () => first.resolve());
      expect(turns).toEqual(["next", "prev"]);
      expect(failures).toEqual([Error("No page")]);
    },
    "paginated-single",
  );
});

test("turning on without waiting goes through the last page to the end of the book, and stops there", async () => {
  let end!: BookEnd;
  const engine = pagedEngine(2, () => end);
  await withPagination(
    engine.view,
    async ({ state, bookEnd }) => {
      end = bookEnd;
      // The second press comes while the last page is still on its way in.
      await act(async () => {
        state().turn(1);
        state().turn(1);
      });
      expect(bookEnd.state()).toBe("away");
      await engine.settle();
      expect(engine.page()).toBe(2);
      expect(bookEnd.state()).toBe("open");
      // A held key: there is nowhere further to go, and the book behind does not move.
      await act(async () => {
        for (let press = 0; press < 5; press++) state().turn(1);
      });
      expect(bookEnd.state()).toBe("open");
      expect(engine.asked).toEqual(["next", "next"]);
      // Back is the last page, which the engine never left; back again is the one before.
      await act(async () => state().turn(-1));
      expect(bookEnd.state()).toBe("leaving");
      expect(engine.asked).toEqual(["next", "next"]);
      await act(async () => state().turn(-1));
      await engine.settle();
      expect(engine.page()).toBe(1);
    },
    "paginated-single",
  );
});

test("the end opens again while it is still fading out, and a fade that ends later does not close it", async () => {
  let end!: BookEnd;
  const engine = pagedEngine(1, () => end);
  await withPagination(
    engine.view,
    async ({ state, bookEnd }) => {
      end = bookEnd;
      for (let round = 0; round < 3; round++) {
        await act(async () => state().turn(1));
        expect(bookEnd.state()).toBe("open");
        await act(async () => state().turn(-1));
        expect(bookEnd.state()).toBe("leaving");
      }
      await act(async () => state().turn(1));
      bookEnd.settled();
      expect(bookEnd.state()).toBe("open");
    },
    "paginated-single",
  );
});

test("a side of the screen turns the way the book reads", async () => {
  for (const dir of ["rtl", undefined] as const) {
    let end!: BookEnd;
    const engine = pagedEngine(1, () => end, dir);
    await withPagination(
      engine.view,
      async ({ state, bookEnd }) => {
        end = bookEnd;
        const [on, back] = dir === "rtl" ? ([-1, 1] as const) : ([1, -1] as const);
        await act(async () => state().turnToward(back));
        expect(bookEnd.state()).toBe("away");
        await act(async () => state().turnToward(on));
        expect(bookEnd.state()).toBe("open");
        await act(async () => state().turnToward(back));
        expect(bookEnd.state()).toBe("leaving");
        expect(engine.asked).toEqual(["prev", "next"]);
      },
      "paginated-single",
    );
  }
});

test("turns queued for a book that was replaced are not made in the next one", async () => {
  let end!: BookEnd;
  const old = pagedEngine(9, () => end);
  const next = pagedEngine(1, () => end);
  await withPagination(
    old.view,
    async ({ state, viewRef, bookEnd }) => {
      end = bookEnd;
      await act(async () => {
        state().turn(1);
        state().turn(1);
      });
      state().holdTurns();
      viewRef.current = next.view;
      await act(async () => state().releaseTurns());
      await old.settle();
      expect(next.asked).toEqual([]);
      expect(bookEnd.state()).toBe("away");
      await act(async () => state().turn(1));
      expect(bookEnd.state()).toBe("open");
    },
    "paginated-single",
  );
});

test("a turn asked for while a book opens waits for the reader's place, and only the newest is made", async () => {
  let end!: BookEnd;
  const engine = pagedEngine(9, () => end, "rtl");
  await withPagination(
    null,
    async ({ state, viewRef, bookEnd }) => {
      end = bookEnd;
      state().holdTurns();
      // Before there is an engine, and while it is on its way to the place.
      await act(async () => state().turn(-1));
      viewRef.current = engine.view;
      await act(async () => state().turnToward(-1));
      expect(engine.asked).toEqual([]);
      await act(async () => state().releaseTurns());
      // Towards the left is on, in a book that reads from the right.
      expect(engine.asked).toEqual(["next"]);
      await engine.settle();
      expect(engine.page()).toBe(2);
      expect(engine.asked).toEqual(["next"]);
    },
    "paginated-single",
  );
});

/** A scrolled engine at `edge` of its only section. */
function scrolledEngine(at: { atStart?: boolean; atEnd?: boolean }) {
  const asked: string[] = [];
  let fades = 0;
  const renderer = {
    scrolled: true,
    start: at.atStart ? 0 : 1_200,
    end: at.atStart ? 800 : 2_000,
    viewSize: 2_000,
    ...at,
    suspendScroll: () => {
      fades++;
      return () => {};
    },
  };
  const step = (name: string) => async () => {
    asked.push(name);
  };
  return {
    view: { renderer, next: step("next"), prev: step("prev") } as unknown as FoliateView,
    renderer,
    asked,
    fades: () => fades,
  };
}
const rest = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

test("at the book's own edges there is nothing to fade to: the engine is asked, and says so", async () => {
  for (const [edge, direction] of [
    [{ atStart: true }, -1],
    [{ atEnd: true }, 1],
  ] as const) {
    const engine = scrolledEngine(edge);
    await withPagination(engine.view, async ({ state }) => {
      await act(async () => state().turn(direction));
      expect(engine.fades()).toBe(0);
      expect(engine.asked).toEqual([direction === 1 ? "next" : "prev"]);
      // One section in from there, the same turn crosses.
      engine.renderer.atStart = engine.renderer.atEnd = false;
      await act(async () => state().turn(direction));
      await rest(300);
      expect(engine.fades()).toBe(1);
      expect(engine.asked).toHaveLength(2);
    });
  }
});

test("the scroll that brings the last lines into view does not take them away; the next push does", async () => {
  const engine = scrolledEngine({ atEnd: true });
  engine.renderer.start = 600;
  engine.renderer.end = 1_400;
  await withPagination(engine.view, async ({ state }) => {
    state().handleWheelCrossing(300);
    engine.renderer.start = 1_200;
    engine.renderer.end = 2_000;
    // The same fling runs on well past the threshold.
    for (let event = 0; event < 20; event++) state().handleWheelCrossing(300);
    expect(engine.asked).toEqual([]);
    await rest(400);
    for (let event = 0; event < 3; event++) state().handleWheelCrossing(300);
    await rest(0);
    expect(engine.asked).toEqual(["next"]);
  });
});

test("touch pulls past a section's edge to cross it in scroll mode; a drag inside it only scrolls", async () => {
  const crossings: string[] = [];
  // A section scrolled to `start`..`end` of `viewSize`.
  const renderer = {
    scrolled: true,
    start: 0,
    end: 2_000,
    viewSize: 2_000,
    suspendScroll: () => () => {},
  };
  const view = {
    renderer,
    next: async () => {
      crossings.push("next");
    },
    prev: async () => {
      crossings.push("prev");
    },
  } as unknown as FoliateView;
  await withPagination(view, async ({ state }) => {
    const touch = createTouchNav({
      stepping: () => ({ active: false, scrollToStep: false }),
      step: () => {},
      dismiss: (deltaY) => state().dismissShellOnScrollDistance(deltaY),
      cross: (deltaY, threshold) => state().handleWheelCrossing(deltaY, threshold),
    });
    const at = (y: number) => ({ touches: [{ screenX: 200, screenY: y }], cancelable: true, preventDefault() {} });
    /** One finger pulled from `from` to `to` in 10 px moves, then lifted, and the crossing settled. */
    const pull = async (from: number, to: number) => {
      await act(async () => {
        touch.onTouchStart(at(from));
        const step = from > to ? -10 : 10;
        for (let y = from + step; step < 0 ? y >= to : y <= to; y += step) touch.onTouchMove(at(y));
        touch.onTouchEnd();
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
    };

    // Mid-section: the drag scrolls natively and crosses nothing.
    renderer.start = 600;
    renderer.end = 1_400;
    await pull(700, 400);
    await pull(400, 700);
    expect(crossings).toEqual([]);

    // At the bottom, a short pull up (finger travel, not wheel units) crosses forward.
    renderer.start = 1_200;
    renderer.end = 2_000;
    await pull(700, 570);
    expect(crossings).toEqual(["next"]);

    // At the top, a pull down crosses back.
    renderer.start = 0;
    renderer.end = 800;
    await pull(300, 430);
    expect(crossings).toEqual(["next", "prev"]);
  });
});
