import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import {
  createShellTap,
  isInteractiveTarget,
  SHELL_TAP_MAX_DURATION_MS,
  SHELL_TOGGLE_DBLCLICK_GUARD_MS,
  type ShellTapClock,
} from "./shell-tap";

/** A hand-driven clock: timers fire only when the test advances time. */
function manualClock() {
  let now = 1_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: ShellTapClock = {
    now: () => now,
    setTimeout: (callback, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.callback();
    }
  };
  return { clock, advance, pending: () => timers.size };
}

/** A section document of its own realm, like the reader's iframes. */
function sectionDocument(markup: string): Document {
  return new JSDOM(markup).window.document;
}

function setup() {
  const { clock, advance, pending } = manualClock();
  const tap = createShellTap(clock);
  const toggles: number[] = [];
  let selection = false;
  let takeOpen = () => false;
  const body = sectionDocument("<p>Plain text</p>").querySelector("p");
  /** A complete quick tap on plain text, then its click. */
  const tapOnce = (
    options: { pointerType?: string; shellVisible?: boolean; target?: EventTarget | null; holdMs?: number } = {},
  ) => {
    tap.pointerDown({
      primary: true,
      pointerType: options.pointerType ?? "mouse",
      x: 100,
      y: 100,
      withSelection: false,
    });
    advance(options.holdMs ?? 60);
    tap.pointerUp({ selectionMade: false, selectionHeld: false });
    tap.click({
      target: options.target === undefined ? body : options.target,
      shellVisible: options.shellVisible ?? false,
      toggle: () => toggles.push(clock.now()),
      takeOpen: () => takeOpen(),
      selectionLive: () => selection,
    });
  };
  return {
    tap,
    tapOnce,
    advance,
    pending,
    toggles,
    setSelection: (live: boolean) => {
      selection = live;
    },
    setTakeOpen: (take: () => boolean) => {
      takeOpen = take;
    },
  };
}

describe("opening the shell", () => {
  test("a touch tap opens it at once", () => {
    const { tapOnce, toggles, pending } = setup();
    tapOnce({ pointerType: "touch" });
    expect(toggles).toHaveLength(1);
    expect(pending()).toBe(0);
  });

  test("a mouse click opens it only after the double-click guard", () => {
    const { tapOnce, toggles, advance } = setup();
    tapOnce({ pointerType: "mouse" });
    expect(toggles).toHaveLength(0);
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS - 1);
    expect(toggles).toHaveLength(0);
    advance(1);
    expect(toggles).toHaveLength(1);
  });

  test("a double-click inside the guard cancels the open", () => {
    const { tap, tapOnce, toggles, advance } = setup();
    tapOnce({ pointerType: "mouse" });
    advance(80);
    // The section's `dblclick` listener.
    tap.cancelDeferredOpen();
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS * 2);
    expect(toggles).toHaveLength(0);
  });

  test("a selection made within the guard cancels the open", () => {
    const { tapOnce, toggles, advance, setSelection } = setup();
    tapOnce({ pointerType: "mouse" });
    setSelection(true);
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS);
    expect(toggles).toHaveLength(0);
  });

  test("a reading gesture that takes the tap leaves the shell alone", () => {
    const { tapOnce, toggles, advance, setTakeOpen } = setup();
    setTakeOpen(() => true);
    tapOnce({ pointerType: "touch" });
    tapOnce({ pointerType: "mouse" });
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS);
    expect(toggles).toHaveLength(0);
  });
});

describe("closing the shell", () => {
  test("a click closes an open shell at once, whatever the pointer", () => {
    const { tapOnce, toggles, pending } = setup();
    tapOnce({ pointerType: "mouse", shellVisible: true });
    expect(toggles).toHaveLength(1);
    expect(pending()).toBe(0);
  });

  test("closing comes before any reading gesture", () => {
    const { tapOnce, toggles, setTakeOpen } = setup();
    let taken = 0;
    setTakeOpen(() => {
      taken++;
      return true;
    });
    tapOnce({ pointerType: "touch", shellVisible: true });
    expect(toggles).toHaveLength(1);
    expect(taken).toBe(0);
  });
});

describe("what is not a tap", () => {
  test("a press held too long, or dragged, never toggles", () => {
    const { tap, tapOnce, toggles, advance } = setup();
    tapOnce({ pointerType: "touch", holdMs: SHELL_TAP_MAX_DURATION_MS + 1 });
    tap.pointerDown({ primary: true, pointerType: "touch", x: 100, y: 100, withSelection: false });
    tap.pointerMove(100, 107);
    tap.pointerUp({ selectionMade: false, selectionHeld: false });
    tap.click({
      target: null,
      shellVisible: false,
      toggle: () => toggles.push(0),
      takeOpen: () => false,
      selectionLive: () => false,
    });
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS);
    expect(toggles).toHaveLength(0);
  });

  test("a press that leaves a selection, or cancels, never toggles", () => {
    const { tap, toggles } = setup();
    const click = () =>
      tap.click({
        target: null,
        shellVisible: false,
        toggle: () => toggles.push(0),
        takeOpen: () => false,
        selectionLive: () => false,
      });
    tap.pointerDown({ primary: true, pointerType: "touch", x: 0, y: 0, withSelection: false });
    tap.pointerUp({ selectionMade: true, selectionHeld: true });
    click();
    tap.pointerDown({ primary: true, pointerType: "touch", x: 0, y: 0, withSelection: false });
    tap.pointerCancel();
    click();
    expect(toggles).toHaveLength(0);
  });
});

describe("in-book links and controls", () => {
  test("a link tap from the section iframe's realm never toggles", () => {
    const { tapOnce, toggles, advance } = setup();
    const doc = sectionDocument(`<p>See <a href="#n1"><sup>1</sup></a></p>`);
    // A node of another realm: an `instanceof Element` guard cannot see it.
    const inner = doc.querySelector("sup");
    tapOnce({ pointerType: "touch", target: inner });
    tapOnce({ pointerType: "mouse", target: inner });
    advance(SHELL_TOGGLE_DBLCLICK_GUARD_MS);
    expect(toggles).toHaveLength(0);
  });

  test("XHTML anchors and role links count as interactive; prose does not", () => {
    const xhtml = new JSDOM(
      `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>Text <a href="#n">note</a> <span role="button">go</span> <em>word</em></p></body></html>`,
      { contentType: "application/xhtml+xml" },
    ).window.document;
    expect(isInteractiveTarget(xhtml.querySelector("a"))).toBe(true);
    expect(isInteractiveTarget(xhtml.querySelector("[role=button]"))).toBe(true);
    expect(isInteractiveTarget(xhtml.querySelector("em"))).toBe(false);
    expect(isInteractiveTarget(null)).toBe(false);
  });

  test("a link tap consumes the arming: the next stray click does not toggle", () => {
    const { tap, tapOnce, toggles } = setup();
    const link = sectionDocument(`<a href="#x">x</a>`).querySelector("a");
    tapOnce({ pointerType: "touch", target: link });
    tap.click({
      target: null,
      shellVisible: false,
      toggle: () => toggles.push(0),
      takeOpen: () => false,
      selectionLive: () => false,
    });
    expect(toggles).toHaveLength(0);
  });
});
