/**
 * The tap on book content that shows or hides the reader controls (the
 * "shell").
 *
 * A pointer sequence inside a section document arms a tap only when it is a
 * quick, still, primary press that neither started over nor left a text
 * selection. The click that follows claims the arming — unless it landed on a
 * link or control, whose tap is its own — and then:
 *
 * - an open shell closes at once: the double-click guard below exists only
 *   to keep a word-selecting double-click from flashing the shell *open*;
 * - a reading gesture (tap-to-advance, a tap zone) may take the tap instead;
 * - a touch opens it at once: a finger selects by holding, never by a double
 *   tap, so waiting would only make the controls slow to appear;
 * - a mouse click opens it after a short guard, which a double-click (the
 *   section's `dblclick`, through `cancelDeferredOpen`) or a selection made
 *   meanwhile cancels.
 *
 * Extracted from FoliateReaderView, whose section listeners drive it; the
 * clock is injectable so the timing is testable.
 */

/** A press held longer than this is not a tap. */
export const SHELL_TAP_MAX_DURATION_MS = 220;
/** Travel on either axis past this makes the press a drag, not a tap. */
export const SHELL_TAP_MAX_MOVE_PX = 6;
/**
 * How long a mouse click waits before opening the shell, so the second click
 * of a word-selecting double-click — or the selection it leaves — can cancel
 * it instead of the shell flashing up mid-selection.
 */
export const SHELL_TOGGLE_DBLCLICK_GUARD_MS = 250;

const INTERACTIVE_TAGS = new Set(["a", "button", "input", "textarea", "select", "label", "summary"]);

/**
 * The element shape the walk below needs. The target comes from the section
 * iframe — a separate realm — so `instanceof Element` (this realm's
 * constructor) is always false for it; duck-type on `nodeType`/`localName`.
 * (`closest("a, …")` would not help either: book content is XHTML, where a
 * bare type selector does not match the namespaced anchor.)
 */
type DomLikeNode = {
  nodeType: number;
  localName?: string;
  parentElement?: DomLikeNode | null;
  getAttribute?: (name: string) => string | null;
};

/** Whether a tap landed on (or inside) a link or control of the book. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  let node = target as DomLikeNode | null;
  while (node && node.nodeType === 1) {
    if (INTERACTIVE_TAGS.has(node.localName?.toLowerCase() ?? "")) return true;
    const role = node.getAttribute?.("role");
    if (role === "link" || role === "button") return true;
    node = node.parentElement ?? null;
  }
  return false;
}

export type ShellTapClock = {
  now(): number;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
};

const windowClock: ShellTapClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

export type ShellTapPress = {
  /** `isPrimary` with the main button. */
  primary: boolean;
  /** From pointerdown: the click a touch synthesizes reports a mouse. */
  pointerType: string;
  x: number;
  y: number;
  /** The reader held a selection when the press began (the press clears it). */
  withSelection: boolean;
};

export type ShellTapClick = {
  target: EventTarget | null;
  shellVisible: boolean;
  /** Show or hide the shell. */
  toggle: () => void;
  /** A reading gesture takes a tap that would open the shell (tap-to-advance,
   *  a page-turn tap zone); true when it did. */
  takeOpen: () => boolean;
  /** Whether a selection exists when a deferred open fires. */
  selectionLive: () => boolean;
};

export type ShellTap = {
  pointerDown(press: ShellTapPress): void;
  pointerMove(x: number, y: number): void;
  pointerCancel(): void;
  /**
   * The press ended. `selectionMade`: it left a text selection, which owns the
   * press. `selectionHeld`: the reader still holds a selection.
   */
  pointerUp(release: { selectionMade: boolean; selectionHeld: boolean }): void;
  /** Disarm the tap the next click would claim. */
  disarm(): void;
  /** Cancel a mouse click's deferred open (a double-click, or a click that
   *  something else took). */
  cancelDeferredOpen(): void;
  /** Route a click on book content. */
  click(click: ShellTapClick): void;
};

type Intent = {
  eligible: boolean;
  pointerType: string;
  startedAt: number;
  startedWithSelection: boolean;
  startX: number;
  startY: number;
};

export function createShellTap(clock: ShellTapClock = windowClock): ShellTap {
  let intent: Intent | null = null;
  let armed = false;
  // The pointer behind the armed tap.
  let pointerType = "mouse";
  let deferredOpen: number | null = null;

  const disarm = () => {
    armed = false;
  };
  const cancelDeferredOpen = () => {
    if (deferredOpen == null) return;
    clock.clearTimeout(deferredOpen);
    deferredOpen = null;
  };

  return {
    pointerDown(press) {
      disarm();
      intent = {
        eligible: press.primary,
        pointerType: press.pointerType,
        startedAt: clock.now(),
        startedWithSelection: press.withSelection,
        startX: press.x,
        startY: press.y,
      };
    },
    pointerMove(x, y) {
      if (!intent?.eligible) return;
      if (Math.abs(x - intent.startX) > SHELL_TAP_MAX_MOVE_PX || Math.abs(y - intent.startY) > SHELL_TAP_MAX_MOVE_PX) {
        intent.eligible = false;
      }
    },
    pointerCancel() {
      intent = null;
      disarm();
    },
    pointerUp({ selectionMade, selectionHeld }) {
      const ended = intent;
      intent = null;
      if (selectionMade || !ended?.eligible) {
        disarm();
        return;
      }
      const quick = clock.now() - ended.startedAt <= SHELL_TAP_MAX_DURATION_MS;
      armed = quick && !ended.startedWithSelection && !selectionHeld;
      pointerType = ended.pointerType;
    },
    disarm,
    cancelDeferredOpen,
    click({ target, shellVisible, toggle, takeOpen, selectionLive }) {
      if (!armed) return;
      armed = false;
      if (isInteractiveTarget(target)) return;
      cancelDeferredOpen();
      if (shellVisible) {
        toggle();
        return;
      }
      if (takeOpen()) return;
      if (pointerType === "touch") {
        toggle();
        return;
      }
      deferredOpen = clock.setTimeout(() => {
        deferredOpen = null;
        if (selectionLive()) return;
        toggle();
      }, SHELL_TOGGLE_DBLCLICK_GUARD_MS);
    },
  };
}
