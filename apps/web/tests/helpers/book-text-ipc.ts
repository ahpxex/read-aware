/**
 * The native derived-text commands (book_text.rs) over the in-memory store
 * that has the same contract, with the native side's framing: texts cross in
 * bounded parts and listings in pages. A test that installs it runs the app's
 * own native adapter (`createNativeBookTextStorage`) unchanged.
 */
import type { ChapterLayout } from "@read-aware/core";
import type { ChapterSource, TextPiece } from "@/features/library/lib/book-text-record";
import { createMemoryBookTextStorage, textParts } from "@/features/library/lib/book-text-storage";

/** Every command the stand-in serves, for a native shell that answers each by name. */
export const BOOK_TEXT_COMMANDS = [
  "book_text_state",
  "book_text_begin",
  "book_text_put_pieces",
  "book_text_put_outcomes",
  "book_text_piece_cuts",
  "book_text_read_piece",
  "book_text_reset_chapters",
  "book_text_put_chapters",
  "book_text_finalize",
  "book_text_chapters",
  "book_text_read_chapter",
  "book_text_outline",
  "book_text_search",
  "book_text_search_shelf",
  "book_text_fold_locales",
  "book_text_search_candidates",
  "book_text_cancel_search",
  "book_text_remove",
] as const;

export type BookTextIpc = ((command: string, args: Record<string, unknown>) => Promise<unknown>) & {
  /** The store behind the commands, for tests that look at what is kept. */
  store: ReturnType<typeof createMemoryBookTextStorage>;
};

export function createBookTextIpc(): BookTextIpc {
  const text = createMemoryBookTextStorage();
  /** Parts of texts being written, by book, generation and section or chapter. */
  const writing = new Map<string, string[]>();
  type PartItem = { part: number; text: string; done?: Record<string, unknown> };
  const assemble = (key: string, item: PartItem): string | null => {
    const parts = writing.get(key) ?? [];
    if (item.part !== parts.length) throw new Error("book text IPC: parts out of order");
    parts.push(item.text);
    if (!item.done) {
      writing.set(key, parts);
      return null;
    }
    writing.delete(key);
    return parts.join("");
  };
  /** The parts of `whole` from `fromPart`, as many as fit `budget` units: at least one, unless the budget is zero. */
  const partsFrom = (whole: string, fromPart: number, budget: number) => {
    const all = textParts(whole);
    const parts: string[] = [];
    let units = 0;
    for (let index = fromPart; index < all.length; index++) {
      if (parts.length && units + all[index]!.length > budget) break;
      if (budget === 0) break;
      parts.push(all[index]!);
      units += all[index]!.length;
    }
    const next = fromPart + parts.length;
    return { parts, nextPart: next < all.length ? next : null };
  };
  const ipc = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
    const bookId = String(args.bookId);
    const generation = String(args.generation);
    // Typed by the list above, so a case the list lacks does not compile.
    switch (command as (typeof BOOK_TEXT_COMMANDS)[number]) {
      case "book_text_state":
        return text.state(bookId);
      case "book_text_begin":
        return text.begin(bookId, {
          contentVersion: String(args.contentVersion),
          sectionCount: Number(args.sectionCount),
          required: args.required as number[],
          reset: args.reset === true,
        });
      case "book_text_put_pieces": {
        const pieces: TextPiece[] = [];
        const folds = new Map<number, NonNullable<TextPiece["searchIndex"]>>();
        for (const item of args.folds as (PartItem & { sectionIndex: number })[]) {
          const whole = assemble(`${bookId}\n${generation}\nfold\n${item.sectionIndex}`, item);
          if (whole === null) continue;
          const done = item.done!;
          folds.set(item.sectionIndex, { text: whole, locale: String(done.locale), hasText: done.hasText === true });
        }
        for (const item of args.items as (PartItem & { sectionIndex: number })[]) {
          const whole = assemble(`${bookId}\n${generation}\npiece\n${item.sectionIndex}`, item);
          if (whole === null) continue;
          const done = item.done!;
          pieces.push({
            sectionIndex: item.sectionIndex,
            ...(typeof done.href === "string" ? { href: done.href } : {}),
            text: whole,
            cuts: done.cuts as TextPiece["cuts"],
            layout: done.layout as TextPiece["layout"],
            ...(done.outline ? { outline: done.outline as TextPiece["outline"] } : {}),
          });
        }
        // A fold arrives in the call that completes its section, or after it.
        for (const [sectionIndex, searchIndex] of folds) {
          const piece = pieces.find((candidate) => candidate.sectionIndex === sectionIndex);
          if (piece) piece.searchIndex = searchIndex;
          else {
            const stored = text.books.get(bookId)?.pieces.get(sectionIndex);
            if (!stored) throw new Error("book text IPC: a fold without its section");
            stored.searchIndex = searchIndex;
          }
        }
        return text.putPieces(bookId, generation, pieces);
      }
      case "book_text_put_outcomes":
        return text.putOutcomes(
          bookId,
          generation,
          args.failures as { sectionIndex: number; code: string }[],
          args.unsupported as number[],
        );
      case "book_text_piece_cuts": {
        const rows = await text.pieceCuts(bookId, generation, args.outlines === true);
        return rows
          .filter((row) => row.sectionIndex >= Number(args.from))
          .slice(0, Number(args.limit))
          .map((row) => ({ ...row, href: row.href ?? null }));
      }
      case "book_text_read_piece": {
        const piece = await text.readPiece(bookId, generation, Number(args.sectionIndex));
        if (!piece) return null;
        return {
          sectionIndex: piece.sectionIndex,
          href: piece.href ?? null,
          chars: piece.text.length,
          cuts: piece.cuts,
          layout: piece.layout,
          ...partsFrom(piece.text, Number(args.fromPart), Number(args.budget)),
        };
      }
      case "book_text_reset_chapters":
        writing.clear();
        return text.resetChapters(bookId, generation);
      case "book_text_put_chapters": {
        const chapters = [];
        for (const item of args.items as (PartItem & { chapterIndex: number })[]) {
          const whole = assemble(`${bookId}\n${generation}\nchapter\n${item.chapterIndex}`, item);
          if (whole === null) continue;
          const done = item.done!;
          chapters.push({
            index: item.chapterIndex,
            chapter: {
              ...(typeof done.title === "string" ? { title: done.title } : {}),
              text: whole,
              hrefs: done.hrefs as string[],
              sources: done.sources as ChapterSource[],
              layout: done.layout as ChapterLayout,
            },
          });
        }
        return text.putChapters(bookId, generation, chapters);
      }
      case "book_text_finalize":
        return text.finalize(
          bookId,
          generation,
          Number(args.chapterCount),
          args.outline as Parameters<typeof text.finalize>[3],
        );
      case "book_text_chapters": {
        const metas = await text.chapters(bookId, generation);
        return metas
          .slice(Number(args.from), Number(args.from) + Number(args.limit))
          .map(({ title, ...meta }) => ({ ...meta, title: title ?? null }));
      }
      case "book_text_read_chapter": {
        const index = Number(args.chapterIndex);
        const read = await text.readChapter(bookId, generation, index, {
          text: true,
          layout: args.withLayout === true,
        });
        if (!read) return null;
        return {
          ...(args.withLayout === true ? { layout: read.layout } : {}),
          ...partsFrom(read.text!, Number(args.fromPart), Number(args.budget)),
        };
      }
      case "book_text_outline":
        return text.outline(bookId, generation);
      case "book_text_search":
        return text.search(bookId, generation, {
          queries: args.queries as string[],
          limit: Number(args.limit),
          ...(args.through === null ? {} : { throughChapterIndex: Number(args.through) }),
        });
      case "book_text_search_shelf":
        return text.searchShelf({
          bookIds: args.bookIds as string[] | null,
          virtualVersions: args.virtualVersions as Record<string, string>,
          queries: args.queries as string[],
          limit: Number(args.limit),
        });
      case "book_text_fold_locales":
        return text.foldLocales(bookId, generation);
      case "book_text_search_candidates":
        return text.searchCandidates(bookId, generation, {
          needles: args.needles as { locale: string; text: string }[],
          scope: args.scope as [number, number][] | null,
          from: Number(args.from),
          want: Number(args.want),
        });
      // A headless search runs to its end at once; there is nothing in flight to cancel.
      case "book_text_cancel_search":
        return null;
      case "book_text_remove":
        return text.remove(bookId);
      default:
        throw new Error(`book text IPC: no command "${command}"`);
    }
  };
  return Object.assign(ipc, { store: text });
}
