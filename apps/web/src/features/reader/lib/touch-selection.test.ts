import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { acknowledgeReadingSelection } from "./reading-document-input";
import { TOUCH_SELECTION_SETTLE_MS, watchTouchSelection } from "./touch-selection";
import { causalActor } from "../../../platform/domain-actor";

/** A section document whose selection the system handles change, and a clock the test drives. */
function fixture(options: { held?: boolean; shown?: boolean } = {}) {
  const dom = new JSDOM("<p id='p'>A long-pressed word and its neighbors</p>");
  const doc = dom.window.document;
  const text = doc.getElementById("p")!.firstChild!;
  let now = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let nextId = 1;
  const log: string[] = [];
  let held = options.held ?? false;
  watchTouchSelection(
    doc,
    {
      shown: () => options.shown ?? true,
      held: () => held,
      capture: () => {
        held = true;
        log.push(`capture ${doc.getSelection()!.toString()}`);
      },
      clear: () => {
        held = false;
        log.push("clear");
      },
    },
    {
      setTimeout: (callback, ms) => {
        timers.set(nextId, { at: now + ms, callback });
        return nextId++;
      },
      clearTimeout: (id) => {
        timers.delete(id);
      },
    },
  );
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.callback();
    }
  };
  /** The system handles select [start, end) of the paragraph's text. */
  const handles = (start: number, end: number) => {
    const range = doc.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    doc.getSelection()!.removeAllRanges();
    doc.getSelection()!.addRange(range);
    doc.dispatchEvent(new dom.window.Event("selectionchange"));
  };
  const dismiss = () => {
    doc.getSelection()!.removeAllRanges();
    doc.dispatchEvent(new dom.window.Event("selectionchange"));
  };
  return { dom, doc, log, advance, handles, dismiss };
}

test("a long-press selection surfaces the menu once the handles rest", () => {
  const f = fixture();
  try {
    // Long-press selects a word; the pointer stream ended in pointercancel.
    f.handles(2, 6);
    f.advance(TOUCH_SELECTION_SETTLE_MS - 1);
    expect(f.log).toEqual([]);
    f.advance(1);
    expect(f.log).toEqual(["capture long"]);
  } finally {
    f.dom.window.close();
  }
});

test("dragging a handle defers the menu, which then anchors on the final selection", () => {
  const f = fixture();
  try {
    f.handles(2, 6);
    for (const end of [10, 14, 19]) {
      f.advance(TOUCH_SELECTION_SETTLE_MS - 50);
      f.handles(2, end);
    }
    expect(f.log).toEqual([]);
    f.advance(TOUCH_SELECTION_SETTLE_MS);
    expect(f.log).toEqual(["capture long-pressed word"]);
  } finally {
    f.dom.window.close();
  }
});

test("dismissing the system selection clears the reader's menu", () => {
  const f = fixture({ held: true });
  try {
    f.dismiss();
    f.advance(TOUCH_SELECTION_SETTLE_MS);
    expect(f.log).toEqual(["clear"]);
    // Nothing held: a collapsed selection is nothing to clear.
    f.dismiss();
    f.advance(TOUCH_SELECTION_SETTLE_MS);
    expect(f.log).toEqual(["clear"]);
  } finally {
    f.dom.window.close();
  }
});

test("a section the reader no longer shows, or a change the reader made itself, settles nothing", () => {
  const gone = fixture({ shown: false });
  try {
    gone.handles(2, 6);
    gone.advance(TOUCH_SELECTION_SETTLE_MS);
    expect(gone.log).toEqual([]);
  } finally {
    gone.dom.window.close();
  }
  const own = fixture();
  try {
    const range = own.doc.createRange();
    range.selectNodeContents(own.doc.getElementById("p")!);
    own.doc.getSelection()!.addRange(range);
    acknowledgeReadingSelection(own.doc, causalActor("user"));
    own.doc.dispatchEvent(new own.dom.window.Event("selectionchange"));
    own.advance(TOUCH_SELECTION_SETTLE_MS);
    expect(own.log).toEqual([]);
  } finally {
    own.dom.window.close();
  }
});
