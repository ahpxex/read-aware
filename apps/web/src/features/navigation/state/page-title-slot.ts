import { atom } from "jotai";
import type { TopNav } from "@/state/ui";

/**
 * Where the header of a phone whose navigation is at the bottom leaves room
 * for the title of the page it stands over; null when it names no page. The
 * header owns the place, the page what stands in it (`PageTitle`).
 */
export const pageTitleSlotAtom = atom<{ page: TopNav; element: HTMLElement } | null>(null);
