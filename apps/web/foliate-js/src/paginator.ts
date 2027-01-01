import { SectionView, type Layout, type BeforeRender } from "./paginator-view.js";
import {
  anchorRect,
  getVisibleRange,
  selectionIsBackward,
  setSelectionTo,
  getBackground,
  makeMarginals,
  type RectMapper,
} from "./paginator-geometry.js";
import type { Anchor, Book, BookSection, MaybePromise, ResolvedNavigation, ResourceTransformDetail } from "./book.js";

import { MIME } from "./epub-dom.js";
import { loadSection } from "./unreadable-section.js";
import type { Overlayer } from "./overlayer.js";
import type { Dimensions } from "./viewport.js";
import { discreteSwipeStep, swipePageStep, type SwipeSample } from "./page-swipe.js";
import { RendererResizeObserver } from "./resize-observer.js";

import type {
  Content,
  EdgeDetail,
  EnterLayoutDetail,
  LoadDetail,
  PagePlace,
  PageStage,
  RelocateDetail,
  RelocateReason,
  NativeInputBridge,
} from "./renderer.js";

/** The host's stylesheet for every section, or that and the `@font-face` rules
 * it names, kept apart (see `#applyStyles`). */
type Styles = string | { fontFaces: string; rules: string } | null | undefined;

/** A one-finger page drag: the last finger position, the page it started on,
 * and its travel samples for {@link swipePageStep}. */
type TouchState = { x: number; y: number; page: number; samples: SwipeSample[]; pinched?: boolean };

/** A change to the resident window under way (see `#stableViewport`). */
type HeldPlace = {
  /** Where the surface was scrolled, less what moved it since other than the reader. */
  start: number;
  /** Where the text the reader is looking at was on the surface. */
  offset: number;
  /** The scroll position last accounted for. */
  seen: number;
  /** The reader has moved since. */
  moved: boolean;
  surfaceOffset: () => number;
};

type SectionEntry = {
  index: number;
  view: SectionView;
  release: () => void;
  /** On the scroll surface to be looked at: whether it belongs to the strip is not decided yet (see `#extend`). */
  joining?: boolean;
};
const isThere = ({ view, joining }: SectionEntry) => view.ready && !joining;

/** A layout batch that holds the thread longer than this waits for the reader to pause for `READER_PAUSE_MS`. */
const LONG_BATCH_MS = 32;
const READER_PAUSE_MS = 700;
/** Scrolling this long over has ended: a flick reports its movement every frame until it stops. */
const SETTLED_MS = 150;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const debounce = <Args extends unknown[]>(f: (...args: Args) => void, wait: number, immediate = false) => {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  return (...args: Args) => {
    const later = () => {
      timeout = null;
      if (!immediate) f(...args);
    };
    const callNow = immediate && !timeout;
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(later, wait);
    if (callNow) f(...args);
  };
};

const lerp = (min: number, max: number, x: number) => x * (max - min) + min;

const easeOutQuad = (x: number) => 1 - (1 - x) * (1 - x);

const animate = (
  a: number,
  b: number,
  duration: number,
  ease: (fraction: number) => number,
  render: (value: number) => void,
) =>
  new Promise<void>((resolve) => {
    let start: number | undefined;
    const step = (now: number) => {
      if (document.hidden) {
        render(lerp(a, b, 1));
        return resolve();
      }
      start ??= now;
      const fraction = Math.min(1, (now - start) / duration);
      render(lerp(a, b, ease(fraction)));
      if (fraction < 1) requestAnimationFrame(step);
      else resolve();
    };
    if (document.hidden) {
      render(lerp(a, b, 1));
      return resolve();
    }
    requestAnimationFrame(step);
  });

// NOTE: everything here assumes the so-called "negative scroll type" for RTL
export class Paginator extends HTMLElement {
  inputBridge?: NativeInputBridge;
  /** What the page in the place of an unreadable section says (see `loadSection`). */
  unreadableText = "";
  #inputRevision = 0;
  #focusRequest: object | undefined;
  bookDir: string | null | undefined;
  sections: BookSection[] = [];
  heads: Element[] | null = null;
  feet: Element[] | null = null;

  static observedAttributes = [
    "flow",
    "gap",
    "margin",
    "max-inline-size",
    "max-vertical-inline-size",
    "max-block-size",
    "max-column-count",
  ];
  #root = this.attachShadow({ mode: "closed" });
  #observer = new RendererResizeObserver(
    () => this.#anchorContext,
    (context) => this.#containerResized(context),
  );
  #top: HTMLElement;
  #background: HTMLElement;
  #container: HTMLElement;
  // READAWARE: scrolled text runs through the room the host reserves above and
  // below the reading area, to the edges of the view. These stand in the
  // surface for that room, so a chapter still starts and ends clear of it, and
  // positions stay those of the reading area: 0 is the chapter's start at its top.
  #lead: HTMLElement;
  #trail: HTMLElement;
  #header: HTMLElement;
  #footer: HTMLElement;
  #view: SectionView | null = null;
  #entries: SectionEntry[] = [];
  #building: number | undefined;
  // Continuous scroll keeps a resident window of a TOC chapter's source
  // files around the viewport rather than the whole chapter: files are
  // added as the reader approaches an edge and released once far behind.
  // The token identifies the chapter surface; replacing it (another
  // chapter, close) invalidates in-flight extensions.
  #chapterToken = 0;
  #chapterEdges: { first?: number; last?: number } = {};
  #extending: Partial<Record<-1 | 1, Promise<boolean>>> = {};
  #extensionFailed: Partial<Record<-1 | 1, number>> = {};
  #maintaining: Promise<void> | undefined;
  #maintainFrame: number | undefined;
  /** A maintenance pass waiting for the main thread to go idle: run it now, or drop it. */
  #runIdleMaintenance: (() => void) | undefined;
  #cancelIdleMaintenance: (() => void) | undefined;
  // A long section is laid out around the reader first (see LayoutWindow);
  // the rest of it joins a batch at a time while the main thread is idle.
  #cancelIdleLayout: (() => void) | undefined;
  /** Where the surface was scrolled when the last idle batch was considered. */
  #idleLayoutScroll = -1;
  /** How long the last batch took to lay out, and when the reader last turned a page or touched it. */
  #batchTime = 0;
  #movedAt = 0;
  /** When the surface last scrolled, by whatever moved it. */
  #scrolledAt = 0;
  #maintainAgain = false;
  #windowing = 0;
  readonly #held = new Set<HeldPlace>();
  #layingOut = false;
  #deferredLayout = false;
  /** A container size reported while a build or a paused scroll layer held the
   * layout, with the context it arrived in; checked again once it is free. */
  #pendingResize: { context: object | undefined } | null = null;
  /** The container size the resident sections were last laid out for. */
  #renderedSize = { width: 0, height: 0 };
  #pendingRender: Promise<void> = Promise.resolve();
  #anchorIndex = -1;
  #touchDocs = new WeakSet<Document>();
  #selectionDocs = new WeakSet<Document>();
  #scrollSuspensions = 0;
  #chapterStarts: ReadonlyMap<number, readonly ResolvedNavigation[]> = new Map();
  #vertical = false;
  #rtl = false;
  #margin = 0;
  #index = -1;
  #anchor: Anchor = 0; // anchor view to a fraction (0-1), Range, or Element
  // Scroll offset at which #anchor was last valid. A reader who has scrolled
  // since is not sent back there by a late expansion (fonts, images).
  #anchoredScroll = 0;
  #anchorContext: object | undefined;
  #scrollFeedback: { position: number; context: object } | undefined;
  #justAnchored = false;
  #locked = false; // while true, prevent any further turn
  /** READAWARE: the turn moving now. A jump asked for meanwhile waits for it, and the newest one is made (see `goTo`). */
  #turning: Promise<unknown> | undefined;
  #jump = 0;
  /** READAWARE: the navigation a page turn started by leaving its section (see `RelocateDetail.turn`). */
  #turnNavigation: number | undefined;
  /** READAWARE: when the last turn was made (see `RelocateDetail.turnedAt`). */
  #turnedAt = 0;
  #styles: Styles;
  #styleRevision = 0;
  #layoutValues = new Map<string, string | null>();
  #styleMap = new WeakMap<Document, { fontFaces: HTMLStyleElement; rules: HTMLStyleElement }>();
  #mediaQuery = matchMedia("(prefers-color-scheme: dark)");
  #mediaQueryListener;
  #scrollBounds: [number, number, number] = [0, 0, 0];
  #touchState: TouchState | null = null;
  #touchScrolled = false;
  #lastVisibleRange: Range | null = null;
  #navigation = 0;
  constructor() {
    super();
    this.#root.innerHTML = `<style>
        :host {
            display: block;
            container-type: size;
        }
        :host, #top {
            box-sizing: border-box;
            position: relative;
            overflow: hidden;
            width: 100%;
            height: 100%;
        }
        #top {
            --_gap: 7%;
            --_margin: 48px;
            --_max-inline-size: 720px;
            /* ReadAware patch: vertical text has its lines down the page, so
               their longest is a length of its own. */
            --_max-vertical-inline-size: var(--_max-inline-size);
            --_max-block-size: 1440px;
            --_max-column-count: 2;
            --_max-column-count-portrait: 1;
            --_max-column-count-spread: var(--_max-column-count);
            --_half-gap: calc(var(--_gap) / 2);
            --_max-width: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
            --_max-height: var(--_max-block-size);
            /* ReadAware patch: a host that already keeps an edge of the view
               clear (a phone's safe-area padding around the reader) declares
               it through the inherited --foliate-reserved-top / -bottom, and
               the room to keep beside the text through -left / -right. The
               page margin is then measured from the outer edge of that
               reserved space, so the reservation counts toward the margin
               instead of stacking on it: a 48px margin over a 34px
               home-indicator inset adds 14px, not 48px. */
            --_margin-top: max(0px, calc(var(--_margin) - var(--foliate-reserved-top, 0px)));
            --_margin-bottom: max(0px, calc(var(--_margin) - var(--foliate-reserved-bottom, 0px)));
            /* The text starts half a gap inside the container, which starts
               this far inside the view. */
            --_side-left: max(var(--_half-gap), calc(var(--foliate-reserved-left, 0px) - var(--_half-gap)));
            --_side-right: max(var(--_half-gap), calc(var(--foliate-reserved-right, 0px) - var(--_half-gap)));
            display: grid;
            grid-template-columns:
                minmax(var(--_side-left), 1fr)
                var(--_half-gap)
                minmax(0, calc(var(--_max-width) - var(--_gap)))
                var(--_half-gap)
                minmax(var(--_side-right), 1fr);
            grid-template-rows:
                minmax(var(--_margin-top), 1fr)
                minmax(0, var(--_max-height))
                minmax(var(--_margin-bottom), 1fr);
        }
        /* ReadAware patch: upstream nests the rules below inside #top. This
           stylesheet reaches the webview verbatim (no CSS pipeline lowers
           it), and Chrome before 112 drops nested rules, losing the portrait
           and vertical-text column caps (issue #59). Same rules, flat. */
        #top.vertical {
            --_max-column-count-spread: var(--_max-column-count-portrait);
            --_max-width: var(--_max-block-size);
            --_max-height: calc(var(--_max-vertical-inline-size) * var(--_max-column-count-spread));
            /* Lines run down the page: the gap pads them above and below, and
               the first line sits at the container's own side. */
            --_side-left: max(var(--_half-gap), var(--foliate-reserved-left, 0px));
            --_side-right: max(var(--_half-gap), var(--foliate-reserved-right, 0px));
        }
        @container (orientation: portrait) {
            #top {
                --_max-column-count-spread: var(--_max-column-count-portrait);
            }
            #top.vertical {
                --_max-column-count-spread: var(--_max-column-count);
            }
        }
        #background {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
        }
        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            overflow: hidden;
        }
        /* The scrollbar's track is always there (transparent, see below): a
           section is laid out against the scroller's width, and a track that
           appeared only once the section overflowed would narrow the column
           and lay the whole section out again. */
        :host([flow="scrolled"]) #container {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
            overflow: hidden scroll;
            display: flex;
            flex-direction: column;
            /* The section pads its text by the gap; what is reserved past that
               narrows the scroller. */
            margin-left: max(0px, calc(var(--foliate-reserved-left, 0px) - var(--_gap)));
            margin-right: max(0px, calc(var(--foliate-reserved-right, 0px) - var(--_gap)));
        }
        :host([flow="scrolled"]) #top.vertical #container {
            overflow: scroll hidden;
            flex-direction: row;
            margin-left: var(--foliate-reserved-left, 0px);
            margin-right: var(--foliate-reserved-right, 0px);
            /* This text runs sideways, not through the room above and below. */
            margin-top: var(--foliate-reserved-top, 0px);
            margin-bottom: var(--foliate-reserved-bottom, 0px);
        }
        #lead, #trail {
            display: none;
            flex: none;
        }
        :host([flow="scrolled"]) #top:not(.vertical) :is(#lead, #trail) {
            display: block;
        }
        #lead {
            height: var(--foliate-reserved-top, 0px);
        }
        #trail {
            height: var(--foliate-reserved-bottom, 0px);
        }
        /* ReadAware patch: the scroll-mode scroller lives in this closed shadow
           root, out of reach of the app's global scrollbar CSS — so mirror that
           hairline scrollbar here (see apps/web/src/index.css). Custom properties
           inherit across the shadow boundary, so the app tokens (and their dark
           theme override) resolve; the fallbacks cover foliate running alone.
           Note: we deliberately do NOT set scrollbar-width — a non-auto value
           disables ::-webkit-scrollbar in WebKit/Chromium and brings the native
           track + hover-thickening back. */
        #container::-webkit-scrollbar {
            width: var(--ra-scrollbar-size, 3px);
            height: var(--ra-scrollbar-size, 3px);
        }
        #container::-webkit-scrollbar-track,
        #container::-webkit-scrollbar-corner {
            background: transparent;
            border: 0;
        }
        /* The bar measures the reading area, not the room around it. */
        :host([flow="scrolled"]) #top:not(.vertical) #container::-webkit-scrollbar-track {
            margin-top: var(--foliate-reserved-top, 0px);
            margin-bottom: var(--foliate-reserved-bottom, 0px);
        }
        #container::-webkit-scrollbar-thumb {
            background-color: var(--ra-scrollbar-color, rgb(28 25 23 / 0.42));
            border: 0;
            border-radius: 9999px;
        }
        #header {
            grid-column: 3 / 4;
            grid-row: 1;
            height: var(--_margin-top);
        }
        #footer {
            grid-column: 3 / 4;
            grid-row: 3;
            align-self: end;
            height: var(--_margin-bottom);
        }
        #header, #footer {
            display: grid;
        }
        :is(#header, #footer) > * {
            display: flex;
            align-items: center;
            min-width: 0;
        }
        :is(#header, #footer) > * > * {
            width: 100%;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
            text-align: center;
            font-size: .75em;
            opacity: .6;
        }
        </style>
        <div id="top">
            <div id="background" part="filter"></div>
            <div id="header"></div>
            <div id="container"><div id="lead"></div><div id="trail"></div></div>
            <div id="footer"></div>
        </div>
        `;

    const templateElement = (id: string): HTMLElement => {
      const element = this.#root.getElementById(id);
      if (!element) throw new Error(`Missing paginator template element: ${id}`);
      return element;
    };
    this.#top = templateElement("top");
    this.#background = templateElement("background");
    this.#container = templateElement("container");
    this.#lead = templateElement("lead");
    this.#trail = templateElement("trail");
    this.#header = templateElement("header");
    this.#footer = templateElement("footer");

    this.#observer.observe(this.#container, [this.#lead, this.#trail]);
    this.#container.addEventListener("scroll", () => {
      this.dispatchEvent(new Event("scroll"));
      if (this.#scrolledByReader) this.#moved();
    });
    // Window maintenance follows the raw scroll position, once per frame:
    // the debounced relocation below deliberately skips anchor scrolls.
    this.#container.addEventListener(
      "scroll",
      () => {
        this.#scrolledAt = performance.now();
        this.#followReader();
        if (!this.scrolled || this.#windowing || this.#maintainFrame !== undefined) return;
        this.#maintainFrame = requestAnimationFrame(() => {
          this.#maintainFrame = undefined;
          if (!this.scrolled || this.#windowing) return;
          this.#coverViewport();
          void this.#maintainWindow(this.#anchorContext ?? {});
        });
      },
      { passive: true },
    );
    this.#container.addEventListener(
      "scroll",
      debounce(() => {
        if (this.scrolled) {
          if (this.#justAnchored) this.#justAnchored = false;
          else {
            const feedback = this.#scrollFeedback;
            this.#afterScroll(
              "scroll",
              feedback?.position === this.#container[this.scrollProp] ? feedback.context : {},
            );
          }
        }
      }, 250),
    );

    const opts = { passive: false };
    const guardScroll = (event: WheelEvent) => {
      if (this.#scrollSuspensions && event.cancelable) event.preventDefault();
    };
    this.addEventListener("wheel", guardScroll, opts);
    const input = () => {
      this.#movedAt = performance.now();
      this.#inputRevision++;
      this.#focusRequest = undefined;
      this.#scrollFeedback = undefined;
      this.#justAnchored = false;
    };
    for (const name of ["pointerdown", "wheel", "touchstart", "keydown"])
      this.addEventListener(name, input, { capture: true, passive: true });
    this.addEventListener("touchstart", this.#onTouchStart.bind(this), opts);
    this.addEventListener("touchmove", this.#onTouchMove.bind(this), opts);
    this.addEventListener("touchend", this.#onTouchEnd.bind(this));
    this.addEventListener("load", (event) => {
      const { doc } = (event as CustomEvent<LoadDetail>).detail;
      if (this.#touchDocs.has(doc)) return;
      this.#touchDocs.add(doc);
      doc.addEventListener("wheel", guardScroll, opts);
      for (const name of ["pointerdown", "wheel", "touchstart", "keydown"])
        doc.addEventListener(name, input, { capture: true, passive: true });
      doc.addEventListener("touchstart", this.#onTouchStart.bind(this), opts);
      doc.addEventListener("touchmove", this.#onTouchMove.bind(this), opts);
      doc.addEventListener("touchend", this.#onTouchEnd.bind(this));
    });

    this.addEventListener("relocate", (event) => {
      const { detail } = event as CustomEvent<RelocateDetail>;
      const select = (anchor: Anchor | null, collapse: -1 | 0 | 1) => {
        setSelectionTo(anchor, collapse);
        const doc =
          anchor && typeof anchor !== "number"
            ? "startContainer" in anchor
              ? anchor.startContainer.ownerDocument
              : anchor.ownerDocument
            : null;
        if (doc) this.inputBridge?.selectionChanged(doc, detail.context ?? {});
      };
      if (detail.reason === "selection") select(this.#anchor, 0);
      else if (detail.reason === "navigation") {
        if (this.#anchor === 1) select(detail.range, 1);
        else if (typeof this.#anchor === "number") select(detail.range, -1);
        else select(this.#anchor, -1);
      }
    });
    const checkPointerSelection = debounce(
      (range: Range, sel: Selection, selected: Range, context: object, revision: number, navigation: number) => {
        if (
          !sel.rangeCount ||
          this.#inputRevision !== revision ||
          this.#navigation !== navigation ||
          this.#view?.document !== selected.startContainer.ownerDocument
        )
          return;
        const selRange = sel.getRangeAt(0);
        if (
          selRange.startContainer !== selected.startContainer ||
          selRange.endContainer !== selected.endContainer ||
          selRange.startOffset !== selected.startOffset ||
          selRange.endOffset !== selected.endOffset
        )
          return;
        const backward = selectionIsBackward(sel);
        if (backward && selRange.compareBoundaryPoints(Range.START_TO_START, range) < 0)
          void this.prev(undefined, context).catch((error: unknown) =>
            console.error("Could not follow the selection backward", error),
          );
        else if (!backward && selRange.compareBoundaryPoints(Range.END_TO_END, range) > 0)
          void this.next(undefined, context).catch((error: unknown) =>
            console.error("Could not follow the selection forward", error),
          );
      },
      700,
    );
    this.addEventListener("load", (event) => {
      const { doc } = (event as CustomEvent<LoadDetail>).detail;
      if (this.#selectionDocs.has(doc)) return;
      this.#selectionDocs.add(doc);
      let isPointerSelecting = false;
      doc.addEventListener("pointerdown", () => (isPointerSelecting = true));
      doc.addEventListener("pointerup", () => (isPointerSelecting = false));
      let isKeyboardSelecting = false;
      doc.addEventListener("keydown", () => (isKeyboardSelecting = true));
      doc.addEventListener("keyup", () => (isKeyboardSelecting = false));
      doc.addEventListener("selectionchange", (event) => {
        if (this.scrolled) return;
        // A selection the host set (snapping a drag, revealing a passage) may
        // reach past the page on purpose; only the reader's own drag is followed.
        if (this.inputBridge?.ownsSelection?.(doc, event)) return;
        const range = this.#lastVisibleRange;
        if (!range) return;
        const sel = doc.getSelection();
        if (!sel?.rangeCount) return;
        const context = this.inputBridge?.context(event) ?? {};
        if (isPointerSelecting && sel.type === "Range")
          checkPointerSelection(
            range,
            sel,
            sel.getRangeAt(0).cloneRange(),
            context,
            this.#inputRevision,
            this.#navigation,
          );
        else if (isKeyboardSelecting) {
          const selRange = sel.getRangeAt(0).cloneRange();
          const backward = selectionIsBackward(sel);
          if (!backward) selRange.collapse();
          void this.#scrollToAnchor(selRange, "anchor", context).catch((error: unknown) =>
            console.error("Could not follow the keyboard selection", error),
          );
        }
      });
      doc.addEventListener("focusin", (e) => {
        const target = e.target;
        if (this.scrolled || !target || !("nodeType" in target) || target.nodeType !== 1) return;
        // NOTE: `requestAnimationFrame` is needed in WebKit
        const request = {},
          context = this.inputBridge?.context(e) ?? {},
          navigation = this.#navigation;
        this.#focusRequest = request;
        requestAnimationFrame(() => {
          if (
            this.#focusRequest !== request ||
            this.#navigation !== navigation ||
            this.#view?.document !== doc ||
            doc.activeElement !== target
          )
            return;
          this.#focusRequest = undefined;
          void this.#scrollToAnchor(target as Element, "anchor", context);
        });
      });
    });

    this.#mediaQueryListener = () => {
      if (!this.#view?.document) return;
      this.#background.style.background = getBackground(this.#view.document);
    };
    this.#mediaQuery.addEventListener("change", this.#mediaQueryListener);
  }
  attributeChangedCallback(name: string, _: string | null, value: string | null) {
    if (this.#layoutValues.get(name) === value) return;
    this.#layoutValues.set(name, value);
    switch (name) {
      case "flow":
        this.render();
        break;
      case "gap":
      case "margin":
      case "max-block-size":
      case "max-column-count":
        this.#top.style.setProperty("--_" + name, value);
        break;
      case "max-inline-size":
      case "max-vertical-inline-size":
        // needs explicit `render()` as it doesn't necessarily resize
        this.#top.style.setProperty("--_" + name, value);
        this.render();
        break;
    }
  }
  /** Host presentation changes carry one identity through all attributes and
   * their resulting anchor feedback, including deferred CE reactions. */
  setLayoutAttributes(
    values: Partial<
      Record<
        | "flow"
        | "gap"
        | "margin"
        | "max-inline-size"
        | "max-vertical-inline-size"
        | "max-block-size"
        | "max-column-count",
        string
      >
    >,
    context: object = {},
  ) {
    let changed = false;
    for (const [name, value] of Object.entries(values)) {
      if (this.getAttribute(name) === value && this.#layoutValues.get(name) === value) continue;
      changed = true;
      this.#layoutValues.set(name, value);
      this.setAttribute(name, value);
      if (name !== "flow") this.#top.style.setProperty("--_" + name, value);
    }
    if (changed) this.render(context);
  }
  #transformController: AbortController | undefined;
  /** Configure resolved TOC chapter starts before the first navigation. */
  setChapterStarts(starts: ReadonlyMap<number, readonly ResolvedNavigation[]>) {
    this.#chapterStarts = starts;
  }
  open(book: Book) {
    this.#transformController?.abort();
    this.#transformController = new AbortController();
    this.bookDir = book.dir;
    this.sections = book.sections;
    book.transformTarget?.addEventListener(
      "data",
      (event) => {
        const { detail } = event as CustomEvent<ResourceTransformDetail>;
        if (detail.type !== MIME.CSS) return;
        // A book's `vw` means the reading column it is laid out in, which side
        // panels can make narrower than the window; `vh` stays the window's.
        const w = this.getBoundingClientRect().width || innerWidth;
        const h = innerHeight;
        detail.data = Promise.resolve(detail.data).then((data) =>
          typeof data !== "string"
            ? data
            : data
                // unprefix as most of the props are (only) supported unprefixed
                .replace(/(^|[{\s;])-epub-/gi, "$1")
                // replace vw and vh as they cause problems with layout
                .replace(/(\d*\.?\d+)vw/gi, (_: string, d: string) => (parseFloat(d) * w) / 100 + "px")
                .replace(/(\d*\.?\d+)vh/gi, (_: string, d: string) => (parseFloat(d) * h) / 100 + "px")
                // `page-break-*` unsupported in columns; replace with `column-break-*`
                .replace(
                  /page-break-(after|before|inside)\s*:/gi,
                  (_: string, x: string) => `-webkit-column-break-${x}:`,
                )
                .replace(
                  /break-(after|before|inside)\s*:\s*(avoid-)?page/gi,
                  (_: string, x: string, y: string | undefined) => `break-${x}: ${y ?? ""}column`,
                ),
        );
      },
      { signal: this.#transformController.signal },
    );
  }
  #dropEntry(entry: SectionEntry) {
    entry.view.destroy();
    entry.view.element.remove();
    entry.release();
    this.#entries = this.#entries.filter((item) => item !== entry);
  }
  #keepEntry(keep?: SectionEntry) {
    this.#cancelIdleMaintenance?.();
    this.#cancelIdleMaintenance = this.#runIdleMaintenance = undefined;
    this.#cancelIdleLayout?.();
    this.#cancelIdleLayout = undefined;
    for (const entry of this.#entries) if (entry !== keep) this.#dropEntry(entry);
    if (keep) keep.joining = false;
    this.#chapterToken++;
    this.#chapterEdges = {};
    this.#extensionFailed = {};
    this.#view = keep?.view ?? null;
  }
  #activate(entry: SectionEntry, context: object = {}, announce = false) {
    const changed = this.#view !== entry.view;
    this.#view = entry.view;
    this.#index = entry.index;
    if ((changed || announce) && entry.view.ready && entry.view.document)
      this.dispatchEvent(
        new CustomEvent("load", { detail: { doc: entry.view.document, index: entry.index, context } }),
      );
  }
  #createView(index: number, release: () => void): SectionEntry {
    const view = new SectionView({
      container: this,
      chapterStarts: this.#chapterStarts.get(index),
      onEnterLayout: (doc, content) =>
        this.dispatchEvent(new CustomEvent<EnterLayoutDetail>("enter-layout", { detail: { doc, index, content } })),
      onExpand: () => {
        // A build lays its own sections out and anchors them itself;
        // only an expansion outside a build needs deferring while the
        // scroll layer is suspended.
        if (this.#building !== undefined || this.#layingOut || !this.#entries.some((entry) => entry.view === view))
          return;
        // A window change measures its own displacement and shifts the
        // scroll position exactly; re-anchoring here would fight it.
        if (this.#windowing) return;
        if (this.#scrollSuspensions) {
          this.#deferredLayout = true;
          return;
        }
        this.#reanchor();
      },
    });
    const entry = { index, view, release };
    const next = this.#entries.find((item) => item.index > index);
    this.#container.insertBefore(view.element, next?.view.element ?? this.#trail);
    this.#entries.push(entry);
    this.#entries.sort((a, b) => a.index - b.index);
    return entry;
  }
  /** The layout under the reader changed size: put them back where they were reading. */
  #reanchor() {
    this.#updateChapterEdges();
    // In continuous scroll the anchor lags the reader by the relocate
    // debounce; while they are moving, leave the scroll position alone.
    if (this.scrolled && Math.abs(this.start - this.#anchoredScroll) > 1) return;
    const anchor = this.#entries.find((entry) => entry.index === this.#anchorIndex);
    if (anchor) this.#activate(anchor, this.#anchorContext);
    void this.#scrollToAnchor(this.#anchor, "anchor", this.#anchorContext);
  }
  // Reader margins belong to the chapter's outer edges only. A resident edge
  // whose neighbour is merely not loaded yet gets no margin: the seam will
  // be filled as the reader approaches it.
  #isChapterStart(entry: SectionEntry) {
    // More of this very document is still to be laid out before its edge.
    if (entry.view.hasDeferred(-1)) return false;
    // Without TOC chapter boundaries every source file is its own chapter.
    if (!this.#chapterStarts.size) return true;
    return (
      entry.view.startsChapter ||
      this.#chapterEdges.first === entry.index ||
      this.#adjacentIndex(-1, entry.index) === undefined
    );
  }
  #isChapterEnd(entry: SectionEntry) {
    if (entry.view.hasDeferred(1)) return false;
    if (!this.#chapterStarts.size) return true;
    if (entry.view.hasChapter(1) || this.#chapterEdges.last === entry.index) return true;
    const next = this.#adjacentIndex(1, entry.index);
    return next === undefined || this.#startsAtDocumentStart(next);
  }
  // A TOC target at a file's very start (no fragment, or fragment 0) makes
  // that file begin a chapter without loading it. Element anchors need the
  // document; those files are loaded and released if they turn out to start.
  #startsAtDocumentStart(index: number) {
    return (this.#chapterStarts.get(index) ?? []).some((target) => target.anchor == null || target.anchor === 0);
  }
  #updateChapterEdges() {
    for (const [i, entry] of this.#entries.entries()) {
      entry.view.setChapterEdges(
        !this.scrolled || (i === 0 && this.#isChapterStart(entry)),
        !this.scrolled || (i === this.#entries.length - 1 && this.#isChapterEnd(entry)),
      );
      entry.view.setScrollExtent(0);
    }
  }
  /** Whether the current scroll chapter has content beyond its resident
   * edge in `dir` that is not on the surface yet: more of the edge's own
   * document to lay out, or the chapter's next source file to load. */
  hasPendingContent(dir: -1 | 1): boolean {
    if (!this.scrolled) return false;
    const edge = this.#edge(dir);
    return (!!edge && edge.view.hasDeferred(dir)) || this.#hasPendingSource(dir);
  }
  /**
   * The outermost section in `dir` that is there to be read. One still loading
   * is nowhere yet, nor is one that may be left out again: taken for the edge,
   * its neighbour was the next page, and a reader who turned before it had
   * arrived never saw it.
   */
  #edge(dir: -1 | 1): SectionEntry | undefined {
    return dir < 0 ? this.#entries.find(isThere) : this.#entries.findLast(isThere);
  }
  /** Whether the chapter continues in a source file beyond its resident edge in `dir`. */
  #hasPendingSource(dir: -1 | 1): boolean {
    if (!this.scrolled || !this.#chapterStarts.size) return false;
    const edge = this.#edge(dir);
    // One whose own document is not laid out to its end goes on in itself first.
    return !!edge && !edge.view.hasDeferred(dir) && !(dir < 0 ? this.#isChapterStart(edge) : this.#isChapterEnd(edge));
  }
  /** Make the part under the viewport start the active document. */
  #activateVisible(context: object = {}) {
    if (!this.scrolled) return;
    const position = this.start + this.#margin;
    const entry =
      this.#entries.find(
        (entry) => isThere(entry) && this.#viewOffset(entry.view) + this.#extentOf(entry) > position,
      ) ?? this.#entries.findLast(isThere);
    if (entry) this.#activate(entry, context);
  }
  /** Begin a change to the resident window. Returns the function that ends
   * it: it moves the scroller so the document the reader is looking at
   * stays exactly where it was, keeps the surface long enough to hold that
   * position, and refreshes the reading anchor. Call it before any DOM
   * change, including a continuation's load: a part inserted before the
   * reader pushes their text down as soon as it is laid out. */
  #stableViewport({ sameContent = false }: { sameContent?: boolean } = {}): () => void {
    // Measure the part the reader is looking at: relocation is debounced,
    // so the active document may lag a fast scroll.
    this.#activateVisible(this.#anchorContext ?? {});
    // The iframe, not the part element: a part losing its leading chapter
    // margin moves its text without moving its box. Positions are taken in
    // scroll-surface coordinates, so a browser clamp of the scroll offset
    // during the change (a surface that briefly shrinks) cannot mislead.
    const frame = this.#view?.document?.defaultView?.frameElement;
    const vertical = this.#vertical;
    const sign = vertical ? -1 : 1;
    // Content of the document itself may join before what is laid out (see
    // LayoutWindow). The frame does not move for it; the first block that was
    // already there does, and with it everything the reader is looking at.
    const block = this.#view?.windowStart;
    // Vertical text begins at the right, and what joins it comes in at the
    // left: everything is measured from the right edge, which stays.
    const surfaceOffset = () => {
      if (!frame) return 0;
      const surface = frame.getBoundingClientRect();
      const first = block?.isConnected ? block.getBoundingClientRect() : null;
      const origin = vertical
        ? surface.right + (first ? first.right - surface.width : 0)
        : surface.top + (first ? first.top : 0);
      return origin + sign * this.start;
    };
    const held: HeldPlace = {
      start: this.start,
      offset: surfaceOffset(),
      seen: this.start,
      moved: false,
      surfaceOffset,
    };
    // Whether the reader is still where they were last anchored: their
    // anchor then names this place better than whatever is on screen at the
    // moment (a chapter opened at its start, above a picture still loading).
    const anchored = Math.abs(held.start - this.#anchoredScroll) <= 1;
    this.#windowing++;
    this.#held.add(held);
    // The displacement is measured here; an engine that corrects for it by
    // itself would have it corrected twice.
    this.#container.style.setProperty("overflow-anchor", "none");
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#windowing--;
      this.#followReader();
      this.#held.delete(held);
      if (!this.#held.size) this.#container.style.removeProperty("overflow-anchor");
      if (!frame || !frame.isConnected) return;
      const startBefore = held.start;
      const start = Math.max(0, startBefore + sign * (surfaceOffset() - held.offset));
      const last = this.#entries.at(-1);
      // Keep the surface long enough to hold the position (see setScrollExtent).
      if (last) last.view.setScrollExtent(start + this.size - this.#viewOffset(last.view));
      if (Math.abs(start - this.start) > 0.5) {
        this.#container[this.scrollProp] = this.#vertical ? -start : start;
        this.#scrollFeedback = { position: this.#container[this.scrollProp], context: this.#anchorContext ?? {} };
      }
      // The same content is on screen, where it was: the reading anchor
      // still names it, however far the surface moved under it.
      if (sameContent || (anchored && !held.moved)) {
        this.#anchoredScroll += this.start - startBefore;
        return;
      }
      // The reader has scrolled since their anchor was recorded: what is on
      // screen now is the reading position. Later expansions (fonts settling
      // in a joined part) re-anchor to this, not to that earlier range.
      const range = this.#getVisibleRange();
      if (range) {
        this.#lastVisibleRange = range;
        this.#anchor = this.#placeOf(range);
        this.#anchorIndex = this.#index;
        this.#anchoredScroll = this.start;
      }
    };
  }
  /**
   * The surface was scrolled while its window is changing. A source file takes
   * a while to join, and the reader reads on meanwhile: what they moved is
   * theirs to keep, and putting the surface back where it was when the load
   * began took their page turn back. A surface that shrank under them leaves
   * the scroller at its very end; that is the browser's doing and is undone.
   */
  #followReader() {
    if (!this.#held.size) return;
    const now = this.start;
    const clamped = now >= this.#scrollLimit - 1;
    for (const held of this.#held) {
      const moved = now - held.seen;
      held.seen = now;
      if (Math.abs(moved) < 1 || (moved < 0 && clamped)) continue;
      held.start += moved;
      held.moved = true;
    }
  }
  /** The surface was put where it belongs while its window is changing: hold that place from here on. */
  #holdFromHere() {
    for (const held of this.#held) {
      held.start = held.seen = this.start;
      held.offset = held.surfaceOffset();
    }
  }
  /** How far the surface can be scrolled. */
  get #scrollLimit() {
    const { scrollHeight, clientHeight, scrollWidth, clientWidth } = this.#container;
    return this.#vertical ? scrollWidth - clientWidth : scrollHeight - clientHeight;
  }
  #withStableViewport<T>(mutate: () => T): T {
    const end = this.#stableViewport();
    try {
      return mutate();
    } finally {
      end();
    }
  }
  #viewOffset(view = this.#view) {
    if (!this.scrolled) return 0;
    let offset = 0;
    for (const entry of this.#entries) {
      if (entry.view === view) break;
      offset += entry.view.element.getBoundingClientRect()[this.sideProp];
    }
    return offset;
  }
  /**
   * The container reported a new size. The sections may be laid out for it
   * already: an observer's first report is the size it starts from, and one
   * that arrives while a section loads describes the size that load measured.
   * Laying them out again would only repeat the work and re-anchor a reader
   * who has scrolled on since.
   */
  #containerResized(context?: object) {
    // A build lays its sections out at the size it measures then, so a report
    // during one may already be met by that layout: settle it against the size
    // the build used once the layout is free, rather than lay out twice.
    if (this.#building !== undefined || this.#scrollSuspensions) {
      this.#pendingResize = { context };
      return;
    }
    const { width, height } = this.readingArea;
    if (this.#view && width === this.#renderedSize.width && height === this.#renderedSize.height) return;
    this.render(context);
  }
  /**
   * Arrange the host for text running this way, and return what its sections
   * are laid out for. `measured` is the reading area as the caller read it
   * with text running the way it says.
   */
  #beforeRender({ vertical, rtl, background }: BeforeRender, measured?: Dimensions & { vertical: boolean }): Layout {
    this.#vertical = vertical;
    this.#rtl = rtl;
    this.#top.classList.toggle("vertical", vertical);

    // set background to `doc` background
    // this is needed because the iframe does not fill the whole element
    if (background !== undefined) this.#background.style.background = background;

    const { width, height } = measured?.vertical === vertical ? measured : this.readingArea;
    this.#renderedSize = { width, height };
    const size = vertical ? height : width;

    const style = getComputedStyle(this.#top);
    const maxInlineSize = parseFloat(
      style.getPropertyValue(vertical ? "--_max-vertical-inline-size" : "--_max-inline-size"),
    );
    const maxColumnCount = parseInt(style.getPropertyValue("--_max-column-count-spread"));
    const margin = parseFloat(style.getPropertyValue("--_margin"));
    this.#margin = margin;

    const g = parseFloat(style.getPropertyValue("--_gap")) / 100;
    // The gap will be a percentage of the #container, not the whole view.
    // This means the outer padding will be bigger than the column gap. Let
    // `a` be the gap percentage. The actual percentage for the column gap
    // will be (1 - a) * a. Let us call this `b`.
    //
    // To make them the same, we start by shrinking the outer padding
    // setting to `b`, but keep the column gap setting the same at `a`. Then
    // the actual size for the column gap will be (1 - b) * a. Repeating the
    // process again and again, we get the sequence
    //     x₁ = (1 - b) * a
    //     x₂ = (1 - x₁) * a
    //     ...
    // which converges to x = (1 - x) * a. Solving for x, x = a / (1 + a).
    // So to make the spacing even, we must shrink the outer padding with
    //     f(x) = x / (1 + x).
    // But we want to keep the outer padding, and make the inner gap bigger.
    // So we apply the inverse, f⁻¹ = -x / (x - 1) to the column gap.
    const gap = (-g / (g - 1)) * size;

    const flow = this.getAttribute("flow");
    if (flow === "scrolled") {
      // FIXME: vertical-rl only, not -lr
      this.setAttribute("dir", vertical ? "rtl" : "ltr");
      this.#top.style.padding = "0";
      const columnWidth = maxInlineSize;

      this.heads = null;
      this.feet = null;
      this.#header.replaceChildren();
      this.#footer.replaceChildren();

      return { flow, height, width, margin, gap, columnWidth };
    }

    const divisor = Math.min(maxColumnCount, Math.ceil(size / maxInlineSize));
    const columnWidth = size / divisor - gap;
    this.setAttribute("dir", rtl ? "rtl" : "ltr");

    const marginalDivisor = vertical
      ? Math.min(2, Math.ceil(width / parseFloat(style.getPropertyValue("--_max-inline-size"))))
      : divisor;
    const marginalStyle = {
      gridTemplateColumns: `repeat(${marginalDivisor}, 1fr)`,
      gap: `${gap}px`,
      direction: this.bookDir === "rtl" ? "rtl" : "ltr",
    };
    Object.assign(this.#header.style, marginalStyle);
    Object.assign(this.#footer.style, marginalStyle);
    const heads = makeMarginals(marginalDivisor, "head");
    const feet = makeMarginals(marginalDivisor, "foot");
    this.heads = heads.map((el) => el.children[0]);
    this.feet = feet.map((el) => el.children[0]);
    this.#header.replaceChildren(...heads);
    this.#footer.replaceChildren(...feet);

    return { height, width, margin, gap, columnWidth };
  }
  render(context = this.#anchorContext) {
    if (!this.#view) return;
    if (this.#building !== undefined || this.#scrollSuspensions) {
      this.#deferredLayout = true;
      this.#anchorContext = context;
      return;
    }
    const changeFlow = this.#view.isScrolled !== this.scrolled;
    const anchor = this.#lastVisibleRange?.cloneRange() ?? this.#anchor;
    const active = this.#entries.find((entry) => entry.view === this.#view);
    if (!this.scrolled && active) this.#keepEntry(active);
    this.#anchorContext = context;
    this.#layingOut = true;
    try {
      const layout = this.#beforeRender({ vertical: this.#vertical, rtl: this.#rtl });
      for (const { view } of this.#entries) view.render(layout);
      this.#updateChapterEdges();
    } finally {
      this.#layingOut = false;
    }
    if (changeFlow && this.scrolled && this.#chapterStarts.size) {
      this.#pendingRender = this.#goTo({ index: this.#index, anchor, context });
      void this.#pendingRender.catch((error: unknown) => console.error("Could not render continuous chapter", error));
    } else void this.#scrollToAnchor(this.#anchor, "anchor", this.#anchorContext);
  }
  waitForCurrentRender() {
    return this.#pendingRender;
  }
  /** Resolves once the resident window around the viewport is satisfied:
   * nearby chapter sources loaded, distant ones released. Navigation itself
   * resolves as soon as the target source is shown. */
  async whenChapterSettled(): Promise<void> {
    for (;;) {
      // Whoever waits for the window does not wait for an idle moment.
      if (this.#runIdleMaintenance) {
        this.#cancelIdleMaintenance?.();
        this.#runIdleMaintenance();
      }
      // A scroll has scheduled a pass for the next frame; let it start.
      if (this.#maintainFrame !== undefined) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        continue;
      }
      const current = this.#maintaining;
      if (!current) return;
      await current;
      // Only a maintenance pass started after this one keeps us waiting.
      if (this.#maintaining === current) return;
    }
  }
  /** Pause native momentum before replacing a scroll chapter's bounds.
   * WebKit can otherwise keep displaying the old scrolling layer even though
   * DOM positions and snapshots already describe the new chapter. The host
   * holds this through its cross-fade, so the layer is retired before layout.
   */
  suspendScroll(): () => void {
    if (!this.scrolled) return () => {};
    const container = this.#container;
    if (this.#scrollSuspensions++ === 0) {
      // Hiding the overflow takes the scrollbar's track away with it. Its
      // place is padded for as long, or the surface would widen and narrow
      // again and every resident document be laid out twice more.
      const track = this.#vertical
        ? container.offsetHeight - container.clientHeight
        : container.offsetWidth - container.clientWidth;
      container.style.overflow = "hidden";
      container.style.setProperty(this.#vertical ? "padding-bottom" : "padding-inline-end", `${track}px`);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.#scrollSuspensions === 0) {
        container.style.removeProperty("overflow");
        container.style.removeProperty("padding-bottom");
        container.style.removeProperty("padding-inline-end");
        this.#layOutDeferred();
      }
    };
  }
  #finishBuild(navigation: number) {
    if (this.#building !== navigation) return;
    this.#building = undefined;
    this.#layOutDeferred();
  }
  /** The layout is free again: run what waited for it. */
  #layOutDeferred() {
    const resize = this.#pendingResize;
    this.#pendingResize = null;
    if (this.#deferredLayout) {
      this.#deferredLayout = false;
      this.render(this.#anchorContext);
    } else if (resize) this.#containerResized(resize.context);
  }
  get scrolled() {
    return this.getAttribute("flow") === "scrolled";
  }
  get scrollProp() {
    const { scrolled } = this;
    return this.#vertical ? (scrolled ? "scrollLeft" : "scrollTop") : scrolled ? "scrollTop" : "scrollLeft";
  }
  get sideProp() {
    const { scrolled } = this;
    return this.#vertical ? (scrolled ? "width" : "height") : scrolled ? "height" : "width";
  }
  /** READAWARE: where the text is read, in the window's coordinates: the
   * container, less the room scrolled text only runs through. */
  get readingArea(): DOMRect {
    const { left, top, width, height } = this.#container.getBoundingClientRect();
    const lead = this.#lead.getBoundingClientRect().height,
      trail = this.#trail.getBoundingClientRect().height;
    return new DOMRect(left, top + lead, width, Math.max(0, height - lead - trail));
  }
  get size() {
    return this.readingArea[this.sideProp];
  }
  /** READAWARE: how much scrolled text runs on beyond the reading area, above and below. */
  get cutOff() {
    if (!this.scrolled || this.#vertical) return { top: 0, bottom: 0 };
    return { top: this.start, bottom: Math.max(0, this.viewSize - this.end) };
  }
  /** READAWARE: how far scrolled text moves for a screen: less than the whole
   * of it, by a line and by what the host fades at either edge
   * (`--foliate-edge-fade`), so a line cut or faded at one is whole after it. */
  get #screenful() {
    const { size } = this;
    const body = this.#view?.document?.body;
    const text = body && body.ownerDocument.defaultView?.getComputedStyle(body);
    const line = text ? parseFloat(text.lineHeight) || parseFloat(text.fontSize) * 1.5 : 0;
    const fade = parseFloat(getComputedStyle(this).getPropertyValue("--foliate-edge-fade")) || 0;
    return Math.max(size / 2, size - line - fade * 2);
  }
  get viewSize() {
    if (this.scrolled)
      return this.#entries.reduce((size, { view }) => size + view.element.getBoundingClientRect()[this.sideProp], 0);
    return this.#view?.element.getBoundingClientRect()[this.sideProp] ?? 0;
  }
  get start() {
    return Math.abs(this.#container[this.scrollProp]);
  }
  get end() {
    return this.start + this.size;
  }
  get page() {
    return Math.floor((this.start + this.end) / 2 / this.size);
  }
  get pages() {
    return Math.round(this.viewSize / this.size);
  }
  scrollBy(options?: ScrollToOptions): void;
  scrollBy(x: number, y: number): void;
  scrollBy(dxOrOptions: number | ScrollToOptions = 0, dy = 0) {
    const dx = typeof dxOrOptions === "number" ? dxOrOptions : (dxOrOptions.left ?? 0);
    if (typeof dxOrOptions !== "number") dy = dxOrOptions.top ?? 0;
    const delta = this.#vertical ? dy : dx;
    const element = this.#container;
    const { scrollProp } = this;
    const [offset, a, b] = this.#scrollBounds;
    const rtl = this.#rtl;
    const min = rtl ? offset - b : offset - a;
    const max = rtl ? offset + a : offset + b;
    element[scrollProp] = Math.max(min, Math.min(max, element[scrollProp] + delta));
    this.#moved();
  }
  /** READAWARE: no page is being turned or dragged, and nothing scrolled just now. */
  get atRest(): boolean {
    return !this.#locked && !this.#touchScrolled && performance.now() - this.#scrolledAt > SETTLED_MS;
  }
  /**
   * READAWARE: change what the host has set in among the text (see insets.ts)
   * and keep the reader where they are: on the page that begins with the same
   * words, or, in scrolled text, with those words at the same height.
   */
  updateInsets(change: () => void) {
    const view = this.#view;
    if (!view?.ready || this.#building !== undefined) {
      // Nothing is on screen yet, or a navigation is about to place the reader.
      change();
      for (const entry of this.#entries) if (entry.view.ready) entry.view.remeasure();
      return;
    }
    const range = this.scrolled ? this.#getVisibleRange() : null;
    const frame = view.document?.defaultView?.frameElement;
    // Where those words are on the scroll surface, wherever it is scrolled to.
    const place = () => {
      const rect = range && anchorRect(range);
      if (!rect || !frame) return 0;
      const box = frame.getBoundingClientRect();
      return this.#vertical ? box.left + rect.right - this.start : box.top + rect.top + this.start;
    };
    const before = place();
    this.#windowing++;
    try {
      change();
      for (const entry of this.#entries) if (entry.view.ready) entry.view.remeasure();
    } finally {
      this.#windowing--;
    }
    if (!this.scrolled) {
      this.#reanchor();
      return;
    }
    const moved = (place() - before) * (this.#vertical ? -1 : 1);
    if (Math.abs(moved) > 0.5) {
      const start = Math.max(0, this.start + moved);
      this.#container[this.scrollProp] = this.#vertical ? -start : start;
      this.#scrollFeedback = { position: this.#container[this.scrollProp], context: this.#anchorContext ?? {} };
      this.#anchoredScroll += moved;
    }
    this.#layOutWhenIdle();
  }
  /** Whether scrolled text stands where the reader's own scrolling brought it.
   * A position set here is a jump, or the layout settling around a reader who
   * stays where they are; and while a chapter replaces another, the browser
   * moves the emptied surface back to its start. */
  get #scrolledByReader() {
    return (
      this.scrolled &&
      this.#building === undefined &&
      !this.#scrollSuspensions &&
      this.#scrollFeedback?.position !== this.#container[this.scrollProp]
    );
  }
  /** READAWARE: tell the host that the text moves under the reader's hand.
   * `page-move`: under a drag or a turn's animation, in the same frame, so what
   * the host draws around the text can move with it (the browser's own scroll
   * event comes a frame late). `scroll-move`: scrolled text runs past. */
  #moved() {
    this.dispatchEvent(new Event(this.scrolled ? "scroll-move" : "page-move"));
  }
  /**
   * READAWARE: where the pages are, for a host that draws around them; null
   * where they do not lie side by side (scrolled flow, vertical text).
   * `position` counts in pages and is whole at rest; pages follow each other
   * `size` pixels apart towards `dir`, and show between `left` and `right`,
   * pixels off the renderer's own sides.
   */
  get pageStage(): PageStage | null {
    if (this.scrolled || this.#vertical || !this.#view) return null;
    const { size } = this;
    if (!size) return null;
    const outer = this.getBoundingClientRect();
    const inner = this.#container.getBoundingClientRect();
    return {
      position: this.start / size,
      size,
      dir: this.#rtl ? -1 : 1,
      left: inner.left - outer.left,
      right: outer.right - inner.right,
    };
  }
  /** READAWARE: what a relocation to the page `step` pages from this one would
   * report; null when the laid-out section has no such page. */
  getPagePlace(step: number): PagePlace | null {
    if (this.scrolled) return null;
    const page = this.page + step;
    if (page < 1 || page > this.pages - 2) return null;
    const range = this.#getVisibleRange(step);
    return range && { index: this.#index, range, ...this.#pageFraction(page) };
  }
  #pageFraction(page: number) {
    // Positions in the source: estimates while a long section is still being
    // laid out, corrected by the relocation that follows its completion.
    const offset = this.#view?.sourceOffset ?? 0;
    const fullContentSize = this.#view?.sourceSize || (this.pages - 2) * this.size;
    return { fraction: (offset + (page - 1) * this.size) / fullContentSize, size: this.size / fullContentSize };
  }
  /** READAWARE: with `discrete-swipe` a drag does not move the page; the
   * release turns once (see {@link discreteSwipeStep}). An e-ink panel
   * redraws for every frame a page follows the finger, smearing ghosts; a
   * single jump on release is one redraw. */
  get #discreteSwipe() {
    return this.hasAttribute("discrete-swipe");
  }
  /** Settle a released page drag on the page {@link swipePageStep} chooses,
   * or turn the page a discrete swipe chose. */
  #settleSwipe(state: TouchState) {
    const discrete = this.#discreteSwipe;
    const step = discrete ? discreteSwipeStep(state.samples) : swipePageStep(state.samples, this.size);
    // Nothing moved, so a discrete swipe that does not turn has nothing to settle.
    if (discrete && step === 0) return;
    const [offset, a, b] = this.#scrollBounds;
    const { pages, size } = this;
    const min = Math.abs(offset) - a;
    const max = Math.abs(offset) + b;
    const wanted = state.page + step;
    const page = Math.floor(Math.max(min, Math.min(max, (wanted + 0.5) * size)) / size);
    // READAWARE: at the book's first or last page the drag is held in
    // place (the bound is closed), so the snap can never reach the spacer
    // page. A swipe that would have turned a page anywhere else is the
    // reader pushing past the book's edge; tell the host. The edge must
    // already be the resting page: a swipe that merely arrives there is
    // not a push past it.
    const pushed =
      step > 0 && wanted >= pages - 1 && this.atEnd ? 1 : step < 0 && wanted <= 0 && this.atStart ? -1 : null;

    this.#turnedAt = performance.now();
    void this.#scrollToPage(page, "snap")
      .then(() => {
        const dir = page <= 0 ? -1 : page >= pages - 1 ? 1 : null;
        if (dir) return this.#goToAdjacent(dir);
        if (pushed) this.dispatchEvent(new CustomEvent<EdgeDetail>("edge", { detail: { dir: pushed } }));
      })
      .catch((error: unknown) => console.error("Could not settle the swipe", error));
  }
  /** The finger's travel since `state`'s last point, in reading order. */
  #swipeTravel(state: TouchState, touch: Touch) {
    const delta = this.#vertical ? state.y - touch.screenY : state.x - touch.screenX;
    return this.#rtl ? -delta : delta;
  }
  #onTouchStart(e: TouchEvent) {
    const touch = e.changedTouches[0];
    if (!touch) return;
    this.#touchState = {
      x: touch.screenX,
      y: touch.screenY,
      page: this.page,
      samples: [{ t: e.timeStamp, travel: 0 }],
    };
  }
  #onTouchMove(e: TouchEvent) {
    const state = this.#touchState;
    if (!state || state.pinched) return;
    state.pinched = (globalThis.visualViewport?.scale ?? 1) > 1;
    if (this.scrolled || state.pinched) return;
    if (e.touches.length > 1) {
      if (this.#touchScrolled) e.preventDefault();
      return;
    }
    e.preventDefault();
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = state.x - touch.screenX,
      dy = state.y - touch.screenY;
    const travel = (state.samples.at(-1)?.travel ?? 0) + this.#swipeTravel(state, touch);
    state.samples.push({ t: e.timeStamp, travel });
    state.x = touch.screenX;
    state.y = touch.screenY;
    this.#touchScrolled = true;
    if (!this.#discreteSwipe) this.scrollBy(dx, dy);
  }
  #onTouchEnd(e: TouchEvent) {
    // READAWARE: only a drag moved the page, so only a drag has a position to
    // settle. A tap left it where it was, and snapping back to the touch's
    // starting page would undo whatever the tap itself turned to (tap zones,
    // a text-unit step onto the next page) a frame later.
    const dragged = this.#touchScrolled;
    this.#touchScrolled = false;
    if (this.scrolled || !dragged) return;
    const state = this.#touchState;
    // READAWARE: the lift is the drag's last point; without it a flick's
    // final stretch is missing from the release velocity.
    const touch = e.changedTouches[0];
    if (state && !state.pinched && touch)
      state.samples.push({
        t: e.timeStamp,
        travel: (state.samples.at(-1)?.travel ?? 0) + this.#swipeTravel(state, touch),
      });

    // XXX: Firefox seems to report scale as 1... sometimes...?
    // at this point I'm basically throwing `requestAnimationFrame` at
    // anything that doesn't work
    requestAnimationFrame(() => {
      if ((globalThis.visualViewport?.scale ?? 1) === 1 && this.#touchState) this.#settleSwipe(this.#touchState);
    });
  }
  // allows one to process rects as if they were LTR and horizontal
  #getRectMapper(view = this.#view): RectMapper {
    const offset = view?.contentOffset ?? 0;
    if (this.scrolled) {
      const size = view?.contentSize ?? this.viewSize;
      const margin = (view?.leadingMargin ?? this.#margin) + this.#viewOffset(view);
      return this.#vertical
        ? ({ left, right }) => ({ left: size - right + margin - offset, right: size - left + margin - offset })
        : ({ top, bottom }) => ({ left: top + margin - offset, right: bottom + margin - offset });
    }
    const pxSize = this.#view?.fullSize ?? this.pages * this.size;
    return this.#rtl
      ? ({ left, right }) => ({ left: pxSize - right - offset, right: pxSize - left - offset })
      : this.#vertical
        ? ({ top, bottom }) => ({ left: top - offset, right: bottom - offset })
        : ({ left, right }) => ({ left: left - offset, right: right - offset });
  }
  async #scrollToRect(rect: DOMRect, reason: RelocateReason | null, context: object, view = this.#view) {
    if (this.scrolled) {
      const offset = this.#getRectMapper(view)(rect).left - this.#margin;
      const last = this.#entries.at(-1)?.view;
      last?.setScrollExtent(offset + this.size - this.#viewOffset(last));
      return this.#scrollTo(offset, reason, false, context);
    }
    const offset = this.#getRectMapper(view)(rect).left;
    return this.#scrollToPage(Math.floor(offset / this.size) + (this.#rtl ? -1 : 1), reason, false, context);
  }
  async #scrollTo(offset: number, reason: RelocateReason | null, smooth = false, context: object = {}) {
    const element = this.#container;
    const { scrollProp, size } = this;
    if (element[scrollProp] === offset) {
      this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size];
      this.#scrollFeedback = { position: element[scrollProp], context };
      this.#afterScroll(reason, context);
      return;
    }
    // FIXME: vertical-rl only, not -lr
    if (this.scrolled && this.#vertical) offset = -offset;
    if ((reason === "snap" || smooth) && this.hasAttribute("animated"))
      return animate(element[scrollProp], offset, 300, easeOutQuad, (x) => {
        element[scrollProp] = x;
        this.#followReader();
        this.#scrollFeedback = { position: element[scrollProp], context };
        this.#moved();
      }).then(() => {
        this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size];
        this.#afterScroll(reason, context);
      });
    else {
      element[scrollProp] = offset;
      // A turn moves the reader on; anything else here says where they are.
      if (reason === null) this.#followReader();
      else this.#holdFromHere();
      this.#scrollFeedback = { position: element[scrollProp], context };
      this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size];
      this.#afterScroll(reason, context);
    }
  }
  async #scrollToPage(page: number, reason: RelocateReason | null, smooth = false, context?: object) {
    const offset = this.size * (this.#rtl ? -page : page);
    return this.#scrollTo(offset, reason, smooth, context);
  }
  async scrollToAnchor(anchor: Anchor, select?: boolean, context?: object) {
    const doc =
      typeof anchor === "number"
        ? this.#view?.document
        : "startContainer" in anchor
          ? anchor.startContainer.ownerDocument
          : anchor.ownerDocument;
    const entry = this.#entries.find((entry) => entry.view.document === doc);
    if (entry) return this.#goTo({ index: entry.index, anchor, select, context });
  }
  async #scrollToAnchor(anchor: Anchor, reason: RelocateReason = "anchor", context: object = {}): Promise<void> {
    this.#anchor = anchor;
    this.#anchorIndex = this.#index;
    this.#anchorContext = context;
    this.#reveal(anchor);
    // if anchor is an element or a range
    if (typeof anchor !== "number") {
      const rect = anchorRect(anchor);
      // A stored CFI can resolve to collapsed whitespace or a hidden
      // publisher anchor (common on covers). It has no layout rect;
      // still position the selected chapter and publish its relocation.
      // Otherwise open finishes with no location and an empty reader.
      // A re-anchor after layout has no such duty: an anchor that lost
      // its geometry must not fling the reader to the top.
      if (!rect) return reason === "anchor" ? undefined : this.#scrollToAnchor(0, reason, context);
      // A scroll chapter holds several documents; map the anchor with
      // the part that owns it, not with whichever part is active.
      const doc = "startContainer" in anchor ? anchor.startContainer.ownerDocument : anchor.ownerDocument;
      const owner = this.#entries.find((entry) => entry.view.document === doc)?.view ?? this.#view;
      await this.#scrollToRect(rect, reason, context, owner);
      return;
    }
    // if anchor is a fraction
    if (this.scrolled) {
      this.#entries.at(-1)?.view.setScrollExtent(0);
      const size = this.#view?.element.getBoundingClientRect()[this.sideProp] ?? 0;
      const offset = this.#viewOffset() + anchor * size;
      await this.#scrollTo(offset, reason, false, context);
      return;
    }
    const { pages } = this;
    if (!pages) return;
    const textPages = pages - 2;
    const newPage = Math.round(anchor * (textPages - 1));
    await this.#scrollToPage(newPage + 1, reason, false, context);
  }
  /**
   * What to hold on to where the reader is. Where nothing of the section shows
   * (an empty page, the margin under a short chapter) there is no text to do
   * it with, and the range found is the section's start: a layout settling
   * just after the turn would take the reader back there, every time they
   * turned. Such a place is known by how far into the section it is.
   */
  #placeOf(range: Range): Anchor {
    return range.collapsed ? this.#pagePlace() : range;
  }
  /** The page or screen shown, as the fraction `#scrollToAnchor` finds it by. */
  #pagePlace(): number {
    if (this.scrolled) {
      const extent = this.#view?.element.getBoundingClientRect()[this.sideProp] ?? 0;
      return extent > 0 ? Math.max(0, Math.min(1, (this.start - this.#viewOffset()) / extent)) : 0;
    }
    const last = this.pages - 3;
    return last > 0 ? Math.max(0, Math.min(1, (this.page - 1) / last)) : 0;
  }
  /** What shows of the section now, or `step` pages on (paginated flow). */
  #getVisibleRange(step = 0) {
    const doc = this.#view?.document;
    if (!doc) return null;
    let range: Range;
    if (this.scrolled)
      range = getVisibleRange(doc, this.start + this.#margin, this.end - this.#margin, this.#getRectMapper());
    else {
      const { size } = this;
      // The page at rest: mid-turn the pages lie across the view.
      const start = step ? (this.page + step) * size : this.start;
      const lead = this.#rtl ? -size : size;
      range = getVisibleRange(doc, start - lead, start + size - lead, this.#getRectMapper());
    }
    return this.#view?.clampRange(range) ?? range;
  }
  getVisibleRanges(): { index: number; range: Range }[] {
    if (!this.scrolled) {
      const range = this.#getVisibleRange();
      return range ? [{ index: this.#index, range }] : [];
    }
    const start = this.start + this.#margin,
      end = this.end - this.#margin;
    return this.#entries.flatMap(({ view, index }) => {
      const doc = view.document,
        offset = this.#viewOffset(view);
      if (!doc || offset >= end || offset + view.element.getBoundingClientRect()[this.sideProp] <= start) return [];
      return [{ index, range: view.clampRange(getVisibleRange(doc, start, end, this.#getRectMapper(view))) }];
    });
  }
  #afterScroll(reason: RelocateReason | null, context: object = {}) {
    this.#coverViewport();
    this.#activateVisible(context);
    const range = this.#getVisibleRange();
    if (!range) return;
    this.#lastVisibleRange = range;
    // A re-anchor is the layout settling under a reader who has not moved:
    // the window around them is checked when the main thread is idle.
    if (this.scrolled && !this.#windowing) {
      if (reason === "anchor") this.#maintainWhenIdle(context);
      else void this.#maintainWindow(context);
    }
    // don't set new anchor if relocation was to scroll to anchor
    if (reason !== "selection" && reason !== "navigation" && reason !== "anchor") {
      this.#anchor = this.#placeOf(range);
      this.#anchorIndex = this.#index;
      this.#anchorContext = context;
    } else this.#justAnchored = true;
    this.#anchoredScroll = this.start;
    // READAWARE: the blank page past either end of a section is no place in
    // the book: a turn rests there only until the next section is shown, which
    // reports itself. Reported, its empty range read as the start of the
    // section, or as the chapter before it.
    if (!this.scrolled && this.pages > 2 && (this.page < 1 || this.page > this.pages - 2)) return;

    const index = this.#index;
    const detail: RelocateDetail = { reason, range, index, context };
    if (reason === "navigation" && this.#turnNavigation === this.#navigation) detail.turn = true;
    if (detail.turn || reason === "page" || reason === "snap") detail.turnedAt = this.#turnedAt;
    if (this.scrolled)
      // An estimate while a long section is still being laid out, as in #pageFraction.
      detail.fraction =
        Math.max(0, (this.#view?.sourceOffset ?? 0) + this.start - this.#viewOffset()) /
        (this.#view?.sourceFullSize || this.viewSize);
    else if (this.pages > 0) {
      const { page } = this;
      // Hidden on the first page only; otherwise inherit, so a hidden host hides it too.
      this.#header.style.visibility = page > 1 ? "" : "hidden";
      Object.assign(detail, this.#pageFraction(page));
    }
    this.dispatchEvent(new CustomEvent("relocate", { detail }));
    this.#layOutWhenIdle();
  }
  async #loadSection(
    index: number,
    live: () => boolean,
    context: object,
    replace = false,
    openAt?: (doc: Document) => Anchor | undefined,
  ): Promise<SectionEntry | undefined> {
    const section = this.sections[index];
    const { src, release: unload } = await loadSection(section, this.unreadableText);
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        unload();
      }
    };
    if (!live()) {
      release();
      return;
    }
    if (typeof src !== "string") {
      release();
      throw new Error("Reflowable section must load a document URL");
    }
    if (replace) this.#keepEntry();
    const entry = this.#createView(index, release);
    // WebKit lays an iframe's document out whenever it lays its host out:
    // measured with the section in place, the host would have it laid out
    // whole before a window could be opened on it (see LayoutWindow). Only a
    // section whose text runs another way than the one before it, which
    // arranges the host differently, is still measured then.
    let measured: (Dimensions & { vertical: boolean }) | undefined;
    const { view } = entry;
    // Joining others, it takes no room until it has something to put there:
    // the reader would scroll into an empty screen.
    if (!replace) {
      entry.joining = true;
      view.element.style.display = "none";
    }
    if (!this.#view) this.#activate(entry);
    try {
      await view.load(
        src,
        (doc) => {
          if (!live()) return;
          if (doc.head) {
            const fontFaces = doc.createElement("style"),
              rules = doc.createElement("style");
            // After the publisher's, whose face of the same name would win.
            doc.head.append(fontFaces, rules);
            this.#styleMap.set(doc, { fontFaces, rules });
          }
          this.#applyStyles(view);
          this.dispatchEvent(new CustomEvent("load", { detail: { doc, index, context } }));
        },
        (direction) =>
          this.#beforeRender(this.#view === view ? direction : { vertical: this.#vertical, rtl: this.#rtl }, measured),
        openAt,
        () => {
          const { width, height } = this.readingArea;
          measured = { width, height, vertical: this.#vertical };
          view.element.style.display = "flex";
        },
      );
      if (!live()) {
        this.#dropEntry(entry);
        return;
      }
      this.dispatchEvent(
        new CustomEvent("create-overlayer", {
          detail: {
            doc: view.document,
            index,
            context,
            attach: (overlayer: Overlayer) => (view.overlayer = overlayer),
          },
        }),
      );
      return entry;
    } catch (error) {
      this.#dropEntry(entry);
      if (this.#view === view) this.#view = null;
      if (live()) throw error;
    }
  }
  // Resident window policy, in viewports: load the next source once the
  // reader is within PREFETCH of a resident edge; release sources more than
  // RETAIN beyond the viewport. Bounded work and memory for any chapter size.
  static readonly #PREFETCH = 2;
  static readonly #RETAIN = 3;
  #maintainWindow(context: object = {}): Promise<void> {
    if (this.#maintaining) {
      this.#maintainAgain = true;
      return this.#maintaining;
    }
    const run = (async () => {
      do {
        this.#maintainAgain = false;
        // A navigation in progress schedules its own maintenance once
        // the target is shown; a debounced scroll must not act on a
        // half-built surface.
        if (!this.scrolled || !this.#chapterStarts.size || !this.#view?.ready || this.#building !== undefined) return;
        const size = this.size;
        if (!size) return;
        this.#activateVisible(context);
        if (this.viewSize - this.end < size * Paginator.#PREFETCH && this.#extensionFailed[1] === undefined)
          await this.#extend(1, context);
        if (this.start < size * Paginator.#PREFETCH && this.#extensionFailed[-1] === undefined)
          await this.#extend(-1, context);
        this.#releaseDistant();
      } while (this.#maintainAgain);
    })();
    // Clear only after the promise settles, so a pass that returns
    // synchronously cannot leave a resolved promise registered forever.
    this.#maintaining = run;
    void run
      .finally(() => {
        if (this.#maintaining === run) this.#maintaining = undefined;
      })
      .catch((error: unknown) => console.warn("Chapter window maintenance failed", error));
    return run;
  }
  /** Run `task` once the main thread is idle. Returns the function that cancels it. */
  #whenIdle(task: () => void): () => void {
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(task, { timeout: 1000 });
      return () => cancelIdleCallback(id);
    }
    // WebKit has no idle callback: the task after the next frame stands in
    // for it. A hidden document renders no frames.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = document.hidden
      ? undefined
      : requestAnimationFrame(() => {
          timer = setTimeout(task);
        });
    if (frame === undefined) timer = setTimeout(task);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }
  /** Lay out the place `anchor` names, when its section is still being laid out. */
  #reveal(anchor: Anchor) {
    const doc =
      typeof anchor === "number"
        ? null
        : "startContainer" in anchor
          ? anchor.startContainer.ownerDocument
          : anchor.ownerDocument;
    const view = (doc && this.#entries.find((entry) => entry.view.document === doc)?.view) || this.#view;
    if (!view?.windowed) return;
    // The anchor is measured next, by the caller: nothing is re-anchored for this growth.
    this.#windowing++;
    try {
      if (view.reveal(anchor)) this.#updateChapterEdges();
    } finally {
      this.#windowing--;
    }
  }
  /**
   * Keep a long section laid out around the viewport as the reader moves
   * through it (see LayoutWindow). What is on screen stays where it is:
   * content joining above it is measured and the surface scrolled by as much.
   */
  #coverViewport() {
    if (this.#windowing || !this.#entries.some(({ view }) => view.windowed)) return;
    const reach = this.size * Paginator.#PREFETCH;
    if (!reach) return;
    if (!this.scrolled) {
      // Only later pages are covered, and they move nothing (see SectionView.cover).
      const view = this.#view;
      if (!view?.windowed) return;
      const size = this.#rtl ? -this.size : this.size;
      this.#windowing++;
      try {
        while (view.cover(this.start - size - reach, this.end - size + reach, this.#getRectMapper(view)));
      } finally {
        this.#windowing--;
      }
      return;
    }
    for (const { view } of [...this.#entries]) {
      // One batch at a time: each may move the surface under the viewport.
      for (let grown = true; grown && view.windowed; ) {
        const settle = this.#stableViewport({ sameContent: true });
        try {
          grown = view.cover(this.start - reach, this.end + reach, this.#getRectMapper(view));
          if (grown) this.#updateChapterEdges();
        } finally {
          settle();
        }
      }
    }
  }
  /** Lay out one more batch at the resident edge in `dir`, when that edge's document has one waiting. */
  #growEdge(dir: -1 | 1): boolean {
    const edge = this.#edge(dir);
    if (!edge?.view.hasDeferred(dir)) return false;
    const settle = this.#stableViewport({ sameContent: true });
    try {
      const grown = edge.view.grow(dir);
      if (grown) this.#updateChapterEdges();
      return grown;
    } finally {
      settle();
    }
  }
  /** One more batch of a section that is still being laid out. False when none is. */
  #layOutBatch(): boolean {
    const entry =
      this.#entries.find(({ view }) => view === this.#view && view.windowed) ??
      this.#entries.find(({ view }) => view.windowed);
    if (!entry) return false;
    // A batch always joins while a section is unfinished. Should one ever
    // not, the rest is laid out at once: the callers loop until it is whole.
    const grow = () => entry.view.grow() || entry.view.layOutAll();
    if (this.scrolled) {
      const settle = this.#stableViewport({ sameContent: true });
      try {
        grow();
        this.#updateChapterEdges();
      } finally {
        settle();
      }
    } else {
      // Paginated, content joins before the reader only ahead of a chapter
      // that opens on a forced break, which leaves its pages as they were
      // (see LayoutWindow.breakStarts). Should the page shown change all the
      // same, the reader is put back on their place.
      const before = this.#getVisibleRange();
      this.#windowing++;
      try {
        grow();
      } finally {
        this.#windowing--;
      }
      const after = this.#getVisibleRange();
      if (before && after && before.compareBoundaryPoints(Range.START_TO_START, after) !== 0) {
        console.warn("Laying out a section moved the page being read; re-anchoring");
        this.#reanchor();
      }
    }
    return true;
  }
  /**
   * Complete the sections that were laid out around the reader only, a batch
   * per idle moment. When the last one is whole, the place is reported once
   * more: page counts and progress were estimates until then.
   */
  #layOutWhenIdle() {
    if (this.#cancelIdleLayout || !this.#entries.some(({ view }) => view.windowed)) return;
    const step = () => {
      this.#cancelIdleLayout = undefined;
      // A navigation lays its own target out, and schedules this again.
      if (this.#building !== undefined) return;
      // The surface is changing hands (a paused scroll layer, a source file
      // joining): wait it out. So is a reader in motion, who keeps the
      // frames; the viewport is covered as they go.
      if (this.#scrollSuspensions || this.#windowing || (this.scrolled && this.start !== this.#idleLayoutScroll)) {
        this.#idleLayoutScroll = this.start;
        this.#layOutWhenIdle();
        return;
      }
      // Late in a very long section one batch holds the thread for many
      // frames. It then waits for a pause, not to land on the next turn.
      const pause = this.#batchTime > LONG_BATCH_MS ? this.#movedAt + READER_PAUSE_MS - performance.now() : 0;
      if (pause > 0) {
        const timer = setTimeout(step, pause);
        this.#cancelIdleLayout = () => clearTimeout(timer);
        return;
      }
      const started = performance.now();
      const joined = this.#layOutBatch();
      this.#batchTime = performance.now() - started;
      if (!joined) return;
      // Content that joined above the viewport moved the surface, not the reader.
      this.#idleLayoutScroll = this.start;
      if (this.#entries.some(({ view }) => view.windowed)) this.#layOutWhenIdle();
      else this.#reportLayout();
    };
    this.#cancelIdleLayout = this.#whenIdle(step);
  }
  /**
   * Every resident section is laid out whole: report the reader's place with
   * exact numbers. Nothing on screen moved for it, so nothing is scrolled.
   */
  #reportLayout() {
    this.#updateChapterEdges();
    const moved = this.scrolled && Math.abs(this.start - this.#anchoredScroll) > 1;
    this.#afterScroll(moved ? "scroll" : "anchor", this.#anchorContext ?? {});
  }
  /**
   * Whether every resident section is laid out whole. While one is not, the
   * surface's extent and page count cover only what is laid out so far.
   */
  get laidOut(): boolean {
    return !this.#entries.some(({ view }) => view.windowed);
  }
  /**
   * Resolves once every resident section is laid out whole, without waiting
   * for idle moments. For callers that need the section's exact extent now.
   */
  async whenLaidOut(): Promise<void> {
    await this.#pendingRender;
    let grown = false;
    while (this.#entries.some(({ view }) => view.windowed)) {
      if (this.#building !== undefined || this.#scrollSuspensions) {
        await new Promise((resolve) => setTimeout(resolve));
        continue;
      }
      this.#cancelIdleLayout?.();
      this.#cancelIdleLayout = undefined;
      if (!this.#layOutBatch()) break;
      grown = true;
    }
    if (grown) this.#reportLayout();
  }
  /**
   * Fill in around a place the reader was just taken to. Sources beyond the
   * viewport wait until the page they asked for is on screen and the main
   * thread has nothing better to do: loading one is as much work as the
   * navigation itself, and it must not stand between the reader and their
   * first input. A scroll maintains the window at once (see the constructor),
   * whatever is pending here.
   */
  #maintainWhenIdle(context: object) {
    this.#cancelIdleMaintenance?.();
    this.#cancelIdleMaintenance = this.#runIdleMaintenance = undefined;
    if (!this.scrolled || !this.#chapterStarts.size) return;
    // A chapter that ends inside the viewport while more of it is waiting
    // (a heading closing one source, its text opening the next) is a page
    // only half shown: that is the navigation's own work, not background.
    if (this.hasPendingContent(1) && this.viewSize - this.end < 1) {
      void this.#maintainWindow(context);
      return;
    }
    const run = () => {
      this.#cancelIdleMaintenance = undefined;
      this.#runIdleMaintenance = undefined;
      void this.#maintainWindow(context);
    };
    this.#runIdleMaintenance = run;
    this.#cancelIdleMaintenance = this.#whenIdle(run);
  }
  #extentOf({ view }: SectionEntry): number {
    return view.element.getBoundingClientRect()[this.sideProp];
  }
  /** What is joining at that end of the strip takes up. It may be left out again, so a turn stops short of it. */
  #joiningExtent(dir: -1 | 1): number {
    const outermost = this.#entries.at(dir < 0 ? 0 : -1);
    return outermost?.joining ? this.#extentOf(outermost) : 0;
  }
  /** Load the chapter's next source in `dir` onto the resident edge.
   * Resolves true when a source was added. */
  #extend(dir: -1 | 1, context: object = {}): Promise<boolean> {
    const pending = this.#extending[dir];
    if (pending) return pending;
    const run = (async () => {
      const token = this.#chapterToken;
      const live = () => token === this.#chapterToken && this.scrolled;
      const edge = this.#edge(dir);
      if (!edge || !this.#hasPendingSource(dir)) return false;
      const index = this.#adjacentIndex(dir, edge.index);
      if (index === undefined) return false;
      // The joining part enters the surface (and lays out) while it loads,
      // so the reader's position is captured before the load and restored
      // once the part is placed; expansions in between must not re-anchor.
      const settle = this.#stableViewport();
      try {
        let next: SectionEntry | undefined;
        try {
          // It joins at the end that meets the resident surface.
          next = await this.#loadSection(index, live, context, false, () => (dir < 0 ? 1 : 0));
        } catch (error) {
          // Leave the edge open for an explicit retry (next navigation
          // or page turn) instead of hammering a failing source on scroll.
          this.#extensionFailed[dir] = index;
          console.warn("Could not load chapter continuation", index, error);
          return false;
        }
        if (!next || !live()) return false;
        next.view.selectChapter(dir < 0 ? 1 : 0);
        // Nor does a strip turn a corner: lines that run the other way (the
        // colophon of a book set vertically) scroll the other way too.
        const turnsCorner = next.view.vertical !== edge.view.vertical;
        if (turnsCorner || (dir > 0 && next.view.startsChapter)) {
          this.#dropEntry(next);
          this.#chapterEdges[dir > 0 ? "last" : "first"] = edge.index;
          this.#updateChapterEdges();
          return false;
        }
        next.joining = false;
        if (dir < 0 && next.view.startsChapter) this.#chapterEdges.first = next.index;
        this.#updateChapterEdges();
        return true;
      } finally {
        settle();
      }
    })().finally(() => {
      delete this.#extending[dir];
    });
    this.#extending[dir] = run;
    return run;
  }
  /** Release resident sources far outside the viewport, keeping the reading
   * position, the active document and any document holding a selection. */
  #releaseDistant() {
    if (!this.scrolled || this.#entries.length < 2) return;
    const size = this.size;
    const keepFrom = this.start - size * Paginator.#RETAIN,
      keepTo = this.end + size * Paginator.#RETAIN;
    const anchorDoc =
      typeof this.#anchor === "number"
        ? null
        : "startContainer" in this.#anchor
          ? this.#anchor.startContainer.ownerDocument
          : this.#anchor.ownerDocument;
    const distant: SectionEntry[] = [];
    let offset = 0;
    for (const entry of this.#entries) {
      const extent = entry.view.element.getBoundingClientRect()[this.sideProp];
      const doc = entry.view.document;
      const selected = doc?.getSelection()?.isCollapsed === false;
      if (
        (offset + extent < keepFrom || offset > keepTo) &&
        entry.view !== this.#view &&
        doc !== anchorDoc &&
        !selected
      )
        distant.push(entry);
      offset += extent;
    }
    if (!distant.length) return;
    this.#withStableViewport(() => {
      for (const entry of distant) this.#dropEntry(entry);
      this.#updateChapterEdges();
    });
  }
  #canGoToIndex(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index <= this.sections.length - 1;
  }
  async #goTo({ index, anchor, select, context = {} }: ResolvedNavigation, navigation = ++this.#navigation) {
    if (!this.#canGoToIndex(index)) return;
    const hasFocus = this.#view?.document?.hasFocus();
    this.#building = navigation;
    // Any navigation that replaces the scroll chapter's surface must first
    // retire the old native scrolling layer (see suspendScroll). TOC jumps,
    // bookmarks and chapter shortcuts arrive here without the host's
    // cross-fade, so the engine holds the suspension itself.
    let resumeScroll: (() => void) | undefined;
    const retireScrollLayer = () => {
      resumeScroll ??= this.suspendScroll();
    };
    try {
      let entry = this.#entries.find((entry) => entry.index === index && entry.view.ready);
      if (!entry) {
        retireScrollLayer();
        entry = await this.#loadSection(
          index,
          () => navigation === this.#navigation,
          context,
          true,
          // The place to lay a long section out around. A target that cannot
          // be resolved fails the navigation below, as it always did.
          (doc) => {
            try {
              return (typeof anchor === "function" ? anchor(doc) : anchor) ?? 0;
            } catch {
              return undefined;
            }
          },
        );
      }
      if (!entry || navigation !== this.#navigation) return;
      this.#activate(entry, context);
      const doc = entry.view.document;
      if (!doc) return;
      const chapter = entry.view.chapterIndex;
      const localAnchor = entry.view.selectChapter((typeof anchor === "function" ? anchor(doc) : anchor) ?? 0);
      if (!this.scrolled || chapter !== entry.view.chapterIndex) {
        retireScrollLayer();
        this.#keepEntry(entry);
      }
      this.#extensionFailed = {};
      this.#updateChapterEdges();
      this.#activate(entry, context, true);
      await this.#scrollToAnchor(localAnchor, select ? "selection" : "navigation", context);
      if (hasFocus) this.focusView(context);
    } finally {
      resumeScroll?.();
      this.#finishBuild(navigation);
      // The target source is on screen; its chapter neighbours follow
      // on demand, without holding the navigation open.
      if (navigation === this.#navigation) this.#maintainWhenIdle(context);
    }
  }
  async goTo(target: MaybePromise<ResolvedNavigation | null | undefined>) {
    const jump = ++this.#jump;
    if (this.#turning) {
      await this.#turning;
      if (jump !== this.#jump) return;
    }
    this.#pendingRender = Promise.resolve();
    const navigation = ++this.#navigation;
    const resolved = await target;
    if (navigation === this.#navigation && resolved && this.#canGoToIndex(resolved.index))
      return this.#goTo(resolved, navigation);
  }
  async #scrollPrev(distance: number | undefined, context: object): Promise<boolean | undefined> {
    if (!this.#view) return true;
    if (this.scrolled) {
      const top = this.#joiningExtent(-1);
      if (this.start > top)
        return this.#scrollTo(Math.max(top, this.start - (distance ?? this.#screenful)), null, true, context).then(
          () => false,
        );
      // The chapter continues above but is not resident yet: bring it
      // in and keep scrolling instead of leaving the chapter.
      if (this.#growEdge(-1)) return this.#scrollPrev(distance, context);
      if (this.#hasPendingSource(-1)) {
        delete this.#extensionFailed[-1];
        if (await this.#extend(-1, context)) return this.#scrollPrev(distance, context);
      }
      return true;
    }
    // Nothing before the first page: `#goToAdjacent` finds that out and says so.
    if (this.atStart) return true;
    const page = this.page - 1;
    return this.#scrollToPage(page, "page", true, context).then(() => page <= 0);
  }
  async #scrollNext(distance: number | undefined, context: object): Promise<boolean | undefined> {
    if (!this.#view) return true;
    if (this.scrolled) {
      const extent = this.viewSize - this.#joiningExtent(1);
      if (extent - this.end > 2)
        return this.#scrollTo(
          Math.min(extent === this.viewSize ? extent : extent - this.size, this.start + (distance || this.#screenful)),
          null,
          true,
          context,
        ).then(() => false);
      // What was on the screen before more comes in below it. Going on by a
      // whole screen from a short end would pass over what came in under it.
      const seen = Math.min(this.size, extent - this.start) - (this.size - this.#screenful);
      const goOn = () => {
        const step = Math.min(distance || this.#screenful, seen);
        if (this.viewSize - this.end > 2 && step > this.size / 8) return this.#scrollNext(step, context);
        this.#afterScroll(null, context);
        return false;
      };
      if (this.#growEdge(1)) return goOn();
      if (this.#hasPendingSource(1)) {
        delete this.#extensionFailed[1];
        if (await this.#extend(1, context)) {
          // A source with nothing to show is no page to turn to.
          if (this.viewSize - this.end <= 2 && !this.#entries.at(-1)?.view.showsAnything)
            return this.#scrollNext(distance, context);
          return goOn();
        }
      }
      return true;
    }
    if (this.atEnd) return true;
    // The pages after this one, when the section is still being laid out.
    this.#coverViewport();
    const page = this.page + 1;
    const pages = this.pages;
    return this.#scrollToPage(page, "page", true, context).then(() => page >= pages - 1);
  }
  get atStart() {
    if (this.scrolled) {
      const first = this.#edge(-1);
      return (
        !!first &&
        !first.view.hasChapter(-1) &&
        !first.view.hasDeferred(-1) &&
        this.#adjacentIndex(-1, first.index) == null &&
        this.start <= 1
      );
    }
    return !this.#view?.hasChapter(-1) && this.#adjacentIndex(-1) == null && this.page <= 1;
  }
  get atEnd() {
    if (this.scrolled) {
      const last = this.#edge(1);
      return (
        !!last &&
        !last.view.hasChapter(1) &&
        !last.view.hasDeferred(1) &&
        this.#adjacentIndex(1, last.index) == null &&
        this.end >= this.viewSize - 2
      );
    }
    return (
      !this.#view?.hasChapter(1) &&
      !this.#view?.hasDeferred(1) &&
      this.#adjacentIndex(1) == null &&
      this.page >= this.pages - 2
    );
  }
  #adjacentIndex(dir: -1 | 1, from = this.#index): number | undefined {
    for (let index = from + dir; this.#canGoToIndex(index); index += dir)
      if (this.sections[index]?.linear !== "no") return index;
  }
  async #turnPage(dir: -1 | 1, distance?: number, context: object = {}, askedAt = performance.now()) {
    if (this.#locked) return;
    this.#locked = true;
    this.#movedAt = performance.now();
    this.#turnedAt = askedAt;
    try {
      const move = this.#movePage(dir, distance, context);
      // Only says when the turn is over; a failure reaches whoever turned, below.
      this.#turning = move.catch(() => undefined);
      const left = await move.finally(() => {
        this.#turning = undefined;
      });
      if (left || !this.hasAttribute("animated")) await wait(100);
    } finally {
      this.#locked = false;
    }
  }
  /** Whether the turn left the section it was asked in. */
  async #movePage(dir: -1 | 1, distance: number | undefined, context: object): Promise<boolean> {
    const shouldGo = await (dir === -1 ? this.#scrollPrev(distance, context) : this.#scrollNext(distance, context));
    if (shouldGo) await this.#goToAdjacent(dir, context);
    return !!shouldGo;
  }
  async #goToAdjacent(dir: -1 | 1, context: object = {}) {
    const edge = this.scrolled ? this.#edge(dir) : this.#entries.find((entry) => entry.view === this.#view);
    // The edge is only as far as this section is laid out: lay the rest out
    // and stay, rather than skip it for the next section.
    if (edge?.view.hasDeferred(dir)) {
      this.#windowing++;
      try {
        edge.view.layOutAll();
      } finally {
        this.#windowing--;
      }
      this.#reanchor();
      return;
    }
    // Turning back may lay out the chapter turned to first; the turn
    // anchors itself, so that layout must not re-anchor on the way.
    this.#windowing++;
    let turned: boolean | undefined;
    try {
      turned = edge?.view.turnChapter(dir);
    } finally {
      this.#windowing--;
    }
    if (turned && edge) {
      const navigation = (this.#turnNavigation = ++this.#navigation);
      this.#building = navigation;
      // Same-file chapter turns swap the scroll surface too; keep the
      // old momentum layer retired until the new chapter is anchored.
      const resumeScroll = this.suspendScroll();
      try {
        this.#keepEntry(edge);
        this.#updateChapterEdges();
        this.#activate(edge, context, true);
        await this.#scrollToAnchor(dir < 0 ? 1 : 0, "navigation", context);
      } finally {
        resumeScroll();
        this.#finishBuild(navigation);
        if (navigation === this.#navigation) this.#maintainWhenIdle(context);
      }
      return;
    }
    const index = this.#adjacentIndex(dir, edge?.index);
    if (index !== undefined) {
      const navigation = (this.#turnNavigation = ++this.#navigation);
      await this.#goTo({ index, anchor: dir < 0 ? 1 : 0, context }, navigation);
      return;
    }
    // READAWARE: a turn with nowhere to go — past the last page or before
    // the first. Every way of turning, in either flow, ends here (or, for a
    // drag, in `#settleSwipe`), so the host asks for a turn and is told when
    // there was none, instead of working out beforehand where the book ends.
    this.dispatchEvent(new CustomEvent<EdgeDetail>("edge", { detail: { dir, context } }));
  }
  prev(distance?: number, context?: object, askedAt?: number) {
    return this.#turnPage(-1, distance, context, askedAt);
  }
  next(distance?: number, context?: object, askedAt?: number) {
    return this.#turnPage(1, distance, context, askedAt);
  }
  prevSection() {
    const index = this.#adjacentIndex(-1);
    return this.goTo(index === undefined ? undefined : { index });
  }
  nextSection() {
    const index = this.#adjacentIndex(1);
    return this.goTo(index === undefined ? undefined : { index });
  }
  firstSection() {
    const index = this.sections.findIndex((section) => section.linear !== "no");
    return this.goTo({ index });
  }
  lastSection() {
    const index = this.sections.findLastIndex((section) => section.linear !== "no");
    return this.goTo({ index });
  }
  getContents(): Content[] {
    // Keep the reading-position document first for existing consumers;
    // annotations and selection can address every resident source document.
    const entries = [...this.#entries].sort((a, b) => Number(b.view === this.#view) - Number(a.view === this.#view));
    return entries.flatMap(({ index, view }) =>
      view.ready && view.document ? [{ index, overlayer: view.overlayer, doc: view.document }] : [],
    );
  }
  setStyles(styles: Styles, context: object = {}) {
    this.#styles = styles;
    this.#styleRevision++;
    this.#anchorContext = context;
    for (const { view } of this.#entries) this.#applyStyles(view);
  }
  #applyStyles(view: SectionView) {
    const doc = view.document;
    if (!doc) return;
    const elements = this.#styleMap.get(doc);
    if (!elements) return;
    const { fontFaces, rules } =
      typeof this.#styles === "object" && this.#styles ? this.#styles : { fontFaces: "", rules: this.#styles ?? "" };
    const facesChanged = elements.fontFaces.textContent !== fontFaces;
    if (!facesChanged && elements.rules.textContent === rules) return;
    const revision = this.#styleRevision;
    // Written only when they change: rewriting a stylesheet loads its faces
    // again, and the text would leave its font for as long as that takes.
    if (facesChanged) elements.fontFaces.textContent = fontFaces;
    elements.rules.textContent = rules;
    // A section still loading is laid out with these styles in its first pass.
    if (!view.ready) return;
    // Once per frame, whatever the number of stylesheets set in it. The pass
    // itself waits for any faces the new styles bring in.
    requestAnimationFrame(() => {
      if (this.#entries.some((entry) => entry.view === view) && revision === this.#styleRevision) {
        if (this.#view === view) this.#background.style.background = getBackground(doc);
        view.refreshStyles();
      }
    });
  }
  focusView(context: object = {}) {
    const doc = this.#view?.document;
    if (!doc) return;
    if (this.inputBridge) this.inputBridge.focusDocument(doc, context);
    else doc.defaultView?.focus();
  }
  destroy() {
    this.#inputRevision++;
    this.#focusRequest = undefined;
    this.inputBridge = undefined;
    this.#styleRevision++;
    this.#navigation++;
    this.#jump++;
    this.#transformController?.abort();
    this.#observer.disconnect();
    this.#keepEntry();
    this.#extending = {};
    this.#building = undefined;
    this.#deferredLayout = false;
    this.#pendingResize = null;
    this.#mediaQuery.removeEventListener("change", this.#mediaQueryListener);
  }
}

customElements.define("foliate-paginator", Paginator);
