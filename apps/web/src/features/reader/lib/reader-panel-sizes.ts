import { atom } from "jotai";
import { stampEventCause, causalActor, type DomainActor } from "../../../platform/domain-actor";
import {
  assertReaderPanelWidth,
  MIN_READER_PANEL_WIDTH,
  MAX_READER_PANEL_WIDTH,
  type ReaderPanelSizes,
  type ResizableReaderPanel,
} from "@read-aware/core";

/**
 * Drag-adjustable widths (px) for the reader's side panels. Persisted globally
 * (a layout preference, not per-book like open/close state) so a chosen width
 * carries across books and sessions.
 */

import { afterLocalKVWrites, localKV, onLocalKVChange } from "../../../platform/local-store";

const STORAGE_KEY = "read-aware-reader-panel-sizes";

export const MIN_PANEL_WIDTH = MIN_READER_PANEL_WIDTH;
export const MAX_PANEL_WIDTH = MAX_READER_PANEL_WIDTH;

export type { ReaderPanelSizes } from "@read-aware/core";

const DEFAULT_SIZES: ReaderPanelSizes = { toc: 288, chat: 352 };

export function clampPanelWidth(px: number): number {
  return Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, Math.round(px)));
}

export function readReaderPanelSizes(origin?: DomainActor, raw?: string | null): ReaderPanelSizes {
  return stampEventCause(parseReaderPanelSizes(raw), origin);
}
function parseReaderPanelSizes(raw?: string | null): ReaderPanelSizes {
  try {
    if (raw === undefined) raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SIZES };
    const parsed = JSON.parse(raw) as Partial<ReaderPanelSizes>;
    return {
      toc: Number.isFinite(parsed.toc) ? clampPanelWidth(parsed.toc!) : DEFAULT_SIZES.toc,
      chat: Number.isFinite(parsed.chat) ? clampPanelWidth(parsed.chat!) : DEFAULT_SIZES.chat,
    };
  } catch {
    // Malformed legacy preferences use the existing defaults.
    return { ...DEFAULT_SIZES };
  }
}

export function updateReaderPanelWidth(
  panel: ResizableReaderPanel,
  width: number,
  signal?: AbortSignal,
  origin: DomainActor = "user",
): Promise<void> {
  assertReaderPanelWidth(panel, width);
  origin = causalActor(origin);
  return afterLocalKVWrites(async () => {
    signal?.throwIfAborted();
    await localKV.setItemAsync(STORAGE_KEY, JSON.stringify({ ...readReaderPanelSizes(), [panel]: width }), origin);
    signal?.throwIfAborted();
  });
}

function followStoredSizes(set: (sizes: ReaderPanelSizes) => void): () => void {
  set(readReaderPanelSizes());
  return onLocalKVChange((key, value, origin) => {
    if (key === STORAGE_KEY) set(readReaderPanelSizes(origin, value));
  });
}

/** Live panel widths. Seeded from storage; the resize handles persist on release. */
export const readerPanelSizesAtom = atom<ReaderPanelSizes>(readReaderPanelSizes());
readerPanelSizesAtom.onMount = followStoredSizes;

/** The stored widths alone: what a resize handle commits on release, or an
 * agent or plugin sets — never a drag in progress. The page's reserved room
 * follows these, so dragging a dock reflows the book once, when it ends. */
export const committedReaderPanelSizesAtom = atom<ReaderPanelSizes>(readReaderPanelSizes());
committedReaderPanelSizesAtom.onMount = followStoredSizes;
