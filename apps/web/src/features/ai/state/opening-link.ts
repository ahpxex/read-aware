import { atom } from "jotai";

/**
 * The link of a reply the reader is asked about before the app is left for it
 * (`MarkdownLinkDialog`). Not the link's own: a reply that settles mounts
 * anew, and the question about a link clicked while it was written stays.
 */
export const openingLinkAtom = atom<string | null>(null);
