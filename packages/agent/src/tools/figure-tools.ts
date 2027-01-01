/**
 * Figures in a reply. `draw_figure` takes what a figure says and the host draws
 * it; `present_book_image` puts an illustration the book already has into the
 * reply. Both hand the figure over in the result's details, which thread.ts
 * turns into a `figure` chunk where the tool was called.
 *
 * When to draw is stated here, in the tool's own description, as the web tools
 * state theirs; the figures eval suite holds it to that.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  clipText,
  DRAWN_FIGURE_KINDS,
  FIGURE_CURVE_SHAPES,
  normalizeBookImageQuery,
  offsetOf,
  type BookImageQuery,
  type Figure,
  type FigureSource,
  type Id,
} from "@read-aware/core";
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { ChapterRef, RuntimeDeps } from "../ports";
import { stripEmoji } from "../runtime/emoji";
import { chapterLayout } from "../runtime/reading-position";
import type { ThreadScope } from "../thread-scope";
import { recoverImageSource } from "./book-image-tools";
import { normalizeBookIdParam, resolveBookId } from "./current-book";
import {
  figureFromInput,
  FIGURE_ITEMS,
  FIGURE_TEXT,
  MAX_FIGURE_LINKS,
  type FigureInput,
  type FigureItemInput,
  type FigureLinkInput,
} from "./figure-input";
import { labelsInAnotherScript } from "./figure-language";
import { BEYOND_READER_POSITION, readingFence } from "./spoiler-access";
import type { AgentTurnState } from "./turn-state";

export const DRAW_FIGURE_TOOL = "draw_figure";
export const PRESENT_BOOK_IMAGE_TOOL = "present_book_image";
/** Beyond this a reply is a slide deck; the description asks for one unless the reader wants more. */
export const MAX_FIGURES_PER_REPLY = 3;
/** Enough of a paragraph's opening to find it again in its chapter. */
const QUOTE_CHARS = 80;

export interface FigureToolDetails {
  figure: Figure;
}
/** thread.ts's structural guard for a figure in a tool result's details. */
export function figureFromToolDetails(details: unknown): Figure | undefined {
  if (!details || typeof details !== "object") return undefined;
  const figure = (details as { figure?: unknown }).figure;
  return figure && typeof figure === "object" && typeof (figure as Figure).title === "string"
    ? (figure as Figure)
    : undefined;
}

type Coordinates = Pick<FigureItemInput, "bookId" | "chapterIndex" | "paragraph">;
type Chapter = {
  ref: ChapterRef;
  /** How many there are; absent while the chapter's text is not read yet. */
  paragraphs?: number;
  paragraph(index: number): { start: number; quote: string } | undefined;
};

/**
 * The places a figure's items name, read once per chapter. An item that names
 * no chapter has no place and cannot be pressed; one that names a chapter or
 * paragraph the book does not have, or the reader has not reached, is refused.
 */
async function sourcesOf(
  scope: ThreadScope,
  deps: RuntimeDeps,
  state: AgentTurnState | undefined,
  defaultBook: string | undefined,
  places: readonly Coordinates[],
): Promise<(at: Coordinates) => FigureSource | undefined> {
  const bookOf = (at: Coordinates): Id => resolveBookId(scope, normalizeBookIdParam(at.bookId) ?? defaultBook);
  const key = (bookId: string, chapterIndex: number) => `${bookId}\n${chapterIndex}`;
  const tocs = new Map<string, Promise<ChapterRef[]>>();
  const chapters = new Map<string, Promise<Chapter | undefined>>();
  for (const at of places) {
    if (at.chapterIndex === undefined) continue;
    const bookId = bookOf(at);
    const { chapterIndex } = at;
    if (chapters.has(key(bookId, chapterIndex))) continue;
    let toc = tocs.get(bookId);
    if (!toc) tocs.set(bookId, (toc = deps.bookText.getToc(bookId)));
    chapters.set(
      key(bookId, chapterIndex),
      (async () => {
        const ref = (await toc).find((entry) => entry.index === chapterIndex);
        if (!ref) return undefined;
        const text = await deps.bookText.getChapterText(bookId, chapterIndex);
        if (text === undefined) return { ref, paragraph: () => undefined };
        const layout = await chapterLayout(deps.bookText, bookId, chapterIndex, text);
        return {
          ref,
          paragraphs: layout.paragraphs.length,
          paragraph: (index) => {
            if (index >= layout.paragraphs.length) return undefined;
            const start = offsetOf(layout, text.length, { paragraph: index, sentence: 0 });
            const end = layout.paragraphs[index + 1] ?? text.length;
            return { start, quote: clipText(text.slice(start, end), QUOTE_CHARS).trim() };
          },
        };
      })(),
    );
  }
  const loaded = new Map(await Promise.all([...chapters].map(async ([at, chapter]) => [at, await chapter] as const)));
  return (at) => {
    if (at.chapterIndex === undefined) return undefined;
    const bookId = bookOf(at);
    const { chapterIndex } = at;
    const chapter = loaded.get(key(bookId, chapterIndex));
    if (!chapter)
      throw new Error(`chapterIndex ${chapterIndex} is not in the book. Copy it from a tool result, or leave it out.`);
    const paragraph = at.paragraph === undefined ? undefined : chapter.paragraph(at.paragraph);
    // A chapter whose text is not there cannot say how many it has; one that is there can.
    if (at.paragraph !== undefined && chapter.paragraphs !== undefined && !paragraph)
      throw new Error(
        `chapterIndex ${chapterIndex} has no paragraph ${at.paragraph}; it has ${chapter.paragraphs}, from 0. Copy it from a tool result, or leave it out.`,
      );
    const fence = readingFence(scope, state, bookId);
    if (fence && chapterIndex > fence.throughChapterIndex) {
      const reached = chapterIndex === fence.readerChapterIndex ? fence.readerChapterThrough : undefined;
      if (reached === undefined || (paragraph && paragraph.start >= reached))
        throw new Error(
          `An item at chapterIndex ${chapterIndex}${at.paragraph === undefined ? "" : `, paragraph ${at.paragraph}`} is ${BEYOND_READER_POSITION} Leave such items out entirely.`,
        );
    }
    return {
      bookId,
      chapterIndex,
      ...(chapter.ref.title ? { chapterTitle: chapter.ref.title } : {}),
      ...(paragraph?.quote ? { quote: paragraph.quote } : {}),
    };
  };
}

const place = {
  chapterIndex: opt(int({ minimum: 0 })),
  paragraph: opt(int({ minimum: 0 })),
};
const axis = (description: string) =>
  opt(obj({ name: opt(str()), low: opt(str()), high: opt(str()) }, { description }));

export function buildFigureTools(scope: ThreadScope, deps: RuntimeDeps, state?: AgentTurnState): AgentTool[] {
  const counted: Pick<AgentTurnState, "figures" | "figureLanguageAsked"> = state ?? { figures: 0 };
  const show = (figure: Figure, ack: Record<string, unknown>) => {
    counted.figures = (counted.figures ?? 0) + 1;
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            shown: true,
            ...ack,
            note: "The reader sees it here, between your paragraphs. Do not say again what is in it, nor mention it; go on with what it cannot say, or stop.",
          }),
        },
      ],
      details: { figure } satisfies FigureToolDetails,
    };
  };
  const room = () => {
    if ((counted.figures ?? 0) >= MAX_FIGURES_PER_REPLY)
      throw new Error(`This reply already has ${MAX_FIGURES_PER_REPLY} figures. Say the rest in words.`);
  };
  return [
    {
      name: DRAW_FIGURE_TOOL,
      label: "Draw a figure",
      executionMode: "sequential",
      description: `Draw a figure inside your reply. You give what is in it; the app draws it. Pressing an item goes to its place in the book.
Draw when the reader asks for one (a mind map, timeline, diagram, chart), or when what they asked about itself has one of these shapes with four or more items, which prose would leave them to hold in their head. The figure then takes the place of a list or table:
- relations: how several people (or concepts) stand to one another. items = who, at most ${FIGURE_ITEMS.relations.max}; links = {from, to, label}, lines without arrows between items' texts, at most ${MAX_FIGURE_LINKS}; main = the one asked about.
- timeline: events spread over days, years or chapters. items in order: when, text, detail.
- map: how an argument, a chapter or a book divides, or its kinds of something. title = the whole; items in reading order with depth 1-3, at most ${FIGURE_ITEMS.map.max}.
- flow: what leads to what over several steps, forks or loops. items = steps; links = every {from, to, label}; none when steps simply follow one another.
- bars: one measure across several things, when the amounts are the question. items: text, value; unit.
- trend: one measure over time. items: when, value, line (when there are several); unit.
- curves: a relation the text argues as a graph, such as supply and demand; no numbers, two items are enough. items: text, shape, shift for a curve that moved; x.name, y.name; links = crossings and their labels.
- matrix: four kinds told apart by two yes-or-no questions, such as urgent or not and important or not. items: text, x and y each low or high; x and y = {name, low, high}.
Do not draw for one fact, person, word or passage; an opinion, a recommendation or other advice, even when numbers support it; talk; a chapter retold; a comparison on three or more attributes (write a Markdown table); or when they want it short. When in doubt, use words. One figure per reply unless they ask for more.
Draw before you write that part. What the figure says, do not also say in prose, a list or a table, before or after it: write what it means and why. Do not talk about the figure itself.
Labels, not sentences: an item at most ${FIGURE_TEXT.text} letters or ${FIGURE_TEXT.text / 2} Chinese characters, a person ${FIGURE_TEXT.name} or ${FIGURE_TEXT.name / 2}, a link ${FIGURE_TEXT.link} or ${FIGURE_TEXT.link / 2}. Write them in the reply's language, translating the book's words; names as this edition spells them. Items come from retrieved text or the reader's own data; numbers exactly as there, never estimated. Leave out what lies past the reader's position. Give each item the chapterIndex and paragraph of the result it came from.`,
      parameters: obj({
        kind: oneOf([...DRAWN_FIGURE_KINDS]),
        title: str({ maxLength: FIGURE_TEXT.title * 2, description: "A few words" }),
        items: arr(
          obj({
            text: opt(str()),
            detail: opt(str()),
            depth: opt(int({ minimum: 1, maximum: 3 })),
            when: opt(str()),
            value: opt(num()),
            line: opt(str()),
            main: opt(bool()),
            shape: opt(oneOf([...FIGURE_CURVE_SHAPES])),
            shift: opt(oneOf(["left", "right", "up", "down"])),
            x: opt(oneOf(["low", "high"])),
            y: opt(oneOf(["low", "high"])),
            bookId: opt(str()),
            ...place,
          }),
          { minItems: 1 },
        ),
        links: opt(arr(obj({ from: str(), to: str(), label: opt(str()), ...place }))),
        unit: opt(str({ description: 'e.g. "%", "$", "hours"' })),
        x: axis("Horizontal axis"),
        y: axis("Vertical axis"),
        bookId: opt(str({ description: "Defaults to the current book" })),
      }),
      execute: async (_id, params) => {
        room();
        const input = params as FigureInput;
        const named: (FigureItemInput | FigureLinkInput)[] = [...(input.items ?? []), ...(input.links ?? [])];
        const source = await sourcesOf(scope, deps, state, normalizeBookIdParam(input.bookId), named);
        const figure = figureFromInput(input, source);
        const foreign = counted.figureLanguageAsked ? [] : labelsInAnotherScript(input, state?.question);
        if (foreign.length) {
          counted.figureLanguageAsked = true;
          throw new Error(
            `The reader did not write in the language of these labels: ${foreign.join(", ")}. Translate the title and the labels into the language of your reply. If that is already their language, draw it again as it is.`,
          );
        }
        return show(figure, {
          kind: figure.kind,
          items: input.items.length,
          withPlace: named.filter((item) => item.chapterIndex !== undefined).length,
        });
      },
    },
    {
      name: PRESENT_BOOK_IMAGE_TOOL,
      label: "Show a book illustration",
      executionMode: "sequential",
      description:
        "Put one of the book's own illustrations, maps or diagrams into your reply, at full width, when the reader asks to see it or your answer is about it. First list_book_images; copy its image descriptor unchanged. The reader can enlarge it and go to its page. Stays behind the reading fence. You have not seen the picture: use read_book_image first if your answer says what is in it.",
      parameters: obj({
        image: obj({
          bookId: str({ minLength: 1, maxLength: 512 }),
          contentVersion: str({ minLength: 1, maxLength: 256 }),
          sectionIndex: int({ minimum: 0 }),
          index: int({ minimum: 0 }),
        }),
        caption: str({ maxLength: 120, description: "What it is, in a few words, in the reply's language" }),
      }),
      execute: async (_id, params, signal) => {
        room();
        const { image: raw, caption } = params as BookImageQuery & { caption: string };
        const { image } = normalizeBookImageQuery({ image: raw });
        if (scope.kind === "book" && image.bookId !== scope.bookId)
          throw new Error("That image belongs to another book. Use list_book_images without bookId for this one.");
        const fence = readingFence(scope, state, image.bookId);
        // Asking for the one entry again checks the version, the fence and that the picture is there.
        const page = await recoverImageSource(scope, image.bookId, () =>
          deps.bookText.listImages(
            {
              bookId: image.bookId,
              contentVersion: image.contentVersion,
              sectionIndex: image.sectionIndex,
              offset: image.index,
              limit: 1,
              ...(fence ? { throughChapterIndex: fence.throughChapterIndex } : {}),
            },
            signal,
          ),
        );
        const found = page.items[0];
        if (!found) throw new Error("That image is not in the section. Copy a descriptor from list_book_images.");
        const title = stripEmoji(caption).replace(/\s+/g, " ").trim() || found.alt;
        if (!title) throw new Error("caption is missing.");
        const at = found.location?.cfi
          ? await deps.bookText.locate?.(image.bookId as Id, { cfi: found.location.cfi }, signal)
          : undefined;
        const chapter =
          at && (await deps.bookText.getToc(image.bookId as Id)).find((c) => c.index === at.start.chapterIndex);
        return show(
          {
            kind: "picture",
            title,
            image,
            ...(chapter?.title ? { place: chapter.title } : {}),
            ...(found.location ? { location: found.location } : {}),
          },
          chapter?.title ? { place: chapter.title } : {},
        );
      },
    },
  ];
}
