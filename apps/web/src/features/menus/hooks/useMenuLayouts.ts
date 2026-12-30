import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { headerActionsAtom, selectionActionsAtom, textUnitReaderModeAtom } from "@/features/plugins";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { useTextServices } from "@/hooks/useTextServices";
import { menuCatalog } from "../lib/menu-catalog";
import { menuConfigAtom, resolveMenuLayouts, type MenuCatalog, type MenuConfig } from "../state/menu-config";

/** What every customizable surface can hold right now (see `menuCatalog`). */
export function useMenuCatalog(): MenuCatalog {
  const headerActions = useAtomValue(headerActionsAtom);
  const selectionActions = useAtomValue(selectionActionsAtom);
  const textUnitReaderMode = useAtomValue(textUnitReaderModeAtom);
  const textServices = useTextServices();
  const questions = useSavedQuestions();
  return useMemo(
    () => menuCatalog({ headerActions, selectionActions, textUnitReaderMode, textServices, questions }),
    [headerActions, selectionActions, textUnitReaderMode, textServices, questions],
  );
}

/** The layouts as rendered — the one resolution the header and editor share. */
export function useMenuLayouts(): MenuConfig {
  const config = useAtomValue(menuConfigAtom);
  const catalog = useMenuCatalog();
  return useMemo(() => resolveMenuLayouts(config, catalog), [config, catalog]);
}
