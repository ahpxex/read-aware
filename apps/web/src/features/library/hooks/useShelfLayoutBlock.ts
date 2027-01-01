import { useCallback, useState } from "react";
import { useAtomValue } from "jotai";
import { isPluginShelfKey, type ShelfView } from "@/features/shelf";
import { offeredAt, offeredBlocksAtom, pluginsReadyAtom, type RegisteredBlock } from "@/features/plugins/runtime";

export type ShelfLayoutBlock = {
  /** What a plugin shows in place of the covers; null where the covers stand. */
  block: RegisteredBlock | null;
  /** It was chosen, and the plugins are still starting. */
  waiting: boolean;
  /** Whether it has something to show; without that, and once it failed, the covers stand in its place. */
  answer: (shows: boolean) => void;
};

/** The layout of a plugin the reader chose, as long as it can be shown. */
export function useShelfLayoutBlock(layout: ShelfView["layout"]): ShelfLayoutBlock & { shown: boolean } {
  const blocks = useAtomValue(offeredBlocksAtom);
  const ready = useAtomValue(pluginsReadyAtom);
  const chosen = isPluginShelfKey(layout);
  const block = chosen
    ? (blocks.find((other) => other.key === layout && offeredAt(other, "shelf.wall:instead")) ?? null)
    : null;
  const [nothing, setNothing] = useState<RegisteredBlock | null>(null);
  const answer = useCallback((shows: boolean) => setNothing(shows ? null : block), [block]);
  return { block, waiting: chosen && !block && !ready, answer, shown: block !== null && nothing !== block };
}
