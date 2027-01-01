/**
 * The blocks of plugins at a place on one of the app's own pages
 * (`ctx.contributions.blocks`): those the reader has stand here, under each
 * other, each under its name. A plugin with nothing to say here leaves no trace,
 * its name included.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { Eyebrow } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { contributionText } from "@/i18n/plugin-text";
import { usePage } from "@/state/page";
import { useSettledHeight } from "../hooks/useSettledHeight";
import type { ContributionKey, PluginBlockPlace, RegisteredBlock } from "../lib/plugin-types";
import { pluginsReadyAtom } from "../state/installed-plugins";
import { blockPlaces } from "../state/block-places";
import { PluginBlockView } from "./PluginBlockView";

type PluginPlaceProps = {
  place: PluginBlockPlace;
  /** The book the page is about. */
  bookId?: string;
  /** Room around the blocks belongs here, as padding: where none stands there is none either. */
  className?: string;
};

/** Pages as wide as the window: blocks stand side by side there, none wider than reads well. */
const WIDE: ReadonlySet<PluginBlockPlace> = new Set(["shelf.wall:above", "stats:above"]);

/** The blocks the reader has stand at a place of this page. */
export function useBlocksAt(place: PluginBlockPlace): readonly RegisteredBlock[] {
  const placed = useAtomValue(blockPlaces(usePage()).placed);
  return useMemo(() => placed.flatMap(({ block, places }) => (places.includes(place) ? [block] : [])), [placed, place]);
}

/** What each block has said so far: whether there is something to show. */
export function useBlockAnswers() {
  const [answers, setAnswers] = useState<ReadonlyMap<ContributionKey, boolean>>(() => new Map());
  const answer = useCallback((key: ContributionKey, shows: boolean | null) => {
    setAnswers((known) => {
      if (shows === null ? !known.has(key) : known.get(key) === shows) return known;
      const next = new Map(known);
      if (shows === null) next.delete(key);
      else next.set(key, shows);
      return next;
    });
  }, []);
  return { answers, answer };
}

export const BlockHeading = ({ block }: { block: RegisteredBlock }) => (
  <Eyebrow as="h2" className="min-w-0 truncate">
    {contributionText(block.title)}
  </Eyebrow>
);

export function PluginPlace({ place, bookId, className }: PluginPlaceProps) {
  const page = usePage();
  const blocks = useBlocksAt(place);
  const ready = useAtomValue(pluginsReadyAtom);
  const { answers, answer } = useBlockAnswers();
  const root = useRef<HTMLDivElement>(null);
  const settled = ready && blocks.every(({ key }) => answers.has(key));
  const kept = useSettledHeight(page.startsWith("plugin:") ? `${page} ${place}` : place, root, settled);
  // A page about a book is of another book each time: what stood there last says nothing of this one.
  const room = bookId ? 0 : kept;
  if (!blocks.length && !room) return null;
  const wide = WIDE.has(place);
  return (
    <div
      ref={root}
      className={cn(
        "flex gap-x-12 gap-y-7",
        wide ? "flex-wrap items-start" : "flex-col",
        !room && "empty:hidden",
        className,
      )}
      style={room ? { minHeight: room } : undefined}
    >
      {blocks.map((block) => (
        <PluginBlockView
          key={`${block.key} ${bookId ?? ""}`}
          block={block}
          place={place}
          bookId={bookId}
          heading={<BlockHeading block={block} />}
          className={wide ? "min-w-0 max-w-sm flex-[1_1_16rem]" : "min-w-0"}
          onShown={(view) => answer(block.key, view !== null)}
          onGone={() => answer(block.key, null)}
        />
      ))}
    </div>
  );
}
