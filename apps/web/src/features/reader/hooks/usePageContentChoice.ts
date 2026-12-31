import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { describeError } from "@/i18n/describe-error";
import { actionVisible, pageContentsAtom, type PluginPagePlacement } from "@/features/plugins";
import { createLogger } from "@/platform/logger";
import { choosePageContent, pageContentChoiceStore, pageContentPlacements } from "../lib/page-content-choice";

const log = createLogger("page-content");

/** The page contents on offer, where each stands in this book, and the way to put one elsewhere. */
export function usePageContentChoice(bookId: string) {
  const registered = useAtomValue(pageContentsAtom);
  const raw = useSyncExternalStore(pageContentChoiceStore.subscribe, pageContentChoiceStore.getSnapshot);
  const { toast } = useToast();
  const contents = useMemo(() => registered.filter(actionVisible), [registered]);
  const placements = useMemo(() => pageContentPlacements(bookId, contents, raw), [bookId, contents, raw]);
  const choose = useCallback(
    (key: string, placement: PluginPagePlacement | null) => {
      choosePageContent(bookId, contents, key, placement).catch((error: unknown) => {
        log.error("Could not save where page content stands", error);
        toast({ variant: "destructive", description: describeError(error).body });
      });
    },
    [bookId, contents, toast],
  );
  return { contents, placements, choose };
}
