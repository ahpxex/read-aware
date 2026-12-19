import type { EventOrigin } from "./entities";
import type { BookTextRange } from "./book-range";

/** Serializable reading state shared by the host, plugins and the product Agent. */
export type ReadingTextQuote = { exact: string; prefix?: string; suffix?: string };

export type ReadingLocation = {
  bookId: string;
  /** Source hash when available; otherwise a session-scoped content revision. */
  contentVersion: string;
  cfi?: string;
  /** The contents entry the reader has reached: the last one that begins on the page. */
  href?: string;
  /**
   * The contents entry the location itself begins in. It differs from `href`
   * when a section starts further down the page; a mark at the location (a
   * bookmark) belongs to this one, which a later reflow cannot change.
   */
  startHref?: string;
  fraction?: number;
  /** Resolve against the rendered text layer, e.g. an unrendered PDF search hit. */
  textQuote?: ReadingTextQuote;
};

export type ReadingTarget = {
  bookId?: string;
  contentVersion?: string;
  cfi?: string;
  href?: string;
  fraction?: number;
  textQuote?: ReadingTextQuote;
  /** Zero-based source reading-order index, not TOC/chapter numbering or a printed page label. Requires contentVersion. */
  sectionIndex?: number;
};

/** Chapter steps follow flattened TOC targets (including subsections); section
 * steps follow linear source sections. Neither interprets printed chapter numbers. */
export type ReadingStep =
  | "next"
  | "previous"
  | "next-section"
  | "previous-section"
  | "next-chapter"
  | "previous-chapter"
  | "start"
  | "end";

/** Optional execution preconditions, not a replacement for actor authorization. */
export type ReadingSessionGuard = {
  bookId?: string;
  sessionId?: string;
};

export type ReadingVisibleTextState = {
  status: "available" | "empty" | "unavailable";
  source: "range" | "pdf-text-layer" | null;
  truncated: boolean;
  reason?: "not-ready" | "not-visible" | "unsupported" | "scan-limit" | "read-failed" | "withheld";
};

export type ReadingDemandSnapshot = {
  active: boolean;
  lastActivityAt: number | null;
  idleAt: number | null;
  reason: "render" | "relocate" | null;
};

export type ReadingSessionChange = {
  /** Actor of this publication. Unattributed renderer/lifecycle feedback is system,
   * not inferred human input or the actor of a concurrent pending command. */
  origin: EventOrigin;
  reason:
    | "initial"
    | "open"
    | "ready"
    | "detach"
    | "error"
    | "close"
    | "relocate"
    | "navigate"
    | "back"
    | "forward"
    | "step"
    | "reload"
    | "mode-step"
    | "mode-return"
    | "selection"
    | "controls"
    | "mode"
    | "playback"
    | "reader-demand";
};

export type ReadingSessionSnapshot = {
  /** Reading 2.20: last publication, not a replayable event stream. Slow observers
   * may skip revisions; sessionId remains the generation/retirement identity. */
  change?: ReadingSessionChange;
  /** Reading 2.19: process-local render/relocation demand, not human presence or a durable event log. */
  readerDemand?: ReadingDemandSnapshot;
  revision: number;
  sessionId: string | null;
  bookId: string | null;
  status: "idle" | "loading" | "ready" | "error";
  location: ReadingLocation | null;
  visibleText: string;
  /** Reading 2.17: distinguishes a rendered empty viewport from unavailable text.
   * PDF includes text runs intersecting the reader viewport, not OCR or occlusion detection. */
  visibleTextState?: ReadingVisibleTextState;
  /** Captured from the current reader, never reconstructed from an old annotation. */
  selection: ReadingSelectionSnapshot | null;
  errorCode?: string;
  history: { canGoBack: boolean; canGoForward: boolean };
  playback: ReadingPlaybackSnapshot;
  mode: ReadingModeSnapshot;
  /** Last committed reader-chrome visibility, or null without an attached UI. */
  controls: ReadingControlsSnapshot | null;
  /** Current layout only; null without a ready, reporting renderer. */
  pagination: ReadingPaginationSnapshot | null;
  /** Reading 2.16: source token captured by the ready renderer; absent/null for
   * unavailable or non-reporting engines. Compare with library.getContentState. */
  sourceRevision?: string | null;
};

export type ReadingPaginationSnapshot = {
  layout: "reflowable" | "fixed";
  flow: "paginated" | "scrolled";
  /** Zero-based original source section, including non-linear sections. */
  section: { index: number; count: number };
  /** Zero-based viewport/spread in the CURRENT reflowable section, excluding
   * engine padding. Not columns, printed page labels or a whole-book total.
   * Null for fixed layout, continuous scroll or unavailable/transient geometry.
   * Changes with window/font/layout; never use as a persistent reading target. */
  screen: { index: number; count: number } | null;
};

export type ReadingSelectionSnapshot = {
  id: string;
  /** UTF-16 bounded preview; textLength describes the complete normalized selection. */
  text: string;
  textLength: number;
  range: BookTextRange | null;
  /** A selection can be copied even when its source cannot issue a readable range. */
  rangeUnavailableReason?: "unsupported" | "too-large" | "unavailable";
};

export type ReadingSelectionReceipt = {
  status: "completed";
  sessionId: string;
  selection: ReadingSelectionSnapshot | null;
};

export type ReadingControlsSnapshot = { visible: boolean };
export type ReadingControlsReceipt = { status: "completed"; sessionId: string; controls: ReadingControlsSnapshot };

/** A versioned address independent of the currently visible section. */
export type ReadingModePosition = {
  location: ReadingLocation & { cfi: string };
  modeKey: string;
  unitId: string;
};

/** A registered text-unit mode. No passage text or executable provider is exposed. */
export type ReadingModeDescriptor = {
  key: string;
  label: string;
  units: { id: string; label: string }[];
  defaultUnitId: string;
};

export type ReadingModeSnapshot = {
  /** Ready means the current section is indexed; it is not a navigation receipt. */
  status: "unavailable" | "inactive" | "preparing" | "ready" | "empty" | "error";
  unavailableReason: "no-session" | "unsupported-format" | "no-provider" | null;
  requestedActive: boolean;
  /** Registered choices for this reader; selected modeKey may be temporarily absent. */
  availableModes: ReadingModeDescriptor[];
  modeKey: string | null;
  label: string | null;
  unitId: string | null;
  units: { id: string; label: string }[];
  /** Zero-based position in the indexed section, not the whole book. */
  progress: { ordinal: number; total: number } | null;
  cfiRange: string | null;
  /** The resting unit remains addressable when ordinary navigation leaves its section. */
  position: ReadingModePosition | null;
  errorCode?: string;
};

export type ReadingModeConfiguration = {
  active: boolean;
  /** Execution precondition; does not select a provider. */
  modeKey?: string;
  /** Select a registered provider, atomically with active/unitId. */
  selectModeKey?: string;
  unitId?: string;
};
export type ReadingModeReceipt = { status: "completed"; sessionId: string; mode: ReadingModeSnapshot };
export type ReadingModeStepOutcome = "moved" | "start-of-book" | "end-of-book";
export type ReadingModeStepReceipt = ReadingModeReceipt & { outcome: ReadingModeStepOutcome };

/** Text is deliberately omitted: playback control grants no additional reading access. */
export type ReadingPlaybackSnapshot = {
  status: "unavailable" | "stopped" | "preparing" | "playing" | "advancing" | "error";
  unavailableReason: "no-session" | "mode-inactive" | "no-voice" | "no-unit" | null;
  backend: "plugin" | "system" | null;
  fallback: boolean;
  owner: EventOrigin | null;
  cfiRange: string | null;
  errorCode?: string;
};

export type ReadingPlaybackReceipt = {
  status: "completed";
  sessionId: string;
  playback: ReadingPlaybackSnapshot;
};

export type ReadingNavigationReceipt = {
  status: "completed";
  sessionId: string;
  location: ReadingLocation;
};
