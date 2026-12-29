import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { emptyBookStats } from "@/features/reader/lib/reading-stats";
import { readingStatsAtom } from "@/state/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import { monthChartShownAtom } from "../state/month-chart";
import { statsPlaceAtom } from "../state/stats-place";
import { StatsWorkspaceView } from "./StatsWorkspaceView";
import { freshStore, noMarks, sampleBooks, sampleMarks, sampleMonth, sampleStore } from "./stats.fixtures";

/**
 * The stats page: a year as twelve small calendars of the covers read each day,
 * and a month as a diary, with a calendar of its covers above it on request.
 *
 * The reading time comes from `readingStatsAtom` and what is shown from
 * `statsPlaceAtom`, so the stories seed both. The marks of the month are a
 * prop: the `StatsWorkspace` container reads them from the store, which only
 * the desktop app has.
 */
const meta = {
  title: "Interface/Stats/StatsWorkspace",
  component: StatsWorkspaceView,
  parameters: { layout: "fullscreen" },
  args: { books: sampleBooks, marks: noMarks, onOpenBook: () => {} },
} satisfies Meta<typeof StatsWorkspaceView>;

export default meta;
type Story = StoryObj<typeof meta>;

const sampleReading = seed(readingStatsAtom, sampleStore);
// The switch is remembered on the device: a story that has no chart says so.
const plain = seed(monthChartShownAtom, false);
const charted = seed(monthChartShownAtom, true);
const inMonth = seed(statsPlaceAtom, { period: sampleMonth, scroll: 0 });

export const Year: Story = {
  decorators: [withAtoms(sampleReading)],
};

/** The first year of the record: its months begin where the reading does. */
export const FirstYear: Story = {
  decorators: [
    withAtoms(
      sampleReading,
      seed(statsPlaceAtom, { period: Object.keys(sampleStore.tale!.daily).sort()[0]!.slice(0, 4), scroll: 0 }),
    ),
  ],
};

export const Month: Story = {
  args: { marks: sampleMarks },
  decorators: [withAtoms(sampleReading, inMonth, plain)],
};

/** The chart asked for: the calendar, its books, and a day told in words when it is pointed at. */
export const MonthWithChart: Story = {
  args: { marks: sampleMarks },
  decorators: [withAtoms(sampleReading, inMonth, charted)],
};

/** What was marked could not be read; the days are there all the same. */
export const MarksFailed: Story = {
  args: {
    marks: {
      ...noMarks,
      failure: { error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }) },
    },
  },
  decorators: [withAtoms(sampleReading, inMonth, plain)],
};

/** Two days of reading: a bare year, and a month of one book. */
export const JustStarted: Story = {
  args: { books: [{ ...sampleBooks[1]!, readingStatus: "reading", finishedAt: null, progressPercent: 8 }] },
  decorators: [withAtoms(seed(readingStatsAtom, freshStore), plain)],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(within(canvas.getByRole("navigation")).getAllByRole("button")[1]!);
    await expect((await canvas.findAllByRole("link", { name: /Walden/ }))[0]).toBeVisible();
  },
};

/** Books removed since they were read: their time is said once, at the foot, and in no figure above. */
export const RemovedBooks: Story = {
  args: { books: sampleBooks.slice(3) },
  decorators: [withAtoms(sampleReading, inMonth, plain)],
};

/** One day with more books than a page can show covers of, most of them opened for a moment. */
export const ManyBooksInADay: Story = {
  args: {
    books: Array.from({ length: 24 }, (_, index) => ({
      ...sampleBooks[index % sampleBooks.length]!,
      id: `many-${index}`,
      title: `${sampleBooks[index % sampleBooks.length]!.title} ${index + 1}`,
      readingStatus: "reading" as const,
      finishedAt: null,
    })),
  },
  decorators: [
    withAtoms(
      inMonth,
      charted,
      seed(
        readingStatsAtom,
        Object.fromEntries(
          Array.from({ length: 24 }, (_, index) => [
            `many-${index}`,
            { ...emptyBookStats(`many-${index}`), daily: { [`${sampleMonth}-04`]: index < 5 ? 1_500_000 : 40_000 } },
          ]),
        ),
      ),
    ),
  ],
};

/** Nothing read yet. */
export const Empty: Story = {
  decorators: [withAtoms(seed(readingStatsAtom, {}))],
};

/** The reading time could not be read when the app started. */
export const ReadingTimeFailed: Story = {
  args: {
    readingTime: {
      failure: { error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }) },
      retry: () => {},
    },
  },
  decorators: [withAtoms(seed(readingStatsAtom, {}))],
};
