import { atom } from "jotai";

/**
 * The message a search led to, until the conversation it is in shows it. The
 * search and the transcript are far apart in the tree, and the transcript may
 * not be there yet.
 */
export const foundMessageAtom = atom<string | null>(null);
