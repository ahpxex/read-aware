// A jsdom window for one component test, installed as the globals React and
// the shared controls read, and removed again by `cleanup`. Mirrors how the
// apps/web suites install their own window per test (see
// react-dom-browser.ts for why none stays installed between files).
//
// Tests find what they check the way a reader does, through Testing Library:
// `screen` queries the page by role and accessible name, and `user` acts on
// it with real event sequences. The React flavour is imported for the act()
// wrapping it gives every query and event; its `screen` and its automatic
// cleanup are not used, since each test has its own window (`pure`).
import { configure, within, type BoundFunctions, type queries } from "@testing-library/react/pure";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { JSDOM, type DOMWindow } from "jsdom";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * How long a test waits for what the page is about to show or do, in every
 * `findBy…` query and in the app's `eventually`. A condition that holds ends
 * the wait at once, so this only bounds how long a wrong page takes to fail:
 * it is long enough that a loaded machine is never mistaken for one. Suites
 * run with a test timeout above it, so the failure names the missing element.
 */
export const PATIENCE_MS = 15_000;
configure({ asyncUtilTimeout: PATIENCE_MS });

export type TestDom = {
  window: DOMWindow;
  document: Document;
  /** Testing Library's queries over the page (`getByRole`, `findByText`, …). */
  screen: BoundFunctions<typeof queries>;
  /** The same queries within one region of the page (a list, a group, a
   *  dialog): an item found by its name where several regions hold one. */
  within(region: HTMLElement): BoundFunctions<typeof queries>;
  /** A user acting on this page: clicks, typing, keys, pointer moves. */
  user: UserEvent;
  /** Renders into the page's root element inside `act`. */
  render(node: ReactNode): Promise<void>;
  /** Unmounts, closes the window and restores every global it replaced. */
  cleanup(): Promise<void>;
};

/** No layout in jsdom: observers never fire, which is what a settled page does. */
class InertObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/**
 * Media queries as a window of `width` answers them: width conditions
 * (`min-width` / `max-width`, in px or rem) by that width, every other
 * feature (a coarse pointer, reduced motion, dark mode) as not matching.
 * The viewport never changes in a test, so no change is ever reported.
 */
export function viewportMedia(width: number): (query: string) => MediaQueryList {
  const px = (value: string, unit: string) => Number(value) * (unit === "rem" ? 16 : 1);
  const holds = (condition: string) => {
    const range = /^\(\s*(min|max)-width\s*:\s*([\d.]+)(px|rem)\s*\)$/.exec(condition.trim());
    if (!range) return false;
    const limit = px(range[2]!, range[3]!);
    return range[1] === "min" ? width >= limit : width <= limit;
  };
  return (query) =>
    ({
      matches: query.split(",").some((alternative) => alternative.split(/\band\b/).every(holds)),
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

/**
 * Gives the window the timers code reaches without it. In a browser
 * `window.setTimeout` and `setTimeout` are one; jsdom's own are not the test
 * process's, so a bare `clearTimeout` (floating-ui's, say) cancelled nothing
 * the window had set. Returns what the window's closing does: ends them all.
 */
function shareTimers(window: DOMWindow): () => void {
  const running = new Set<ReturnType<typeof setTimeout>>();
  const { setTimeout, setInterval, clearTimeout } = globalThis;
  Object.assign(window, {
    setTimeout(run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) {
      const timer = setTimeout(() => {
        running.delete(timer);
        run(...args);
      }, ms);
      running.add(timer);
      return timer;
    },
    setInterval(run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) {
      const timer = setInterval(run, ms, ...args);
      running.add(timer);
      return timer;
    },
    clearTimeout,
    clearInterval: clearTimeout,
  });
  return () => running.forEach((timer) => clearTimeout(timer));
}

export function installDom({ width = 1024, height = 768 }: { width?: number; height?: number } = {}): TestDom {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const endTimers = shareTimers(window);
  Object.defineProperties(window, {
    innerWidth: { configurable: true, value: width },
    innerHeight: { configurable: true, value: height },
  });
  // jsdom lays nothing out, so the root's client box is 0 unless given one.
  Object.defineProperties(window.document.documentElement, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // Nor element scrolling: a page that resets its viewport (`scrollTo`) has nothing to move.
  window.HTMLElement.prototype.scrollTo = () => {};
  window.matchMedia = viewportMedia(width);
  const globals: Record<string, unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    Event: window.Event,
    KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent,
    FocusEvent: window.FocusEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    ResizeObserver: InertObserver,
    IntersectionObserver: InertObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(window, { ResizeObserver: InertObserver, IntersectionObserver: InertObserver });
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  let root: Root | null = null;
  return {
    window,
    document: window.document,
    screen: within(window.document.body),
    within: (region) => within(region),
    user: userEvent.setup({ document: window.document }),
    async render(node) {
      root ??= createRoot(window.document.getElementById("root")!);
      const target = root;
      await act(async () => target.render(node));
    },
    async cleanup() {
      const target = root;
      root = null;
      if (target) await act(async () => target.unmount());
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      endTimers();
      window.close();
    },
  };
}

type Box = { top: number; left: number; width: number; height: number };

/** Gives an element the on-screen box jsdom cannot compute. */
export function placeAt(element: Element, box: Box): void {
  const rect = {
    ...box,
    x: box.left,
    y: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => rect,
  };
  element.getBoundingClientRect = () => rect as DOMRect;
}

/** A key press on `target` (bubbling, cancelable), inside `act`. Returns the event. */
export async function press(
  target: Element | Document,
  key: string,
  init: KeyboardEventInit = {},
): Promise<KeyboardEvent> {
  const view = (target instanceof Element ? target.ownerDocument : target).defaultView!;
  const event = new view.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

/** A primary-button click as a pointer makes it: mousedown, mouseup, click. */
export async function click(target: Element): Promise<void> {
  const view = target.ownerDocument.defaultView!;
  await act(async () => {
    for (const type of ["mousedown", "mouseup", "click"])
      target.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  });
}

/** Lets timers and animation frames up to `ms` run, inside `act`. */
export async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
