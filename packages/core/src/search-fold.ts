/**
 * Letter case is dropped the same way on every machine and in every language.
 * `toLocaleLowerCase()` follows the system: a Turkish one turns "INTRODUCTION"
 * into "ıntroductıon", which "introduction" then does not find. `toLowerCase()`
 * writes "İ" as two characters and keeps "ı" apart from "i", so "istanbul" does
 * not find "İstanbul", nor "ışık" "Işık". A search box is no place to be told
 * apart by a dot: all four letters are one here.
 *
 * The result is as long as `text`, so an index into one is an index into the other.
 */
export function foldCase(text: string): string {
  return text.replace(/[Iİı]/g, "i").toLowerCase();
}

/** `foldCase`, with full-width, ligature and decomposed forms as their plain letters. */
export function foldForSearch(text: string): string {
  return foldCase(text.normalize("NFKC"));
}

/** The quotation marks and apostrophes print curves, as they are typed. */
export function straightenQuotes(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

/**
 * `foldCase`, with quotation marks and apostrophes straight, and the sigma
 * that ends a Greek word as any other. Each character folds by itself and
 * keeps its length, so a text can be folded in pieces and an index into the
 * result is an index into `text`. What book text is searched by; the native
 * twin is `fold_printed` in crates/store/src/text_fold.rs.
 */
export function foldPrinted(text: string): string {
  return straightenQuotes(foldCase(text).replace(/ς/g, "σ"));
}
