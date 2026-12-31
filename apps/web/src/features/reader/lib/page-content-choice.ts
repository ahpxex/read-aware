/**
 * Which page contents are on in which book, and where each of them stands.
 * Kept on this device per book, like the reader's panels: a translation wanted
 * for one book says nothing about the next. The place last used is what the
 * same content is offered in first in another book.
 */
import { AppError } from "@read-aware/core";
import type { PluginPagePlacement, RegisteredPageContent } from "@/features/plugins";
import type { ReaderSide } from "@/features/settings";
import { afterLocalKVWrites, localKV, onLocalKVChange } from "@/platform/local-store";
import { causalActor, type DomainActor } from "@/platform/domain-actor";

const STORAGE_KEY = "read-aware-page-contents";
const PLACEMENTS: readonly string[] = ["below", "beside", "margin", "above"] satisfies PluginPagePlacement[];

type Placements = Record<string, PluginPagePlacement>;
type Store = { books: Record<string, Placements>; last: Placements };
/** What the choice needs to know of a content. */
type Choosable = Pick<RegisteredPageContent, "key" | "placements">;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const placements = (value: unknown): Placements =>
  Object.fromEntries(
    Object.entries(record(value)).filter((entry): entry is [string, PluginPagePlacement] =>
      PLACEMENTS.includes(entry[1] as string),
    ),
  );

function readStore(raw: string | null): Store {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = record(JSON.parse(raw ?? "{}"));
  } catch {
    // Unreadable choices are no choices: every content starts out off.
  }
  return {
    books: Object.fromEntries(Object.entries(record(parsed.books)).map(([id, value]) => [id, placements(value)])),
    last: placements(parsed.last),
  };
}

export const pageContentChoiceStore = {
  getSnapshot: (): string | null => localKV.getItem(STORAGE_KEY),
  subscribe: (listener: () => void): (() => void) =>
    onLocalKVChange((key) => {
      if (key === STORAGE_KEY) listener();
    }),
};

/** Only one content can stand beside the text. */
export const sideOf = (placement: PluginPagePlacement | null | undefined): ReaderSide | null =>
  placement === "beside" || placement === "margin" ? placement : null;

/** Where each content stands in this book; one that is off, or cannot stand there any more, is absent. */
export function pageContentPlacements(
  bookId: string,
  contents: readonly Choosable[],
  raw = pageContentChoiceStore.getSnapshot(),
): Map<string, PluginPagePlacement> {
  const chosen = readStore(raw).books[bookId] ?? {};
  const shown = new Map<string, PluginPagePlacement>();
  for (const { key, placements: supported } of contents) {
    const placement = chosen[key];
    if (placement && supported.includes(placement)) shown.set(key, placement);
  }
  return shown;
}

/** The placement to turn a content on in: the one it last had, in whichever book. */
export function preferredPlacement(content: Choosable, raw = pageContentChoiceStore.getSnapshot()) {
  const last = readStore(raw).last[content.key];
  return last && content.placements.includes(last) ? last : content.placements[0]!;
}

/** Put a content somewhere on this book's pages, or take it off them (null). */
export function choosePageContent(
  bookId: string,
  contents: readonly Choosable[],
  key: string,
  placement: PluginPagePlacement | null,
  origin: DomainActor = "user",
): Promise<void> {
  const actor = causalActor(origin);
  return afterLocalKVWrites(() => {
    if (!bookId) throw new AppError("reader/invalid-target", "Page content belongs to a book");
    const store = readStore(pageContentChoiceStore.getSnapshot());
    const chosen = { ...store.books[bookId] };
    if (placement) {
      chosen[key] = placement;
      store.last[key] = placement;
      if (sideOf(placement))
        for (const other of contents) {
          if (other.key === key || !sideOf(chosen[other.key])) continue;
          if (other.placements.includes("below")) chosen[other.key] = "below";
          else delete chosen[other.key];
        }
    } else delete chosen[key];
    if (Object.keys(chosen).length) store.books[bookId] = chosen;
    else delete store.books[bookId];
    return localKV.setItemAsync(STORAGE_KEY, JSON.stringify(store), actor);
  });
}
