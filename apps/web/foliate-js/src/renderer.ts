import type { Overlayer } from "./overlayer.js";

export type RelocateReason = "page" | "snap" | "scroll" | "anchor" | "navigation" | "selection";
export type RelocateDetail = {
  reason: RelocateReason | null;
  range: Range | null;
  index: number;
  fraction?: number;
  size?: number;
  context?: object;
  /**
   * READAWARE: a turn of the page that went on into the next section or
   * chapter, or back into the one before. It is shown by a navigation, and its
   * `reason` says so; for the reader it is a turn like any other.
   */
  turn?: boolean;
  /**
   * READAWARE: when the reader made the turn this reports (`performance.now()`).
   * It is reported once the page has arrived: after the slide, and after the
   * next section has been loaded. What the reader did meanwhile came later.
   * A host that lets turns wait for one another says when each was asked for
   * (`askedAt` of `next` and `prev`).
   */
  turnedAt?: number;
};
/** READAWARE: a page of the laid-out section, as a relocation to it would describe it. */
export type PagePlace = { index: number; range: Range; fraction: number; size: number };
/** READAWARE: where paginated text's pages are (see `Paginator.pageStage`). */
export type PageStage = { position: number; size: number; dir: -1 | 1; left: number; right: number };
/** READAWARE: a turn that found nothing beyond the book's first or last page. */
export type EdgeDetail = { dir: -1 | 1; context?: object };
export type Content = { doc: Document; index: number; overlayer?: Overlayer };
export type LoadDetail = { doc: Document; index: number; context?: object };
export type CreateOverlayerDetail = LoadDetail & { attach: (overlayer: Overlayer) => void };
/**
 * READAWARE: content of a section document entering the layout for the first
 * time: what its first layout holds (the body, or the part of a long section
 * laid out first), then each part joining it later. Dispatched synchronously
 * before that content is measured, so a listener may restyle it without
 * costing another layout.
 */
export type EnterLayoutDetail = { doc: Document; index: number; content: Element[] };

/** Host-only provenance for browser feedback. Contexts remain opaque to the
 * renderer; this is not exposed to books or plugins. */
export type NativeInputBridge = {
  context(event: Event): object;
  selectionChanged(doc: Document, context: object): void;
  focusDocument(doc: Document, context: object): void;
  /** Whether this selection change is one the host made and already handled, not the reader dragging. */
  ownsSelection?(doc: Document, event: Event): boolean;
};
