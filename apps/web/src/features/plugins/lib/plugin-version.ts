/**
 * Plugin release versions as the marketplace and the installed manifests
 * write them ("1.2.0"), compared numerically per segment.
 */

/** "1.2.0" > "1.1.9" — numeric per segment, missing segments are zero. */
export function versionNewer(candidate: string, current: string): boolean {
  const a = candidate.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = current.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) return delta > 0;
  }
  return false;
}
