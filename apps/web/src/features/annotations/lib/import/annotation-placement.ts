/**
 * Which occurrence of a quoted passage an imported annotation is on. A
 * passage found once is placed there. One found more than once is placed
 * only when something the other app recorded singles one out: the document
 * it named, or — for apps that number their places — the passages around it
 * that were placed for certain. Anything else stays unplaced: a wrong place
 * is worse than none.
 */
import type { BookQuoteMatch, BookQuoteResult } from "@/features/library";
import type { ImportedAnnotation } from "./imported-annotations";

export type Placement =
  | { status: "placed"; match: BookQuoteMatch }
  | { status: "ambiguous" | "not-found" | "no-passage" };

const before = (a: BookQuoteMatch, b: BookQuoteMatch) =>
  a.sectionIndex < b.sectionIndex || (a.sectionIndex === b.sectionIndex && a.offset < b.offset);

const normalizeHref = (href: string) => {
  let path = href;
  try {
    path = decodeURIComponent(href);
  } catch {
    // A malformed escape is compared as written.
  }
  return path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
};

/** The section a hint names, when it names exactly one. */
export function hintedSection(
  section: ImportedAnnotation["section"],
  sectionIds: readonly string[],
): number | undefined {
  if (!section) return undefined;
  if (section.href) {
    const hint = normalizeHref(section.href);
    // Either side may carry more of the path (OEBPS/…) than the other.
    const hits = sectionIds.flatMap((id, index) => {
      const own = normalizeHref(id);
      return own && (own === hint || own.endsWith(`/${hint}`) || hint.endsWith(`/${own}`)) ? [index] : [];
    });
    if (hits.length === 1) return hits[0];
  }
  if (section.index !== undefined && Number.isInteger(section.index) && section.index >= 0)
    return section.index < sectionIds.length ? section.index : undefined;
  return undefined;
}

export function placeAnnotations(
  annotations: readonly ImportedAnnotation[],
  located: ReadonlyMap<ImportedAnnotation, BookQuoteResult>,
  sectionIds: readonly string[],
): Placement[] {
  const placements: Placement[] = annotations.map((annotation) => {
    const result = located.get(annotation);
    if (!annotation.quote || !result) return { status: "no-passage" };
    if (!result.matches.length) return { status: result.incomplete ? "ambiguous" : "not-found" };
    // Only a complete list of occurrences can show that one is the only one.
    if (result.incomplete) return { status: "ambiguous" };
    if (result.matches.length === 1) return { status: "placed", match: result.matches[0] };
    const section = hintedSection(annotation.section, sectionIds);
    const inSection = result.matches.filter((match) => match.sectionIndex === section);
    if (inSection.length === 1) return { status: "placed", match: inSection[0] };
    return { status: "ambiguous" };
  });
  // Bracket by the app's own numbering: between the nearest placed passages
  // it puts before and after this one. Each placement can bound another.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [i, annotation] of annotations.entries()) {
      const result = located.get(annotation);
      if (placements[i].status !== "ambiguous" || annotation.position === undefined || !result || result.incomplete)
        continue;
      let lower: BookQuoteMatch | undefined, upper: BookQuoteMatch | undefined;
      let lowerAt = -Infinity,
        upperAt = Infinity;
      for (const [j, other] of annotations.entries()) {
        const placement = placements[j];
        if (placement.status !== "placed" || other.position === undefined) continue;
        if (other.position < annotation.position && other.position > lowerAt) {
          lowerAt = other.position;
          lower = placement.match;
        } else if (other.position > annotation.position && other.position < upperAt) {
          upperAt = other.position;
          upper = placement.match;
        }
      }
      // With neither neighbour placed, nothing narrows the occurrences.
      if (!lower && !upper) continue;
      const between = result.matches.filter(
        (match) => (!lower || before(lower, match)) && (!upper || before(match, upper)),
      );
      if (between.length === 1) {
        placements[i] = { status: "placed", match: between[0] };
        changed = true;
      }
    }
  }
  return placements;
}
