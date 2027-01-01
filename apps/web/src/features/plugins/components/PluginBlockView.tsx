import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { InlineError, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useUnmount } from "@/hooks/useUnmount";
import { describeError, useLocale, useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import { BlockRoomContext } from "../lib/app-parts";
import { usePluginPage } from "../lib/plugin-books-scope";
import type { PluginBlockInput, PluginView, RegisteredBlock } from "../lib/plugin-types";
import { PluginViewEmpty } from "./PluginViewEmpty";
import { PluginViewRenderer } from "./PluginViewRenderer";

type PluginBlockViewProps = {
  block: RegisteredBlock;
  place: PluginBlockInput["place"];
  /** The book the page is about. */
  bookId?: string;
  /** In place of the covers: the books to show. */
  books?: string[];
  /** Its name over it, where it stands among other things; it may depend on what is under it. */
  heading?: ReactNode | ((view: PluginView | null) => ReactNode);
  /** What it has to itself (`BlockRoomContext`); without this it stands beside or among other things. */
  room?: "page" | "covers";
  className?: string;
  /** What the block shows now, null for nothing; called once it has said so, and with every new answer. */
  onShown?: (view: PluginView | null) => void;
  /** It no longer stands: what it showed says nothing any more. */
  onGone?: () => void;
  /** Its page does something else when it fails; without this the failure is told in its place. */
  onFailure?: (error: unknown) => void;
  /** An action of the view closed it. Without this it is asked again. */
  onClose?: () => void;
};

/** Blocks within blocks: a plugin can name another's, and its own. */
const DepthContext = createContext(0);
const MAX_DEPTH = 4;

/** The block goes with its plugin, not by itself. */
const stay = () => {};

/**
 * One block of a plugin, wherever it stands. It is asked again when its plugin
 * has something new to show and when what it was told has changed: the scope of
 * its page, the books it is to show, the language.
 */
export function PluginBlockView({ block, ...props }: PluginBlockViewProps) {
  const depth = useContext(DepthContext);
  if (depth >= MAX_DEPTH) return null;
  return (
    <DepthContext.Provider value={depth + 1}>
      <StandingBlock key={`${block.key} ${props.bookId ?? ""}`} block={block} {...props} />
    </DepthContext.Provider>
  );
}

function StandingBlock({
  block,
  place,
  bookId,
  books,
  heading: headingOf,
  room,
  className,
  onShown,
  onGone,
  onFailure,
  onClose,
}: PluginBlockViewProps) {
  const { t } = useTranslation(["plugins", "common"]);
  const locale = useLocale();
  const scope = usePluginPage()?.scope;
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const said = useMemo(() => JSON.stringify(scope ?? null), [scope]);
  const { view, answered, refresh } = usePluginViewSource(
    block.view,
    true,
    () =>
      block.view({
        place,
        ...(bookId && { book: { id: bookId } }),
        ...(scope && { scope }),
        ...(books && { books }),
      }),
    (error) => (onFailure ? onFailure(error) : setFailure({ error })),
  );
  const reload = useCallback(() => {
    setFailure(null);
    refresh();
  }, [refresh]);

  // The plugin raises its revision when it has something else to show.
  const asked = `${block.state?.revision ?? 0} ${locale} ${said}`;
  const last = useRef({ asked, books });
  useEffect(() => {
    if (last.current.asked === asked && last.current.books === books) return;
    last.current = { asked, books };
    reload();
  }, [asked, books, reload]);

  const tell = useRef({ onShown, onGone });
  tell.current = { onShown, onGone };
  // Before it is seen: what stands around it is set by what it shows.
  useLayoutEffect(() => {
    if (answered) tell.current.onShown?.(view);
  }, [answered, view]);
  useUnmount(() => tell.current.onGone?.());

  const title = contributionText(block.title);
  const heading = typeof headingOf === "function" ? headingOf(failure ? null : view) : headingOf;
  if (failure) {
    const { body, retryable } = describeError(failure.error, { fallback: t("runtime.actionFailed") });
    return (
      <section aria-label={title} className={cn(className, "space-y-2")}>
        {heading}
        <InlineError compact onRetry={retryable ? reload : undefined} retryLabel={t("common:errorBoundary.retry")}>
          {body}
        </InlineError>
      </section>
    );
  }
  if (!view && answered && room === "page")
    return (
      <section aria-label={title} className={cn(className, "space-y-2")}>
        {heading}
        <PluginViewEmpty>{t("viewer.empty")}</PluginViewEmpty>
      </section>
    );
  if (!view)
    return room && !answered ? (
      // Quick answers come before anything has to be said about waiting for them.
      <div className="ra-motion-fade-in-late flex flex-1 items-center justify-center py-16">
        <Spinner size="sm" label={t("viewer.loading")} />
      </div>
    ) : null;
  return (
    <BlockRoomContext.Provider value={room ?? null}>
      <section
        aria-label={title}
        className={cn(
          className,
          "ra-motion-fade-in",
          room ? "flex min-w-0 flex-1 flex-col" : "font-sans text-sm text-fg-muted",
        )}
      >
        <PluginViewRenderer
          view={view}
          onClose={onClose ?? reload}
          onRetired={stay}
          onRequestRefresh={reload}
          containerTitle={title}
          heading={heading}
          viewStateKey={block.key}
          surface={room ? "page" : "panel"}
          scroll="flow"
          // The heading keeps its own distance.
          className={cn("gap-0", room && "flex-1")}
        />
      </section>
    </BlockRoomContext.Provider>
  );
}
