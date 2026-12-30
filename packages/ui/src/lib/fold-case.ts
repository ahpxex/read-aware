/**
 * Case folding for search boxes, as `foldCase` of `@read-aware/core` (which this
 * package does not depend on): the İ, I, ı and i of Turkish are one letter, so
 * "istanbul" finds "İstanbul" and "işlem" "İşlem".
 */
export function foldCase(text: string): string {
  return text.replace(/[Iİı]/g, "i").toLowerCase();
}
