/**
 * Page contents of the open book: what the reader chose for it, the layout
 * that takes, and the controller that keeps it on the pages.
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import { useSetAtom } from "jotai";
import type { PluginPageRequest } from "@/features/plugins";
import type { ReaderPageLayout, ReaderSide } from "@/features/settings";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import type { DomainActor } from "@/platform/domain-actor";
import type { FoliateView } from "../lib/foliate-engine";
import { sideOf } from "../lib/page-content-choice";
import { createPageContentController, type PageContentController } from "../lib/page-content-controller";
import { NO_PAGE_CONTENT, pageContentStatusAtom } from "../state/page-content";
import { useBookLanguage } from "./useBookLanguage";
import { usePageContentChoice } from "./usePageContentChoice";

type Options = {
  book: PluginPageRequest["book"];
  /** Nobody is reading the book yet: its pages are laid out as chosen, and no plugin is asked. */
  standby: boolean;
  /** What is wanted beside the text, for whoever lays the pages out. */
  sideRef: RefObject<ReaderSide | null>;
  /** Lay the pages out again for another side. */
  applyLayout: (origin?: DomainActor) => void;
};

export function useReaderPageContents({ book, standby, sideRef, applyLayout }: Options) {
  const { t, i18n } = useTranslation(["reader", "common"]);
  const { contents, placements } = usePageContentChoice(book.id);
  const shown = useMemo(
    () =>
      contents.flatMap((content) => {
        const placement = placements.get(content.key);
        return placement ? [{ content, placement }] : [];
      }),
    [contents, placements],
  );
  const side = shown.map(({ placement }) => sideOf(placement)).find(Boolean) ?? null;
  sideRef.current = side;
  const language = useBookLanguage(book.id);
  const setStatus = useSetAtom(pageContentStatusAtom);
  const controller = useRef<PageContentController | null>(null);
  const layout = useRef<ReaderPageLayout | null>(null);
  const latest = useRef({ book, language, shown, standby, t });
  latest.current = { book, language, shown, standby, t };

  const publishLayout = useCallback(() => {
    if (latest.current.standby) return;
    const next = sideRef.current ? layout.current : null;
    setStatus((status) => (status.layout === next ? status : { ...status, layout: next }));
  }, [setStatus, sideRef]);

  /** The pages were laid out: what there is room for beside the text is known. */
  const laidOut = useCallback(
    (next: ReaderPageLayout) => {
      layout.current = next;
      controller.current?.layOut(next);
      publishLayout();
    },
    [publishLayout],
  );

  /** Take care of an opened engine's pages; the returned function lets go of them. */
  const attach = useCallback(
    (view: FoliateView) => {
      const mine = createPageContentController({
        view,
        book: latest.current.book,
        language: () => latest.current.language,
        describe: (error) => {
          const { t: translate } = latest.current;
          const failure = describeError(error, { fallback: translate("reader:pageContent.failed") });
          return { message: failure.body, retry: failure.retryable ? translate("common:errorBoundary.retry") : null };
        },
        onStatus: (report) => setStatus((status) => ({ ...status, ...report })),
      });
      controller.current = mine;
      if (layout.current) mine.layOut(layout.current);
      mine.setActive(!latest.current.standby);
      mine.show(latest.current.shown);
      return () => {
        mine.close();
        if (controller.current === mine) controller.current = null;
      };
    },
    [setStatus],
  );

  const drawnSide = useRef(side);
  useEffect(() => {
    if (drawnSide.current !== side) {
      drawnSide.current = side;
      applyLayout("user");
    }
    publishLayout();
    controller.current?.show(shown);
  }, [side, shown, applyLayout, publishLayout]);

  useEffect(() => {
    controller.current?.setActive(!standby);
    publishLayout();
  }, [standby, publishLayout]);

  // A failure on the page is in the reader's words.
  useEffect(() => {
    controller.current?.refresh();
  }, [i18n.language]);

  useEffect(() => () => setStatus(NO_PAGE_CONTENT), [setStatus]);

  return { attach, laidOut, controller };
}
