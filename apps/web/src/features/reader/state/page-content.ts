import { atom } from "jotai";
import type { ReaderPageLayout } from "@/features/settings";
import type { PageContentReport } from "../lib/page-content-controller";

type PageContentStatus = PageContentReport & {
  /** How the pages are laid out while something is wanted beside the text; null while nothing is. */
  layout: ReaderPageLayout | null;
};

export const NO_PAGE_CONTENT: PageContentStatus = { layout: null, failures: new Map(), nothingHere: new Set() };

/**
 * What the open book's page makes of the contents chosen for it. The reader's
 * engine writes it; the header's choice and the strips around the page read it.
 */
export const pageContentStatusAtom = atom(NO_PAGE_CONTENT);
