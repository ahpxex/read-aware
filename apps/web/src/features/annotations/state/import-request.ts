import { atom } from "jotai";

/**
 * Whether the import from other reading apps was asked for outside the page:
 * on a phone it is in the header's More menu. The page opens it and puts this back.
 */
export const annotationImportRequestedAtom = atom(false);
