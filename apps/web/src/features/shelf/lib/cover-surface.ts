/**
 * Monochrome, paper-toned surfaces (editorial restraint: stone palette only,
 * no gradients or color). A deterministic pick keyed on the title gives each
 * cover-less book a stable, recognizable tone — the point of a cover — without
 * a random network image (which is also blocked by the desktop CSP).
 */
const SURFACES = [
  // Meta text reads at 4.5:1 or more on its surface (stone-500 on stone-100 is 4.4).
  { bg: "bg-stone-100", title: "text-stone-800", meta: "text-stone-600", rule: "bg-stone-300" },
  { bg: "bg-stone-200", title: "text-stone-800", meta: "text-stone-600", rule: "bg-stone-400" },
  { bg: "bg-stone-50", title: "text-stone-700", meta: "text-stone-500", rule: "bg-stone-300" },
  { bg: "bg-stone-300", title: "text-stone-900", meta: "text-stone-600", rule: "bg-stone-400" },
  { bg: "bg-stone-700", title: "text-stone-50", meta: "text-stone-300", rule: "bg-stone-500" },
  { bg: "bg-stone-800", title: "text-stone-100", meta: "text-stone-400", rule: "bg-stone-600" },
] as const;

/** Stable djb2 hash so a given title always maps to the same surface. */
export function coverSurface(title: string) {
  const seed = title || "Untitled";
  let hash = 5381;
  for (let index = 0; index < seed.length; index += 1) {
    hash = ((hash << 5) + hash + seed.charCodeAt(index)) >>> 0;
  }
  return SURFACES[hash % SURFACES.length];
}
