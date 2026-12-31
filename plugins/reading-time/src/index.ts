/**
 * Reading Time: how long the chapter and the book still take, for the
 * reader's header and footer and under the books on the shelf, and how long
 * each chapter takes, beside the table of contents. All of it an estimate at the reader's own pace (pace.ts).
 */
import type { PluginContext, PluginModule, PluginReaderPlace } from "@read-aware/plugin-types";
import { durationText } from "./duration";
import { bookMinutes, ordinaryMinutes, readerPace, type MeasuredReading, type Reading } from "./pace";
import { localized, tr } from "./strings";

/** The books whose reading tells the reader's pace: the ones read in last. */
const PACE_BOOKS = 8;
/** A sitting is written down in parts: the shelf is told once they have settled. */
const SETTLE_MS = 2_000;
/** How long a book's estimate stands before the reading since then is counted in. */
const FRESH_MS = 60_000;
const MINUTE_MS = 60_000;

const CONTENTS_SETTING = "contents";

function estimator(ctx: PluginContext) {
  const library = ctx.domains.library!.queries.books;
  const stats = ctx.domains.reading!.queries.stats;
  const lengths = new Map<string, Promise<number | null>>();
  const estimates = new Map<string, { at: number; minutes: Promise<number | null> }>();
  let pace: Promise<number> | null = null;

  /** The book's length in ordinary minutes, by its text; null for a book without any. */
  async function measure(bookId: string): Promise<number | null> {
    const chapters = await library.getToc(bookId);
    const chars = chapters.reduce((total, chapter) => total + chapter.chars, 0);
    if (!chars) return null;
    // The middle of the book is in the language it is written in, whatever stands around it.
    let middle = chapters[0]!;
    let before = 0;
    for (const chapter of chapters) {
      middle = chapter;
      before += chapter.chars;
      if (before >= chars / 2) break;
    }
    return ordinaryMinutes(chars, (await library.getChapterText(bookId, middle.index)) ?? "");
  }

  function lengthOf(bookId: string): Promise<number | null> {
    let length = lengths.get(bookId);
    if (!length) {
      length = measure(bookId);
      lengths.set(bookId, length);
      // Asked again next time: the text may be there by then.
      length.catch(() => lengths.delete(bookId));
    }
    return length;
  }

  const readingOf = (book: { progressPercent: number; totalMs: number } | null): Reading => ({
    share: (book?.progressPercent ?? 0) / 100,
    minutes: (book?.totalMs ?? 0) / MINUTE_MS,
  });

  async function measurePace(except: string): Promise<number> {
    const last = (await stats.list())
      .filter((book) => book.bookId !== except && book.totalMs > 0 && book.progressPercent > 0)
      .sort((a, b) => (b.lastReadAt ?? "").localeCompare(a.lastReadAt ?? ""))
      .slice(0, PACE_BOOKS);
    const measured = await Promise.all(
      last.map(async (book): Promise<MeasuredReading | null> => {
        // Never the reason a book's text is taken out: only what is there already counts.
        if ((await library.getTextState(book.bookId)).status !== "ready") return null;
        const length = await lengthOf(book.bookId);
        return length === null ? null : { ...readingOf(book), length };
      }),
    );
    return readerPace(measured.flatMap((book) => book ?? []));
  }

  async function estimate(bookId: string): Promise<number | null> {
    pace ??= measurePace(bookId);
    pace.catch(() => {
      pace = null;
    });
    const [length, reading, usual] = await Promise.all([lengthOf(bookId), stats.forBook(bookId), pace]);
    return bookMinutes(length, readingOf(reading), usual);
  }

  return {
    /** Minutes left in each of the books that are being read, as far as their text is there to go by. */
    async left(bookIds: readonly string[]): Promise<Map<string, number>> {
      const asked = new Set(bookIds);
      const reading = (await stats.list()).filter(
        ({ bookId, status, progressPercent }) =>
          asked.has(bookId) && status !== "finished" && progressPercent > 0 && progressPercent < 100,
      );
      const left = await Promise.all(
        reading.map(async ({ bookId, progressPercent }) => {
          // The shelf is never the reason a book's text is taken out.
          if ((await library.getTextState(bookId)).status !== "ready") return [];
          const whole = await this.minutes(bookId);
          return whole === null ? [] : [[bookId, whole * (1 - progressPercent / 100)] as const];
        }),
      );
      return new Map(left.flat());
    },
    /** Minutes the whole book takes this reader, or null when nothing tells. */
    minutes(bookId: string): Promise<number | null> {
      const known = estimates.get(bookId);
      if (known && Date.now() - known.at < FRESH_MS) return known.minutes;
      const minutes = estimate(bookId);
      estimates.set(bookId, { at: Date.now(), minutes });
      minutes.catch(() => estimates.delete(bookId));
      return minutes;
    },
  };
}

const plugin: PluginModule = {
  activate(ctx) {
    const estimates = estimator(ctx);
    const minutes = (bookId: string) => estimates.minutes(bookId);
    const left = (key: "chapterLeft" | "bookLeft", endOf: (place: PluginReaderPlace) => number | null) => {
      return async ({ book, place }: { book: { id: string }; place: PluginReaderPlace }) => {
        const end = endOf(place);
        const whole = end === null ? null : await minutes(book.id);
        if (end === null || whole === null) return null;
        return tr(ctx.locale, key, {
          time: durationText(Math.max(0, end - place.fraction) * whole, ctx.locale),
        });
      };
    };
    ctx.contributions.readerStatus!.register({
      id: "chapter",
      title: localized("chapterTitle"),
      icon: "hourglass",
      provide: left("chapterLeft", (place) => place.chapter?.end ?? null),
    });
    ctx.contributions.readerStatus!.register({
      id: "book",
      title: localized("bookTitle"),
      icon: "hourglass",
      provide: left("bookLeft", () => 1),
    });

    const wanted = () => ctx.services.storage.get<Record<string, unknown>>("settings")?.[CONTENTS_SETTING] !== false;
    let revision = 0;
    const contents = ctx.contributions.contentsLabels!.register({
      id: "chapters",
      title: localized("contentsTitle"),
      state: { revision, visible: wanted(), enabled: true },
      async provide({ book, entries }) {
        const whole = await minutes(book.id);
        if (whole === null) return {};
        return Object.fromEntries(
          entries.flatMap(({ id, start, end }) => {
            const length = start === undefined || end === undefined ? 0 : (end - start) * whole;
            // A cover or a title page takes no time worth telling.
            return length >= 0.5 ? [[id, durationText(length, ctx.locale)]] : [];
          }),
        );
      },
    });

    const shelf = ctx.contributions.bookLabels!.register({
      id: "left",
      title: localized("bookTitle"),
      async provide({ bookIds }) {
        return Object.fromEntries(
          [...(await estimates.left(bookIds))].map(([bookId, left]) => [
            bookId,
            tr(ctx.locale, "left", { time: durationText(left, ctx.locale) }),
          ]),
        );
      },
    });
    let sittings = 0;
    let settling: ReturnType<typeof setTimeout> | undefined;
    ctx.domains.reading!.events.subscribe("book.sessionRecorded", () => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        shelf
          .updateState({ revision: ++sittings, visible: true, enabled: true })
          .catch((error: unknown) => console.warn("Reading Time: the shelf could not be told of a sitting", error));
      }, SETTLE_MS);
    });

    ctx.services.storage.onChange(async () => {
      await contents.updateState({ revision: ++revision, visible: wanted(), enabled: true });
    });
  },
};

export default plugin;
