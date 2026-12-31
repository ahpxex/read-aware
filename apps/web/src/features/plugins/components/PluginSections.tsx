/**
 * The blocks plugins put on one of the app's own pages (`ctx.contributions.sections`):
 * those the reader has stand here (Settings → Customize), under each other, each
 * under its name. A plugin with nothing to say here leaves no trace, its name included.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { PluginSectionInput, PluginSectionPlace } from "@read-aware/plugin-types";
import { Eyebrow, InlineError } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, useLocale, useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import { useSettledHeight } from "../hooks/useSettledHeight";
import type { ContributionKey, RegisteredSection } from "../lib/plugin-types";
import { pluginsReadyAtom } from "../state/installed-plugins";
import { placedSectionsAtom } from "../state/section-places";
import { PluginViewRenderer } from "./PluginViewRenderer";

type PluginSectionsProps = {
  place: PluginSectionPlace;
  /** The book the page is about. */
  book?: PluginSectionInput["book"];
  /** Room around the blocks belongs here, as padding: where none stands there is none either. */
  className?: string;
};

/** Pages as wide as the window: blocks stand side by side there, none wider than reads well. */
const WIDE: ReadonlySet<PluginSectionPlace> = new Set(["shelf", "stats"]);

/** The section goes with its plugin (`placedSectionsAtom`), not by itself. */
const stay = () => {};

export function PluginSections({ place, book, className }: PluginSectionsProps) {
  const placed = useAtomValue(placedSectionsAtom);
  const ready = useAtomValue(pluginsReadyAtom);
  const sections = useMemo(
    () => placed.flatMap(({ section, places }) => (places.includes(place) ? [section] : [])),
    [placed, place],
  );
  const [answered, setAnswered] = useState<ReadonlySet<ContributionKey>>(() => new Set());
  const onAnswered = useCallback((key: ContributionKey, has: boolean) => {
    setAnswered((keys) => {
      if (keys.has(key) === has) return keys;
      const next = new Set(keys);
      if (has) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const root = useRef<HTMLDivElement>(null);
  const settled = ready && sections.every(({ key }) => answered.has(key));
  const kept = useSettledHeight(place, root, settled);
  // A page about a book is of another book each time: what stood there last says nothing of this one.
  const room = book ? 0 : kept;
  if (!sections.length && !room) return null;
  return (
    <div
      ref={root}
      className={cn(
        "flex gap-x-12 gap-y-7",
        WIDE.has(place) ? "flex-wrap items-start" : "flex-col",
        !room && "empty:hidden",
        className,
      )}
      style={room ? { minHeight: room } : undefined}
    >
      {sections.map((section) => (
        <SectionBlock
          key={`${section.key} ${book?.id ?? ""}`}
          section={section}
          place={place}
          book={book}
          onAnswered={onAnswered}
        />
      ))}
    </div>
  );
}

function SectionBlock({
  section,
  place,
  book,
  onAnswered,
}: {
  section: RegisteredSection;
  place: PluginSectionPlace;
  book: PluginSectionInput["book"];
  onAnswered: (key: ContributionKey, has: boolean) => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const locale = useLocale();
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const { view, answered, refresh } = usePluginViewSource(
    section.view,
    true,
    () => section.view({ place, ...(book && { book }) }),
    (error) => setFailure({ error }),
  );
  const reload = useCallback(() => {
    setFailure(null);
    refresh();
  }, [refresh]);

  // The plugin raises its revision when it has something else to show.
  const asked = `${section.state?.revision ?? 0} ${locale}`;
  const last = useRef(asked);
  useEffect(() => {
    if (last.current === asked) return;
    last.current = asked;
    reload();
  }, [asked, reload]);

  const { key } = section;
  useEffect(() => {
    onAnswered(key, answered);
    return () => onAnswered(key, false);
  }, [key, answered, onAnswered]);

  const title = contributionText(section.title);
  const width = WIDE.has(place) ? "min-w-0 max-w-sm flex-[1_1_16rem]" : "min-w-0";
  const heading = (
    <Eyebrow as="h2" className="min-w-0 truncate">
      {title}
    </Eyebrow>
  );
  if (failure) {
    const { body, retryable } = describeError(failure.error, { fallback: t("runtime.actionFailed") });
    return (
      <section aria-label={title} className={cn(width, "space-y-2")}>
        {heading}
        <InlineError compact onRetry={retryable ? reload : undefined} retryLabel={t("common:errorBoundary.retry")}>
          {body}
        </InlineError>
      </section>
    );
  }
  if (!view) return null;
  return (
    <section aria-label={title} className={cn(width, "ra-motion-fade-in font-sans text-sm text-fg-muted")}>
      <PluginViewRenderer
        view={view}
        onClose={reload}
        onRetired={stay}
        onRequestRefresh={reload}
        containerTitle={title}
        heading={heading}
        viewStateKey={key}
        surface="panel"
        scroll="flow"
        // The heading keeps its own distance.
        className="gap-0"
      />
    </section>
  );
}
