/**
 * The blocks of plugins beside a part of a page: a column of its own in a
 * window, there as long as one of them has something to show. On a phone there
 * is no beside: a button above the part opens the block on a sheet.
 */
import { useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { Button, ScrollArea } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { contributionText } from "@/i18n/plugin-text";
import { useSettledHeight } from "../hooks/useSettledHeight";
import { renderPluginIcon } from "../lib/plugin-icons";
import type { PluginBlockPlace, PluginView, RegisteredBlock } from "../lib/plugin-types";
import { pluginsReadyAtom } from "../state/installed-plugins";
import { PluginBlockView } from "./PluginBlockView";
import { BlockHeading, useBlockAnswers, useBlocksAt } from "./PluginPlace";
import { PluginSheet } from "./PluginSheet";

/** A narrow column has no room for a name over a name: a view of titled groups says by itself what it is. */
const opensWithTitle = (view: PluginView | null) =>
  view?.kind === "blocks" && view.blocks[0]?.kind === "section" && Boolean(view.blocks[0].title);

/** One side of a part, in a window. */
export function PluginBeside({ place }: { place: PluginBlockPlace }) {
  const blocks = useBlocksAt(place);
  const ready = useAtomValue(pluginsReadyAtom);
  const { answers, answer } = useBlockAnswers();
  const root = useRef<HTMLElement>(null);
  const settled = ready && blocks.every(({ key }) => answers.has(key));
  const room = useSettledHeight(place, root, settled);
  // Its column is kept while the plugins are starting, so that the books do not move when it comes.
  const stands = settled ? [...answers.values()].some(Boolean) : blocks.length > 0 || room > 0;
  if (!blocks.length && !stands) return null;
  return (
    <aside
      ref={root}
      data-beside={stands ? "" : undefined}
      className={cn("sticky top-6 w-52 shrink-0", !stands && "hidden")}
    >
      {/* As high as the window leaves it; a longer one scrolls by itself. Its rows' fill reaches past the words. */}
      <ScrollArea className="-mx-2 max-h-[calc(100dvh-6.5rem)] space-y-7 px-2">
        {blocks.map((block) => (
          <PluginBlockView
            key={block.key}
            block={block}
            place={place}
            heading={(view) => !opensWithTitle(view) && <BlockHeading block={block} />}
            className="min-w-0"
            onShown={(view) => answer(block.key, view !== null)}
            onGone={() => answer(block.key, null)}
          />
        ))}
      </ScrollArea>
    </aside>
  );
}

/** What stands beside a part in a window, on a phone. */
export function PluginBesideButtons({ places }: { places: readonly [PluginBlockPlace, PluginBlockPlace] }) {
  const [start, end] = places;
  const blocks = [
    ...useBlocksAt(start).map((block) => ({ block, place: start })),
    ...useBlocksAt(end).map((block) => ({ block, place: end })),
  ];
  const [open, setOpen] = useState<{ block: RegisteredBlock; place: PluginBlockPlace } | null>(null);
  const shown = open && blocks.find(({ block, place }) => block.key === open.block.key && place === open.place);
  if (!blocks.length) return null;
  return (
    <div className="-mx-2 flex flex-wrap gap-x-2 pb-4">
      {blocks.map((entry) => (
        <Button
          key={`${entry.block.key} ${entry.place}`}
          variant="ghost"
          size="sm"
          className="gap-1.5 px-2"
          aria-haspopup="dialog"
          onClick={() => setOpen(entry)}
        >
          {entry.block.icon && renderPluginIcon(entry.block.icon, 16)}
          {contributionText(entry.block.title)}
        </Button>
      ))}
      <PluginSheet
        openId={shown ? `${shown.block.key} ${shown.place}` : null}
        label={shown ? contributionText(shown.block.title) : ""}
        onClose={() => setOpen(null)}
      >
        {shown && (
          <ScrollArea className="-mx-[var(--ra-surface-inset)] min-h-0 flex-1 px-[var(--ra-surface-inset)] pb-[calc(1.5rem+var(--ra-safe-bottom))]">
            <PluginBlockView block={shown.block} place={shown.place} onClose={() => setOpen(null)} />
          </ScrollArea>
        )}
      </PluginSheet>
    </div>
  );
}
