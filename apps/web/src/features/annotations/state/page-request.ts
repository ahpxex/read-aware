import { atom } from "jotai";

/**
 * What was asked of the page from outside it: on a phone the import from other
 * reading apps and the export are in the header's More menu. The page does it
 * and puts this back.
 */
export const annotationsPageRequestAtom = atom<"import" | "export" | null>(null);
