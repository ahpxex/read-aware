import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { readingStatsAtom } from "@/state/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { useColophon } from "../hooks/useColophon";
import { emptyHourBuckets } from "../lib/reading-stats";
import { BookEndPageView } from "./BookEndPageView";

type Reading = {
  title: string;
  author: string;
  /** The language tag of the file. */
  tag: string | null;
  begun: string | null;
  finishedOn: string;
  hours: number;
  days: number;
  highlights: number;
  notes: number;
};

const ID = "book-ended";

const bookOf = ({ title, author, finishedOn }: Reading, finished: boolean): LibraryBook => ({
  id: ID,
  title,
  author,
  format: "epub",
  fileName: "book.epub",
  mimeType: "application/epub+zip",
  fileSize: 1_480_000,
  coverUrl: null,
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  fileLocal: true,
  annotationCount: 0,
  coverVersion: null,
  createdAt: "2026-01-02T09:00:00.000Z",
  updatedAt: "2026-06-28T19:00:00.000Z",
  lastOpenedAt: "2026-06-28T19:00:00.000Z",
  progressPercent: 100,
  readingStatus: finished ? "finished" : "reading",
  finishedAt: finished ? `${finishedOn}T12:00:00.000Z` : null,
  progress: null,
});

const marksOf = ({ highlights, notes }: Reading): Annotation[] =>
  Array.from({ length: highlights + notes }, (_, index) => {
    const mark = {
      id: `m${index}`,
      bookId: ID,
      cfiRange: `epubcfi(/6/${index}!/4/2)`,
      chapterHref: null,
      text: "…",
      createdAt: "2026-06-20T10:00:00.000Z",
      updatedAt: "2026-06-20T10:00:00.000Z",
    };
    return index < highlights
      ? { ...mark, type: "highlight", color: "yellow" }
      : { ...mark, type: "note", content: "…" };
  });

function statsOf({ begun, finishedOn, hours, days }: Reading) {
  const end = new Date(`${finishedOn}T12:00:00`);
  const daily = Object.fromEntries(
    Array.from({ length: days }, (_, back) => {
      const day = new Date(end.getFullYear(), end.getMonth(), end.getDate() - back);
      const key = [day.getFullYear(), day.getMonth() + 1, day.getDate()]
        .map((n) => String(n).padStart(2, "0"))
        .join("-");
      return [key, (hours * 3_600_000) / days];
    }),
  );
  return {
    [ID]: {
      bookId: ID,
      firstStartedAt: begun ? new Date(`${begun}T09:00:00`).getTime() : null,
      lastReadAt: end.getTime(),
      totalMs: hours * 3_600_000,
      daily,
      byHour: emptyHourBuckets(),
    },
  };
}

/** The colophon as the reader's own hook writes it, on the page without its loading. */
function Ended({
  reading,
  tag,
  ...view
}: Omit<Parameters<typeof BookEndPageView>[0], "title" | "colophon" | "marks"> & { reading: Reading; tag?: string }) {
  const marks = marksOf(reading);
  const colophon = useColophon(bookOf(reading, view.finished), tag ?? reading.tag, view.finished, marks);
  return <BookEndPageView {...view} title={reading.title} colophon={colophon} marks={marks.length} />;
}

const reading = (over: Partial<Reading> & Pick<Reading, "title" | "author" | "tag">): Reading => ({
  begun: "2026-10-08",
  finishedOn: "2026-12-01",
  hours: 14 + 1 / 3,
  days: 23,
  highlights: 37,
  notes: 12,
  ...over,
});

/**
 * The page after a book's last one: its colophon, in the book's own language and
 * in the form that language's printers gave it, whatever language the app is in.
 * Below it, in the app's language, what there is to do with a book just read.
 *
 * It lives inside the reader and has the page color of the book.
 */
const meta = {
  title: "Interface/Reader/BookEndPage",
  component: Ended,
  parameters: { layout: "fullscreen" },
  args: {
    reading: reading({ title: "边城", author: "沈从文", tag: "zh-CN" }),
    theme: "light",
    leaving: false,
    finished: true,
    marksError: null,
    onRetryMarks: () => {},
    onLeft: () => {},
    onDeclareFinished: () => {},
    onBack: () => {},
    onCloseReader: () => {},
    onOpenMarks: () => {},
    onTalk: () => {},
  },
  decorators: [
    (Story) => (
      <div className="relative h-dvh w-full overflow-hidden">
        <Story />
      </div>
    ),
    (Story, context) => withAtoms(seed(readingStatsAtom, statsOf(context.args.reading)))(Story, context),
  ],
} satisfies Meta<typeof Ended>;

export default meta;
type Story = StoryObj<typeof meta>;

const of = (title: string, author: string, tag: string | null, over: Partial<Reading> = {}): Story => ({
  args: { reading: reading({ title, author, tag, ...over }) },
});

export const SimplifiedChinese: Story = {};
export const TraditionalChinese = of("呼蘭河傳", "蕭紅", "zh-TW");
export const Japanese = of("こころ", "夏目漱石", "ja");
export const Korean = of("메밀꽃 필 무렵", "이효석", "ko");
export const English = of("The Great Gatsby", "F. Scott Fitzgerald", "en-US");
export const French = of("Madame Bovary", "Gustave Flaubert", "fr");
export const German = of("Die Verwandlung", "Franz Kafka", "de");
export const Russian = of("Преступление и наказание", "Фёдор Достоевский", "ru");
export const Spanish = of("Niebla", "Miguel de Unamuno", "es");
export const Italian = of("Il fu Mattia Pascal", "Luigi Pirandello", "it");
export const Portuguese = of("Dom Casmurro", "Machado de Assis", "pt-BR");

/** A language the app has no words in: the reader's own, or English. */
export const Dutch = of("De ontdekking van de hemel", "Harry Mulisch", "nl");

/** A long title takes more than one column, and a smaller size. */
export const LongChineseTitle = of("置身事内：中国政府与经济发展", "兰小欢", "zh");
export const LongTitle = of(
  "The Strange Case of Dr. Jekyll and Mr. Hyde, and Other Tales of Terror from the Old Town of Edinburgh",
  "Robert Louis Stevenson",
  "en",
);
export const Translated = of("百年孤独", "[哥伦比亚] 加西亚·马尔克斯 著；范晔 译", "zh");

/** A PDF: no language of its own, no author, read in one sitting, nothing marked. */
export const ShortPdf = of("Field Notes", "", null, {
  begun: "2026-12-01",
  hours: 0.6,
  days: 1,
  highlights: 0,
  notes: 0,
});

/** Synced from another device before its reading time was: there is only the day. */
export const LittleKnown = of("边城", "沈从文", "zh", { begun: null, hours: 0, days: 0, highlights: 0, notes: 0 });

/** The reader said they are not done with it. */
export const NotFinished: Story = { args: { finished: false } };

export const MarksUnread: Story = {
  args: {
    reading: reading({ title: "边城", author: "沈从文", tag: "zh-CN", highlights: 0, notes: 0 }),
    marksError: { error: new AppError(ERR_DB_LOCKED, "database is locked") },
  },
};

export const OnDarkPaper: Story = { args: { theme: "dark" } };
export const OnWarmPaper: Story = { args: { ...English.args, theme: "warm" } };
