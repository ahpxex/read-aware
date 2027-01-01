import { useCallback, useMemo, useRef } from "react";
import { useSetAtom } from "jotai";
import type { PluginPage } from "@/features/plugins";
import { shelfScope, type ShelfView } from "@/features/shelf";
import { usePage } from "@/state/page";
import type { useShelfContents } from "./useShelfContents";

const NONE: readonly string[] = [];

/** What this page is looking at, in the words of the plugin contract, and how a block on it changes that. */
export function usePluginPageScope(
  contents: ReturnType<typeof useShelfContents>,
  selection: { active: boolean; ids: string[]; exit: () => void },
): PluginPage {
  const { view, filter, activeCollectionId } = contents;
  const setView = useSetAtom(shelfScope(usePage()).view);
  const selected = selection.active ? selection.ids : NONE;
  const scope = useMemo<PluginPage["scope"]>(
    () => ({
      filter: {
        ...Object.fromEntries(Object.entries(filter).map(([grouping, groups]) => [grouping, [...groups]])),
        ...(activeCollectionId && { collection: [activeCollectionId] }),
      },
      group: view.group,
      order: view.sort,
      selected: [...selected],
    }),
    [filter, activeCollectionId, view.group, view.sort, selected],
  );

  const latest = useRef({ contents, selection });
  latest.current = { contents, selection };
  const change = useCallback<PluginPage["change"]>(
    ({ filter: wanted, group, order }) => {
      const { contents: now, selection } = latest.current;
      if (group !== undefined || order !== undefined)
        setView({
          ...now.view,
          ...(group !== undefined && { group: group as ShelfView["group"] }),
          ...(order !== undefined && { sort: order }),
        });
      if (!wanted) return;
      // What is selected here may be out of sight there.
      if (selection.active) selection.exit();
      const { collection, ...others } = wanted;
      const next = { ...now.filter, ...others };
      if (collection) {
        // One collection is opened, as from its tile; books of several are a filter like any other.
        const one = collection.length === 1 ? collection[0]! : null;
        now.setActiveCollectionId(one);
        next.collection = one ? [] : collection;
      }
      now.setFilter(Object.fromEntries(Object.entries(next).filter(([, groups]) => groups.length > 0)));
    },
    [setView],
  );
  return useMemo(() => ({ scope, change }), [scope, change]);
}
