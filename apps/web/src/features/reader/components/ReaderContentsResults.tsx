import { useMemo, type ReactNode, type Ref } from "react";
import type { Bookmark, BookLocationHit, ReadingLocation } from "@read-aware/core";
import {
  Body,
  Caption,
  Eyebrow,
  InlineError,
  Spinner,
  VirtualRows,
  type VirtualRow,
  type VirtualRowsHandle,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, describeErrorCode, formatNumber, useTranslation, type ErrorDescription } from "@/i18n";
import type { Annotation } from "@/features/annotations";
import type { ContentsSearchState } from "../hooks/useContentsSearch";
import { TEXT_HIT_LIMIT } from "../hooks/useContentsSearch";
import { groupHitsByChapter } from "../lib/contents-search";
import type { TocEntry } from "../lib/reader-types";

export type ContentsMatches = {
  chapters: number[];
  bookmarks: Bookmark[];
  marks: Annotation[];
};

/**
 * A kind of result the search could not read (the bookmarks, or the
 * highlights and notes): the search says so where they would be listed,
 * rather than passing an empty group off as no match.
 */
export type SearchGroupFailure = {
  /** Why: what the read threw, or the stable code the store reported. */
  cause: { error: unknown } | { code: string | undefined };
  /** Read them again; offered only when the failure is retryable. */
  onRetry?: () => void;
};

/** Described at render, so the copy follows the interface language. */
function describeFailure(failure: SearchGroupFailure): ErrorDescription {
  return "code" in failure.cause
    ? (describeErrorCode(failure.cause.code) ?? describeError(undefined))
    : describeError(failure.cause.error);
}

type Handlers = {
  onChapter: (href: string) => void;
  onBookmark: (bookmark: Bookmark) => void;
  onMark: (cfiRange: string) => void;
  onLocation: (location: ReadingLocation) => void;
};

/**
 * A result group's label: what kind of match, and how many. Every group after
 * the first starts under a rule, so the kinds read as separate lists.
 */
function GroupLabel({ label, count, first }: { label: string; count?: number; first: boolean }) {
  return (
    <div className={cn("px-4", !first && "pt-2")}>
      <Eyebrow className={cn("pt-3 pb-1.5", !first && "border-t border-border/60")}>
        {label}
        {count !== undefined && <span className="text-fg-subtle"> · {formatNumber(count)}</span>}
      </Eyebrow>
    </div>
  );
}

/**
 * A chapter's name inside the text results, heading that chapter's hits: set
 * at full strength so it stands over the muted excerpts indented beneath it,
 * with how many of them there are.
 */
function ChapterLabel({ label, count }: { label: string; count: number }) {
  return (
    <p className="flex items-baseline gap-3 px-4 pt-3 pb-1 font-sans text-[13px] leading-5">
      <span className="min-w-0 flex-1 truncate font-medium text-fg">{label}</span>
      <span className="shrink-0 text-caption text-fg-subtle tabular-nums">{formatNumber(count)}</span>
    </p>
  );
}

/** One result: a full-width target with the notes list's hover surface. */
function Row({
  children,
  detail,
  onClick,
  disabled,
}: {
  children: ReactNode;
  detail?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="px-2">
      {/* oxlint-disable-next-line react/forbid-elements -- search result row: a full-width jump target */}
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="w-full rounded-control px-2 py-1.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg disabled:opacity-60"
      >
        <Body as="span" className="line-clamp-3 block min-w-0 break-words text-sm leading-6 text-fg">
          {children}
        </Body>
        {detail && (
          <Caption as="span" className="mt-0.5 line-clamp-2 block text-fg-subtle">
            {detail}
          </Caption>
        )}
      </button>
    </div>
  );
}

/**
 * One text hit: the excerpt around the match, the match in full strength and
 * its context muted. Set smaller than a chapter's name and indented under a
 * rule that runs down from it, so a chapter's hits read as belonging to it
 * and are never mistaken for a title.
 */
function HitRow({ hit, onClick }: { hit: BookLocationHit; onClick: () => void }) {
  return (
    <div className="pr-2 pl-4">
      <div className="border-l border-border pl-1.5">
        {/* oxlint-disable-next-line react/forbid-elements -- search result row: a full-width jump target */}
        <button
          type="button"
          onClick={onClick}
          className="w-full rounded-control px-2 py-1.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        >
          <span className="line-clamp-3 block min-w-0 font-sans text-[13px] leading-[21px] break-words text-fg-muted">
            {hit.excerpt.pre.trimStart()}
            <span className="font-semibold text-fg">{hit.excerpt.match}</span>
            {hit.excerpt.post.trimEnd()}
          </span>
        </button>
      </div>
    </div>
  );
}

/**
 * Everything in the open book that answers the query, in a fixed order —
 * chapters, printed pages, bookmarks, the reader's marks, then the book's
 * text, under the chapter each hit is in (it streams in as it is searched).
 */
export function ReaderContentsResults({
  query,
  entries,
  matches,
  search,
  onChapter,
  onBookmark,
  onMark,
  onLocation,
  rowsRef,
  bookmarksFailure = null,
  marksFailure = null,
}: {
  query: string;
  entries: TocEntry[];
  matches: ContentsMatches;
  search: ContentsSearchState;
  /** The book's bookmarks could not be read, so `matches.bookmarks` cannot be trusted to be all of them. */
  bookmarksFailure?: SearchGroupFailure | null;
  /** The highlights and notes could not be read, so `matches.marks` cannot be trusted to be all of them. */
  marksFailure?: SearchGroupFailure | null;
  /** The list's handle, to find and return to a row by key. */
  rowsRef?: Ref<VirtualRowsHandle>;
} & Handlers) {
  const { t } = useTranslation(["reader", "common"]);
  const rows = useMemo<VirtualRow[]>(() => {
    const out: VirtualRow[] = [];
    const group = (key: string, label: string, count?: number) =>
      out.push({
        key: `g:${key}`,
        size: 40,
        content: <GroupLabel label={label} count={count} first={out.length === 0} />,
      });
    if (matches.chapters.length) {
      group("chapters", t("searchChapters"), matches.chapters.length);
      for (const index of matches.chapters) {
        const entry = entries[index]!;
        out.push({
          key: `c:${entry.id}`,
          size: 36,
          content: <Row onClick={() => onChapter(entry.href)}>{entry.label}</Row>,
        });
      }
    }
    if (search.pages.length) {
      group("pages", t("searchPages"));
      for (const page of search.pages)
        out.push({
          key: `p:${page.index}`,
          size: 36,
          content: (
            <Row onClick={() => onLocation(page.location!)}>
              {t("pageLabel", { label: page.label ?? String(page.index + 1) })}
            </Row>
          ),
        });
    }
    // A failed read lists what an earlier read found, if anything, under the
    // failure: never a count that passes for all of them.
    const failureRow = (
      key: string,
      failure: SearchGroupFailure,
      message: "searchBookmarksFailed" | "searchMarksFailed",
    ) => {
      const described = describeFailure(failure);
      out.push({
        key: `n:${key}-failed`,
        size: 40,
        content: (
          <div className="px-4 py-2">
            <InlineError
              compact
              onRetry={described.retryable ? failure.onRetry : undefined}
              retryLabel={t("common:errorBoundary.retry")}
            >
              {t(message, { reason: described.body })}
            </InlineError>
          </div>
        ),
      });
    };
    if (matches.bookmarks.length || bookmarksFailure) {
      group("bookmarks", t("bookmarksTab"), bookmarksFailure ? undefined : matches.bookmarks.length);
      for (const bookmark of matches.bookmarks)
        out.push({
          key: `b:${bookmark.id}`,
          size: 36,
          content: <Row onClick={() => onBookmark(bookmark)}>{bookmark.name}</Row>,
        });
      if (bookmarksFailure) failureRow("bookmarks", bookmarksFailure, "searchBookmarksFailed");
    }
    if (matches.marks.length || marksFailure) {
      group("marks", t("searchMarks"), marksFailure ? undefined : matches.marks.length);
      for (const mark of matches.marks) {
        const note = mark.type === "note" ? mark.content : undefined;
        out.push({
          key: `m:${mark.id}`,
          size: 56,
          content: (
            <Row
              detail={note && mark.text ? <>&ldquo;{mark.text}&rdquo;</> : undefined}
              disabled={!mark.cfiRange}
              onClick={mark.cfiRange ? () => onMark(mark.cfiRange!) : undefined}
            >
              {note || <>&ldquo;{mark.text}&rdquo;</>}
            </Row>
          ),
        });
      }
      if (marksFailure) failureRow("marks", marksFailure, "searchMarksFailed");
    }
    const text = search.text;
    if (text.status !== "idle") {
      const hits = text.hits;
      group("text", t("searchText"), text.status === "done" ? hits.length : undefined);
      for (const chapter of groupHitsByChapter(hits, search.chapterOf)) {
        if (chapter.chapter)
          out.push({
            key: `h:${chapter.hits[0]!.id}`,
            size: 36,
            content: <ChapterLabel label={chapter.chapter} count={chapter.hits.length} />,
          });
        for (const hit of chapter.hits)
          out.push({
            key: `t:${hit.id}`,
            size: 56,
            content: <HitRow hit={hit} onClick={() => onLocation(hit.location)} />,
          });
      }
      const note = (key: string, content: ReactNode) =>
        out.push({ key: `n:${key}`, size: 40, content: <div className="px-4 py-2">{content}</div> });
      if (text.status === "searching")
        note(
          "progress",
          <Caption as="p" className="flex items-center gap-2 text-fg-muted">
            <Spinner size="sm" />
            {text.totalSections
              ? t("searchingTextProgress", { scanned: text.scannedSections, total: text.totalSections })
              : t("searchingText")}
          </Caption>,
        );
      else if (text.status === "error")
        note("error", <InlineError compact>{describeError(text.error).body}</InlineError>);
      else if (text.truncated)
        note(
          "truncated",
          <Caption className="text-fg-muted">{t("searchTextTruncated", { count: TEXT_HIT_LIMIT })}</Caption>,
        );
      else if (!hits.length)
        note(
          "empty",
          <Caption className="text-fg-muted">
            {text.textStatus === "textless"
              ? t("searchTextless")
              : text.textStatus === "unsupported" || text.textStatus === "partial"
                ? t("searchTextPartial")
                : t("searchTextNoHits", { query })}
          </Caption>,
        );
      else if (text.textStatus === "partial")
        note("partial", <Caption className="text-fg-muted">{t("searchTextPartial")}</Caption>);
    }
    return out;
  }, [entries, matches, query, search, bookmarksFailure, marksFailure, t, onChapter, onBookmark, onMark, onLocation]);
  return <VirtualRows ref={rowsRef} rows={rows} />;
}
