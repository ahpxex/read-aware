import { useLayoutEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  BatteryCharging,
  BatteryEmpty,
  BatteryFull,
  BatteryHigh,
  BatteryLow,
  BatteryMedium,
  BatteryWarning,
  type Icon,
} from "@phosphor-icons/react";
import { formatPercent, formatTime, useLocale, useTranslation } from "@/i18n";
import type { ReaderPalette } from "@/features/settings";
import { isHeaderFooterPluginItem, type HeaderFooterItem } from "@/domain/settings/header-footer-settings";
import type { PluginReaderPlace } from "@/features/plugins/runtime";
import { READER_STRIP_HEIGHT_PX, type HeaderFooterBand, type HeaderFooterLayout } from "../lib/header-footer-layout";
import { useReaderHeaderFooter } from "../hooks/useReaderHeaderFooter";
import { useReaderStatusTexts } from "../hooks/useReaderStatusTexts";
import type { ChapterSpan } from "../lib/reading-cursor";
import type { PagePlace, PageTurns } from "../lib/turning-pages";
import type { ScrollMotion } from "../lib/scroll-motion";
import type { BatteryStatus } from "@/platform/battery";

const WINDOW_SIDE_MARGINS = {
  left: "max(1.25rem, var(--ra-safe-left))",
  right: "max(1.25rem, var(--ra-safe-right))",
};

type ReaderHeaderFooterProps = {
  layout: HeaderFooterLayout;
  /** The reader page palette — the strips paint with the page, not the chrome. */
  palette: ReaderPalette;
  /** The shell's overlay toolbars are up: the strips fade out but keep their
   *  reserved space, so the page never reflows on a chrome toggle. */
  dimmed: boolean;
  /** The page starts below the room of the top bar: the header strip stands in
   *  the middle of that room instead of against the page's top edge. */
  headerInBarRoom?: boolean;
  /** Where the strips start and end beside the page: in line with its text on
   *  phones and tablets, near the window's edges when left out. */
  sideMargins?: { left: string; right: string };
  book: { id: string; title: string; author?: string };
  /** The table of contents entry the shown page belongs to. */
  chapter: StripChapter | null;
  /** Engine reading fraction, 0..1. */
  progress: number | undefined;
  currentPage: number;
  totalPages: number;
  /** The open book's pages. While they slide sideways the strips are part of
   *  them: each page has its own, and they turn together with the text. */
  pageTurns?: PageTurns;
  /** The open book's scrolling. While the text runs past, the strips fade out
   *  as they do under the toolbars, and come back where it comes to rest. */
  scrollMotion?: ScrollMotion;
  /** The chapter of a page, by its table of contents entry. */
  chapterAt?: (href: string | null) => StripChapter | null;
};

/** A chapter as the strips speak of it: its title, and where it runs once that is known. */
export type StripChapter = { title: string; span: ChapterSpan | null };

/** What a page's strips say about it. */
type StripPage = {
  chapter: StripChapter | null;
  progress: number | undefined;
  currentPage: number;
  totalPages: number;
};

const noPages = () => null;
const atRest = () => false;
const neverChanges = () => () => {};

/** The page as plugins are asked about it; null until the engine has placed it. */
function readerPlace({ chapter, progress, currentPage, totalPages }: StripPage): PluginReaderPlace | null {
  if (progress === undefined) return null;
  return {
    fraction: progress,
    page: currentPage,
    pages: totalPages,
    chapter: chapter?.span ? { title: chapter.title, ...chapter.span } : null,
  };
}

function batteryIcon({ level, charging }: BatteryStatus): Icon {
  if (charging) return BatteryCharging;
  if (level >= 0.95) return BatteryFull;
  if (level >= 0.6) return BatteryHigh;
  if (level >= 0.35) return BatteryMedium;
  if (level >= 0.15) return BatteryLow;
  if (level > 0) return BatteryWarning;
  return BatteryEmpty;
}

function StripItem({ children }: { children: ReactNode }) {
  return <span className="min-w-0 truncate">{children}</span>;
}

export function ReaderHeaderFooter({
  layout,
  palette,
  dimmed,
  headerInBarRoom = false,
  sideMargins = WINDOW_SIDE_MARGINS,
  book,
  chapter,
  progress,
  currentPage,
  totalPages,
  pageTurns,
  scrollMotion,
  chapterAt,
}: ReaderHeaderFooterProps) {
  const { t } = useTranslation("reader");
  // Formatted values follow the app language; subscribing re-renders on switch.
  useLocale();
  const wants = new Set<string>(
    [layout.header, layout.footer].flatMap((band) => (band ? [...band.left, ...band.center, ...band.right] : [])),
  );
  const { now, battery } = useReaderHeaderFooter({ time: wants.has("time"), battery: wants.has("battery") });

  const turning = useSyncExternalStore(pageTurns?.subscribe ?? neverChanges, pageTurns?.current ?? noPages);
  const scrolling = useSyncExternalStore(scrollMotion?.subscribe ?? neverChanges, scrollMotion?.current ?? atRest);
  const pagesRef = useRef<HTMLDivElement>(null);
  // Moved without rendering, in the frame the engine moves the text in; and
  // placed anew with every page that comes to rest, before it is painted.
  useLayoutEffect(() => {
    if (!turning || !pageTurns) return;
    const place = () => {
      const shift = pageTurns.shift();
      if (pagesRef.current) pagesRef.current.style.transform = shift ? `translateX(${shift}px)` : "";
    };
    place();
    return pageTurns.follow(place);
  }, [turning, pageTurns]);

  const stripPageOf = (place: PagePlace): StripPage => ({
    chapter: chapterAt?.(place.href) ?? null,
    progress: place.fraction,
    currentPage: place.current,
    totalPages: place.total,
  });
  const shown: StripPage = turning ? stripPageOf(turning.shown) : { chapter, progress, currentPage, totalPages };
  const neighbours = [turning?.before, turning?.after].flatMap((place) => (place ? [stripPageOf(place)] : []));
  const statusText = useReaderStatusTexts(
    book,
    wants,
    [shown, ...neighbours].flatMap((page) => readerPlace(page) ?? []),
    !scrolling,
  );

  const content = (item: HeaderFooterItem, page: StripPage): ReactNode => {
    if (isHeaderFooterPluginItem(item)) {
      const place = readerPlace(page);
      return place && statusText(item, place);
    }
    const { chapter, progress, currentPage, totalPages } = page;
    switch (item) {
      case "chapter":
        return chapter?.title || null;
      case "bookTitle":
        return book.title || null;
      case "progress":
        return progress != null ? formatPercent(Math.min(100, Math.max(0, progress * 100))) : null;
      case "pages":
        return totalPages > 0 ? t("headerFooter.pages", { page: currentPage, total: totalPages }) : null;
      case "time":
        return formatTime(now);
      case "battery": {
        if (!battery) return null;
        const BatteryIcon = batteryIcon(battery);
        return (
          <span className="inline-flex items-center gap-1">
            <BatteryIcon size={14} aria-hidden="true" />
            {formatPercent(battery.level * 100)}
          </span>
        );
      }
    }
  };

  const renderBand = (band: HeaderFooterBand, side: "header" | "footer", page: StripPage) => (
    <div
      aria-label={side === "header" ? t("headerFooter.headerLabel") : t("headerFooter.footerLabel")}
      className="pointer-events-none absolute inset-x-0 flex items-center font-sans text-caption tabular-nums transition-opacity duration-200"
      style={
        {
          ...(side === "footer"
            ? { bottom: "var(--ra-safe-bottom)", height: READER_STRIP_HEIGHT_PX }
            : headerInBarRoom
              ? { top: "var(--ra-safe-top-full)", bottom: "calc(100% - var(--ra-reader-bar-height-full))" }
              : { top: "var(--ra-safe-top)", height: READER_STRIP_HEIGHT_PX }),
          paddingLeft: sideMargins.left,
          paddingRight: sideMargins.right,
          color: palette.muted,
          opacity: dimmed || scrolling ? 0 : 1,
        } satisfies CSSProperties
      }
    >
      {(["left", "center", "right"] as const).map((slot) => {
        // Both flanks are there to keep the center centered; with nothing in
        // the center, one that holds nothing leaves its half to the other.
        if (slot !== "center" && band[slot].length === 0 && band.center.length === 0) return null;
        return (
          <div
            key={slot}
            className={`flex items-center ${
              slot === "center"
                ? // Capped, not fixed: a long item shrinks and truncates instead
                  // of colliding with the flanks; equal flex-1 flanks keep it centered.
                  "min-w-0 max-w-[60%] justify-center"
                : `min-w-0 flex-1 ${slot === "left" ? "justify-start" : "justify-end"}`
            }`}
          >
            {band[slot]
              .map((item) => ({ item, node: content(item, page) }))
              .filter(({ node }) => node != null)
              .map(({ item, node }, index) => (
                <span key={item} className="flex min-w-0 items-center">
                  {index > 0 && (
                    <span aria-hidden="true" className="mx-1.5 shrink-0 opacity-60">
                      ·
                    </span>
                  )}
                  <StripItem>{node}</StripItem>
                </span>
              ))}
          </div>
        );
      })}
    </div>
  );

  const strips = (page: StripPage) => (
    <>
      {layout.header && renderBand(layout.header, "header", page)}
      {layout.footer && renderBand(layout.footer, "footer", page)}
    </>
  );
  if (!turning) return strips(shown);

  const { page, size, dir, left, right } = turning;
  const pages = [
    { at: page - 1, place: turning.before },
    { at: page, place: turning.shown },
    { at: page + 1, place: turning.after },
  ];
  return (
    // Cut off where the text is, so nothing slides on beside it.
    <div className="pointer-events-none absolute inset-y-0 overflow-hidden" style={{ left, right }}>
      <div ref={pagesRef} className="absolute inset-y-0" style={{ left: -left, right: -right }}>
        {pages.map(
          ({ at, place }) =>
            place && (
              <div
                // A page that comes to rest keeps the strips it arrived with.
                key={at}
                aria-hidden={at !== page || undefined}
                className="absolute inset-y-0 w-full"
                style={{ left: (at - page) * dir * size }}
              >
                {strips(stripPageOf(place))}
              </div>
            ),
        )}
      </div>
    </div>
  );
}
