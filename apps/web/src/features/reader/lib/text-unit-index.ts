/**
 * Host-side DOM mapping for plugin-defined text-unit reader modes.
 *
 * Builds an ordered list of DOM Ranges — one per unit — for a loaded section
 * document. Segmentation runs per block element (mirroring the block walk in
 * the vendored foliate-js `tts.js`): treating the whole document as one string
 * would fuse a heading into the first unit of the following block because
 * headings often lack terminal punctuation.
 *
 * The plugin receives only one block's plain text and returns offset spans.
 * This module keeps the Foliate document and live DOM Ranges inside the host.
 */

import { AppError } from "@read-aware/core";
import type { PluginReaderTextSegment, RegisteredReaderMode } from "@/features/plugins/lib/plugin-types";
import { normalizeReaderTextSegments } from "@/features/plugins/lib/reader-mode";
import { consumePluginResult } from "@/features/plugins/runtime/plugin-result";
import { readingBlocks, type ReadingPiece } from "./reading-blocks";

/** Opaque unit id declared by the active plugin mode. */
export type TextUnitId = string;

const SEGMENT_CONCURRENCY = 8;

/**
 * Map segment offsets back onto the block's text nodes as Ranges. A boundary
 * that falls on a line break — which no Range can address — moves inward to
 * the nearest text: a unit covers the text it names, never the break beside it.
 */
function segmentsToRanges(pieces: ReadingPiece[], segments: PluginReaderTextSegment[]): Range[] {
  // Cumulative start offset of each piece's text within the joined block string.
  const starts: number[] = [];
  let total = 0;
  for (const piece of pieces) {
    starts.push(total);
    total += piece.text.length;
  }

  // Segments arrive in ascending order, so a moving pointer suffices.
  let cursor = 0;
  const locate = (pos: number): number => {
    while (cursor + 1 < pieces.length && starts[cursor + 1] <= pos) cursor++;
    return cursor;
  };

  const doc = pieces.find((piece) => piece.node)?.node?.ownerDocument;
  if (!doc) return [];
  const ranges: Range[] = [];
  for (const { start, end } of segments) {
    if (end > total) continue;
    let first = locate(start);
    let startOffset = start - starts[first];
    // The end offset is exclusive, so it belongs to the piece containing end-1
    // (an end that falls exactly on a piece boundary maps to the previous
    // piece's full length, a valid Range end).
    let last = locate(end - 1);
    let endOffset = end - starts[last];
    while (first < last && !pieces[first].node) {
      first++;
      startOffset = 0;
    }
    while (last > first && !pieces[last].node) {
      last--;
      endOffset = pieces[last].text.length;
    }
    const from = pieces[first].node;
    const to = pieces[last].node;
    // Nothing but line breaks, or boundaries that met in the same text.
    if (!from || !to || (first === last && startOffset >= endOffset)) continue;
    const range = doc.createRange();
    range.setStart(from, startOffset);
    range.setEnd(to, endOffset);
    ranges.push(range);
  }
  return ranges;
}

/**
 * The text of a unit as it reads: `Range.toString()` joins text nodes and so
 * drops every `<br>` between them, running the words on either side together.
 */
export function textUnitText(range: Range): string {
  const root = range.commonAncestorContainer;
  if (root.nodeType !== Node.ELEMENT_NODE) return range.toString();
  const fragment = range.cloneContents();
  for (const br of Array.from(fragment.querySelectorAll("br"))) br.replaceWith("\n");
  return fragment.textContent ?? "";
}

/**
 * All reading units of a section document, in reading order, as live DOM
 * Ranges. The document's `lang` (set by the engine from book metadata) lets
 * the plugin pick an appropriate segmentation locale.
 */
export async function buildTextUnitRanges(
  doc: Document,
  unitId: TextUnitId,
  segmentText: RegisteredReaderMode["segmentText"],
  signal?: AbortSignal,
): Promise<Range[]> {
  if (signal?.aborted) throw signal.reason;
  const results: Range[][] = [];
  const language = doc.documentElement?.lang || undefined;
  const blocks = readingBlocks(doc).map((block) => block.pieces);
  let next = 0;
  let ordinal = 0;
  let failed = false;
  // Keep Worker round trips bounded and preserve document order even when
  // replies arrive out of order. A failure invalidates the whole section.
  const worker = async () => {
    while (!failed) {
      if (signal?.aborted) throw signal.reason;
      if (next >= blocks.length) return;
      const pieces = blocks[next++];
      const text = pieces.map((piece) => piece.text).join("");
      if (!text.trim()) continue;
      const index = ordinal++;
      try {
        await consumePluginResult(segmentText({ text, language, unitId }), (segmented) => {
          if (signal?.aborted) throw signal.reason;
          if (failed) return;
          results[index] = segmentsToRanges(pieces, normalizeReaderTextSegments(segmented, text.length));
        });
      } catch (error) {
        failed = true;
        if (signal?.aborted) throw signal.reason;
        throw new AppError("reader/segmentation-failed", "Reading mode could not segment the section", {
          cause: error,
        });
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: SEGMENT_CONCURRENCY }, worker));
    return results.flat();
  } finally {
    failed = true;
  }
}

/**
 * The unit to rest on for a given visible range: the first unit still
 * (at least partly) in view — i.e. whose end lies past the viewport start.
 * Falls back to the first unit with no viewport, and to the last when the
 * viewport sits past every unit. Returns -1 only for an empty list.
 */
/** The last unit that begins on the displayed page: where a backward step
 *  from a page the reader turned to should start. */
export function lastVisibleTextUnitIndex(units: Range[], visible: Range | null): number {
  if (!units.length) return -1;
  if (!visible) return units.length - 1;
  for (let i = units.length - 1; i >= 0; i--) {
    try {
      if (units[i].compareBoundaryPoints(Range.END_TO_START, visible) < 0) return i;
    } catch {
      return units.length - 1;
    }
  }
  return 0;
}

export function anchorTextUnitIndex(units: Range[], visible: Range | null): number {
  if (!units.length) return -1;
  if (!visible) return 0;
  for (let i = 0; i < units.length; i++) {
    try {
      if (visible.compareBoundaryPoints(Range.END_TO_START, units[i]) <= 0) return i;
    } catch {
      // Stale range from a torn-down section — anchor to the start.
      return 0;
    }
  }
  return units.length - 1;
}
