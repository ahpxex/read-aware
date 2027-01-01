/**
 * What a page that shows books is looking at: how it is laid out, grouped and
 * ordered, the collection it has open, what it is narrowed to and the books
 * selected on it. The library's own page keeps the view it always had; any
 * other page made of the shelf's parts has all of this for itself.
 */
import { atom, type PrimitiveAtom, type WritableAtom } from "jotai";
import type { DomainActor } from "@/platform/domain-actor";
import { localKV } from "@/platform/local-store";
import { DEFAULT_SHELF_VIEW, readShelfView, type ShelfView } from "../lib/shelf-view";
import {
  activeCollectionAtom,
  shelfSelectionAtom,
  shelfViewAtom,
  workspaceValue,
  type ShelfSelection,
  type TopNav,
} from "@/state/ui";

/** Only books in these groups, by grouping: in one of the groups named, and so for every grouping named. */
export type ShelfFilter = Readonly<Record<string, readonly string[]>>;

/** One group of the shelf's grouping shown alone. It belongs to where it was chosen. */
export type ShelfNarrowing = { level: string; section: string };

type Scoped<T> = WritableAtom<T, [update: T | ((previous: T) => T), origin?: DomainActor], void>;

export type ShelfScope = {
  view: WritableAtom<ShelfView, [next: ShelfView], void>;
  collection: Scoped<string | null>;
  selection: Scoped<ShelfSelection>;
  filter: PrimitiveAtom<ShelfFilter>;
  narrowing: PrimitiveAtom<ShelfNarrowing | null>;
};

const NO_FILTER: ShelfFilter = {};

/** A page of a plugin keeps its view under a name of its own, for as long as the library keeps its. */
const viewKey = (page: TopNav) => `read-aware-shelf-view:${page}`;

function pageView(page: TopNav): ShelfScope["view"] {
  const held = atom<ShelfView | null>(null);
  return atom(
    (get) => get(held) ?? readShelfView(viewKey(page)) ?? DEFAULT_SHELF_VIEW,
    (_get, set, next: ShelfView) => {
      set(held, next);
      localKV.setItem(viewKey(page), JSON.stringify(next));
    },
  );
}

const scopes = new Map<TopNav, ShelfScope>([
  [
    "shelf",
    {
      view: shelfViewAtom,
      collection: activeCollectionAtom,
      selection: shelfSelectionAtom,
      filter: atom(NO_FILTER),
      narrowing: atom<ShelfNarrowing | null>(null),
    },
  ],
]);

export function shelfScope(page: TopNav): ShelfScope {
  let scope = scopes.get(page);
  if (!scope) {
    scope = {
      view: pageView(page),
      collection: workspaceValue<string | null>(null).value,
      selection: workspaceValue<ShelfSelection>({ active: false, ids: [] }).value,
      filter: atom(NO_FILTER),
      narrowing: atom<ShelfNarrowing | null>(null),
    };
    scopes.set(page, scope);
  }
  return scope;
}

/** The pages that show the shelf's books now, so that the header offers what belongs to them. */
export const shelfPagesAtom = atom<ReadonlySet<TopNav>>(new Set<TopNav>(["shelf"]));
