/**
 * Page turning, section crossing, and the scroll-mode shell dismissal that
 * shares its wheel travel.
 *
 * Extracted from FoliateReaderView. These three concerns are one cluster: they
 * all read the wheel/keyboard travel against the renderer's scroll edges and
 * decide whether it means "scroll", "turn", "cross a section", or "put the
 * chrome away". Every piece of state they need is private to them.
 *
 * Every way of turning — keys, buttons, taps, swipes, the wheel, the volume
 * buttons — is one call, `turn`, and what it does is decided when its turn
 * comes, not when it was asked for: a page still sliding in has no settled
 * position to decide by. Whether anything is left to turn to is the engine's
 * answer (its `edge` event opens the end of the book, see `lib/book-end`).
 *
 * The callbacks are also mirrored into refs, because the per-section document
 * listeners are attached once per `load` and must reach the latest closure
 * without being re-attached.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { getScrollEdges, isAtEndOfBook, isAtStartOfBook, type FoliateView } from "../lib/foliate-engine";
import type { ReadingMode } from "@/features/settings/lib/reader-settings";
import { prefersReducedMotion } from "@/features/settings";
import type { BookEnd } from "../lib/book-end";

/** Cross-fade timings for a lazy section swap. */
const SECTION_CROSS_FADE_MS = 140;
const SECTION_CROSS_COOLDOWN_MS = 120;
/** Wheel travel past a scroll edge before a section crossing commits. */
const SECTION_CROSS_OVERSCROLL_PX = 220;
/** Idle time after which accumulated overscroll decays back to zero. */
const OVERSCROLL_RESET_MS = 220;
/** Deliberate scroll distance that dismisses the reader shell. */
const SHELL_DISMISS_SCROLL_PX = 90;

type Options = {
  viewRef: RefObject<FoliateView | null>;
  readingModeRef: RefObject<ReadingMode>;
  shellVisibleRef: RefObject<boolean>;
  onContentScrollRef: RefObject<(() => void) | undefined>;
  clearSelection: () => void;
  /** The page after the last one. */
  bookEnd: BookEnd;
  /** A turn failed: the page turned to could not be shown. */
  onTurnFailed: (error: unknown) => void;
};

type CrossingNavigation = () => Promise<unknown> | void;

/** One cross-fade run: the newest jump waiting for it, and its completion. */
type Crossing = {
  pending: CrossingNavigation | null;
  settled: Promise<void>;
};

/** Where a turn leads (1 = on, -1 = back), asked of the book it is made in. */
type Turn = { direction: (view: FoliateView) => -1 | 1; askedAt: number };

/** The turns of one engine: whether one is being made, whether it is too early to, and the newest one asked for meanwhile. */
type TurnQueue = { running: boolean; held: boolean; next: Turn | null };

export type ReaderPagination = {
  /** True while a section cross-fade is in flight; the view renders hidden. */
  isCrossing: boolean;
  /** Run a navigation behind the cross-fade — for any jump far enough that a
   *  hard swap would read as a glitch rather than a move. Latest wins: a jump
   *  requested mid-crossing lands after it; the promise settles once the view
   *  is at rest. */
  crossTo: (navigate: () => Promise<unknown> | void) => Promise<void>;
  /** A drag or a wheel's travel, for the push past a section's edge. */
  handleWheelCrossing: (deltaY: number, threshold?: number) => void;
  handleWheelCrossingRef: RefObject<(deltaY: number, threshold?: number) => void>;
  dismissShellOnScrollDistance: (deltaY: number) => void;
  dismissShellOnScrollDistanceRef: RefObject<(deltaY: number) => void>;
  /** Turn on (1) or back (-1), in reading order. */
  turn: (direction: -1 | 1) => void;
  /** Turn towards a side of the screen (1 = right), whichever way the book reads. */
  turnToward: (side: -1 | 1) => void;
  /** Zero the shell-dismissal travel (the shell opened, or the book changed). */
  resetShellScrollTravel: () => void;
  /** An engine is opening: the turns queued for the one before it are
   *  abandoned, and what is asked for from now on waits for `releaseTurns`. */
  holdTurns: () => void;
  /** The engine is at the place it was opened at: there is a page to turn
   *  from, and the newest turn that waited for it is made. */
  releaseTurns: () => void;
  /** Abandon the previous engine's crossing, and any jump queued behind it,
   *  when a new book is opened. */
  resetCrossing: () => void;
};

export function useReaderPagination({
  viewRef,
  readingModeRef,
  shellVisibleRef,
  onContentScrollRef,
  clearSelection,
  bookEnd,
  onTurnFailed,
}: Options): ReaderPagination {
  const [isCrossing, setIsCrossing] = useState(false);
  const overscrollRef = useRef(0);
  const overscrollResetTimerRef = useRef<number | null>(null);
  /** Which way this stream of travel brought the reader to where they are, 0 when it did not. */
  const arrivingRef = useRef<-1 | 0 | 1>(0);
  /** Signed wheel travel accumulated while the shell is open. */
  const shellScrollAccumRef = useRef(0);

  /** The crossing in flight, or null. See `runCrossing`. */
  const crossingRef = useRef<Crossing | null>(null);

  /**
   * Run a navigation behind a cross-fade: fade the current section out, move
   * while hidden, fade the destination back in, then settle briefly so one
   * wheel push advances a single section.
   *
   * Absolute jumps requested while this runs are not dropped: the newest one
   * is kept in `pending` and applied once the running navigation has settled —
   * still behind the fade when it arrives before the reveal, as a follow-up
   * crossing when it arrives during the settle. Superseded targets are
   * skipped, never replayed. A queued jump belongs to the engine it was aimed
   * at: if the view was replaced (another book, a re-open) it is discarded.
   */
  const runCrossing = useCallback(
    (navigate: CrossingNavigation): Promise<void> => {
      const view = viewRef.current;
      if (!view) return Promise.resolve();
      const crossing: Crossing = { pending: null, settled: Promise.resolve() };
      crossingRef.current = crossing;
      const takePending = (): CrossingNavigation | null => {
        const next = crossing.pending;
        crossing.pending = null;
        return next && viewRef.current === view ? next : null;
      };
      crossing.settled = (async () => {
        const renderer = view.renderer;
        // Stop the old chapter's native momentum before its scroll bounds change.
        // Hiding the content with opacity alone leaves WebKit's scrolling layer live.
        const resumeScroll = renderer && "suspendScroll" in renderer ? renderer.suspendScroll() : undefined;
        // Reduced motion moves without the fade: hiding the page would only
        // add a blank frame between the two sections (a whole extra refresh
        // on an e-ink panel). The settle below still applies.
        const fade = !prefersReducedMotion();
        if (fade) setIsCrossing(true); // fade the current section out
        try {
          if (fade) await new Promise((resolve) => window.setTimeout(resolve, SECTION_CROSS_FADE_MS));
          for (let next: CrossingNavigation | null = navigate; next; next = takePending()) {
            try {
              await next();
            } catch {
              // At the first/last section, or a teardown race — fall through to
              // the next queued jump, or to the reveal.
            }
          }
        } finally {
          resumeScroll?.();
        }
        // The destination has rendered while hidden; reveal it on the next frame,
        // then settle briefly so one push advances a single section. A crossing
        // started for a replacement engine (see resetCrossing) owns the fade
        // from then on, so an abandoned run must not reveal under it.
        const ownsFade = () => crossingRef.current === crossing || crossingRef.current === null;
        window.requestAnimationFrame(() => {
          if (ownsFade()) setIsCrossing(false);
        });
        await new Promise((resolve) => window.setTimeout(resolve, SECTION_CROSS_COOLDOWN_MS));
        if (crossingRef.current === crossing) crossingRef.current = null;
        // A jump that arrived during the settle still lands, as its own crossing.
        const late = takePending();
        if (late) await runCrossing(late);
      })();
      return crossing.settled;
    },
    [viewRef],
  );

  /**
   * Jump behind the cross-fade — to an absolute target (a progress-bar scrub,
   * a fraction), where only the latest request matters. During a crossing the
   * request replaces any queued one and lands after the in-flight navigation;
   * the returned promise settles once the view has come to rest, including any
   * newer jump that superseded this one.
   */
  const crossTo = useCallback(
    (navigate: CrossingNavigation): Promise<void> => {
      const inFlight = crossingRef.current;
      if (!inFlight) return runCrossing(navigate);
      inFlight.pending = navigate;
      return inFlight.settled;
    },
    [runCrossing],
  );

  /**
   * The paginator animates a turn over ~300ms and silently drops any
   * navigation issued while one is in flight (its internal lock) — so a second
   * gesture or key press mid-animation would simply vanish. Run turns through
   * a one-slot queue instead: a request made mid-animation lands the moment
   * the current turn settles. The slot keeps only the NEWEST waiting turn —
   * a reversal replaces a stale queued turn rather than playing after it (no
   * bounce), and a held key's auto-repeat can't build a runaway backlog.
   *
   * Held while an engine is opening. It is there before it shows anything, and
   * a turn made in it then would be made from the book's first page, and take
   * the place of the navigation to where the reader was. The slot keeps such a
   * turn until that navigation is done.
   */
  const turnQueueRef = useRef<TurnQueue>({ running: false, held: false, next: null });

  /**
   * Cross into the section before or after, in scroll mode, where the swap
   * would otherwise be abrupt. At the book's own edge there is nothing to fade
   * to, and the engine reports the edge.
   *
   * Unlike `crossTo`, a step requested during a crossing is dropped: it is the
   * same push's leftover momentum, and replaying it would skip a whole section
   * the reader never saw.
   */
  const crossSection = useCallback(
    async (direction: -1 | 1): Promise<void> => {
      if (crossingRef.current || turnQueueRef.current.held) return;
      const step = () => (direction === 1 ? viewRef.current?.next() : viewRef.current?.prev());
      const atBookEdge = direction === 1 ? isAtEndOfBook(viewRef.current) : isAtStartOfBook(viewRef.current);
      if (atBookEdge) await step();
      else await runCrossing(step);
    },
    [runCrossing, viewRef],
  );

  /** Travel went by: the stream it is of ends once none has for a while. */
  const keepStream = useCallback(() => {
    if (overscrollResetTimerRef.current != null) window.clearTimeout(overscrollResetTimerRef.current);
    overscrollResetTimerRef.current = window.setTimeout(() => {
      overscrollRef.current = 0;
      arrivingRef.current = 0;
    }, OVERSCROLL_RESET_MS);
  }, []);

  /**
   * Shared wheel-crossing logic: checks scroll edges, accumulates overscroll,
   * and triggers a section cross once past the threshold. Used both by the
   * per-section iframe document listener and the viewport-level fallback for
   * events on the empty area outside the iframe.
   *
   * The book's last lines ask for a push of their own. The scroll that brings
   * them into view, crosses into a last chapter of a few lines, or comes back
   * to it from the page after, has often travel left when it gets there, and
   * must not take them away before they are read.
   */
  const handleWheelCrossing = useCallback(
    (deltaY: number, threshold: number = SECTION_CROSS_OVERSCROLL_PX) => {
      if (readingModeRef.current !== "scroll") return;
      const edges = getScrollEdges(viewRef.current);
      if (!edges) return;

      keepStream();
      const direction = deltaY > 0 ? 1 : -1;
      const pushing = direction === 1 ? edges.atBottom : edges.atTop;
      if (!pushing) {
        overscrollRef.current = 0;
        arrivingRef.current = direction;
        return;
      }
      if (arrivingRef.current === direction && isAtEndOfBook(viewRef.current)) return;

      overscrollRef.current += deltaY;
      if (Math.abs(overscrollRef.current) < threshold) return;
      overscrollRef.current = 0;
      arrivingRef.current = direction;
      crossSection(direction).catch(onTurnFailed);
    },
    [crossSection, keepStream, onTurnFailed, readingModeRef, viewRef],
  );
  const handleWheelCrossingRef = useRef(handleWheelCrossing);
  useEffect(() => {
    handleWheelCrossingRef.current = handleWheelCrossing;
  }, [handleWheelCrossing]);

  /**
   * Scroll-mode shell dismissal: accumulate the wheel's signed travel while the
   * shell is open and dismiss once a deliberate scroll crosses the threshold.
   * Signing the sum means jitter (down-then-up) cancels rather than racking up a
   * false distance — only sustained movement in one direction dismisses.
   */
  const dismissShellOnScrollDistance = useCallback(
    (deltaY: number) => {
      if (!shellVisibleRef.current || readingModeRef.current !== "scroll") return;
      shellScrollAccumRef.current += deltaY;
      if (Math.abs(shellScrollAccumRef.current) >= SHELL_DISMISS_SCROLL_PX) {
        shellScrollAccumRef.current = 0;
        onContentScrollRef.current?.();
      }
    },
    [onContentScrollRef, readingModeRef, shellVisibleRef],
  );
  const dismissShellOnScrollDistanceRef = useRef(dismissShellOnScrollDistance);
  useEffect(() => {
    dismissShellOnScrollDistanceRef.current = dismissShellOnScrollDistance;
  }, [dismissShellOnScrollDistance]);

  /** One turn, from the page the reader is on now. */
  const turnNow = useCallback(
    async ({ direction: toward, askedAt }: Turn): Promise<void> => {
      const view = viewRef.current;
      if (!view) return;
      const direction = toward(view);
      if (bookEnd.isOpen()) {
        if (direction === 1) return;
        bookEnd.leave();
        // A wheel that turned back has arrived at the last lines, too.
        arrivingRef.current = -1;
        keepStream();
        return;
      }
      // At a section's edge in scroll mode the next chapter fades in; inside
      // one, a turn scrolls a viewport. Paginated modes flip the page.
      const edges = readingModeRef.current === "scroll" ? getScrollEdges(view) : null;
      if (direction === 1 ? edges?.atBottom : edges?.atTop) await crossSection(direction);
      else await (direction === 1 ? view.next(undefined, {}, askedAt) : view.prev(undefined, {}, askedAt));
    },
    [bookEnd, crossSection, keepStream, readingModeRef, viewRef],
  );

  /** Makes the turns of `queue`, one after the other, until none is waiting. */
  const runTurns = useCallback(
    async (queue: TurnQueue): Promise<void> => {
      if (queue.running || queue.held) return;
      queue.running = true;
      // A book switch abandons the queue; the new book starts a clean one.
      while (queue.next && turnQueueRef.current === queue) {
        const next = queue.next;
        queue.next = null;
        try {
          await turnNow(next);
        } catch (error) {
          if (turnQueueRef.current === queue) onTurnFailed(error);
        }
      }
      queue.running = false;
    },
    [onTurnFailed, turnNow],
  );

  const askTurn = useCallback(
    (direction: Turn["direction"]) => {
      const queue = turnQueueRef.current;
      if (!viewRef.current && !queue.held) return;
      clearSelection();
      // A turn scrolls a whole viewport in scroll mode, or crosses a section —
      // clearly past any distance threshold, so the shell goes at once.
      // Paginated turns are handled by the relocate position check.
      if (shellVisibleRef.current && readingModeRef.current === "scroll") onContentScrollRef.current?.();

      queue.next = { direction, askedAt: performance.now() };
      void runTurns(queue);
    },
    [clearSelection, onContentScrollRef, readingModeRef, runTurns, shellVisibleRef, viewRef],
  );

  const turn = useCallback((direction: -1 | 1) => askTurn(() => direction), [askTurn]);

  const turnToward = useCallback(
    (side: -1 | 1) => askTurn((view) => (view.book?.dir === "rtl" ? (side === 1 ? -1 : 1) : side)),
    [askTurn],
  );

  const resetShellScrollTravel = useCallback(() => {
    shellScrollAccumRef.current = 0;
  }, []);

  const resetCrossing = useCallback(() => {
    // The previous engine's crossing (and any jump queued for it) is not the
    // new book's: requests made from now on start their own crossing.
    crossingRef.current = null;
  }, []);

  const holdTurns = useCallback(() => {
    // A new queue: a turn of the previous engine that never settled (teardown
    // race) must not wedge the running flag against this one.
    turnQueueRef.current = { running: false, held: true, next: null };
  }, []);

  const releaseTurns = useCallback(() => {
    turnQueueRef.current.held = false;
    void runTurns(turnQueueRef.current);
  }, [runTurns]);

  // The decay timer is the only thing here that outlives a render.
  useEffect(
    () => () => {
      if (overscrollResetTimerRef.current != null) {
        window.clearTimeout(overscrollResetTimerRef.current);
      }
    },
    [],
  );

  return {
    isCrossing,
    crossTo,
    handleWheelCrossing,
    handleWheelCrossingRef,
    dismissShellOnScrollDistance,
    dismissShellOnScrollDistanceRef,
    turn,
    turnToward,
    resetShellScrollTravel,
    holdTurns,
    releaseTurns,
    resetCrossing,
  };
}
