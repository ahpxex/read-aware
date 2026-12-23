import type { ShelfSection } from "@/features/library/lib/library-types";

/**
 * Which part of a long shelf is rendered. Every card of a layout has the same
 * height, so the place of each row follows from a few measured numbers and the
 * cards out of view need not exist.
 */

/** A shelf up to this many entries is rendered whole. */
export const WHOLE_SHELF_LIMIT = 200;

export type ShelfMetrics = {
  /** Cards side by side: the grid's columns, or 1 in the list. */
  columns: number;
  /** From the top of one row to the top of the next. */
  pitch: number;
  /** The space between two rows, which the last row of a section does not have. */
  rowGap: number;
  /** From a labelled section's top to its first row. */
  header: number;
  sectionGap: number;
};

export type SectionPlace = { top: number; header: number; rows: number };
export type ShelfPlaces = { sections: SectionPlace[]; height: number };

/** Where every section lies, from the top of the shelf. */
export function placeSections(
  sections: readonly Pick<ShelfSection, "label" | "entries">[],
  metrics: ShelfMetrics,
): ShelfPlaces {
  let top = 0;
  const places = sections.map((section, index) => {
    if (index > 0) top += metrics.sectionGap;
    const place: SectionPlace = {
      top,
      header: section.label ? metrics.header : 0,
      rows: Math.ceil(section.entries.length / metrics.columns),
    };
    top += place.header + Math.max(0, place.rows * metrics.pitch - metrics.rowGap);
    return place;
  });
  return { sections: places, height: top };
}

export type SectionWindow = {
  /** The section's index on the shelf. */
  section: number;
  top: number;
  /** The entries to render, and how far below the section's first row they start. */
  start: number;
  end: number;
  offset: number;
};

/** The sections and entries that lie between two heights of the shelf. */
export function windowSections(
  sections: readonly Pick<ShelfSection, "entries">[],
  { sections: places }: ShelfPlaces,
  metrics: ShelfMetrics,
  range: { from: number; to: number },
): SectionWindow[] {
  const windows: SectionWindow[] = [];
  // The first section reaching below the range's start: sections are in order.
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const next = places[middle + 1]?.top ?? Number.POSITIVE_INFINITY;
    if (next <= range.from) low = middle + 1;
    else high = middle;
  }
  for (let section = low; section < places.length; section += 1) {
    const place = places[section]!;
    if (place.top > range.to) break;
    const firstRowTop = place.top + place.header;
    const clampRow = (row: number) => Math.min(place.rows, Math.max(0, row));
    const firstRow = clampRow(Math.floor((range.from - firstRowTop) / metrics.pitch));
    const lastRow = clampRow(Math.ceil((range.to - firstRowTop) / metrics.pitch));
    windows.push({
      section,
      top: place.top,
      start: firstRow * metrics.columns,
      end: Math.min(sections[section]!.entries.length, Math.max(firstRow, lastRow) * metrics.columns),
      offset: firstRow * metrics.pitch,
    });
  }
  return windows;
}
