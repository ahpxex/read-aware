import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { readingStatsAtom } from "@/state/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import { statsPlaceAtom } from "../state/stats-place";
import { StatsWorkspaceView } from "./StatsWorkspaceView";
import { freshStore, lastDay, noMarks, sampleBooks, sampleMarks, sampleStore } from "./stats.fixtures";

/**
 * The stats page: a month as a calendar of the covers read each day, and a year
 * as twelve piles of its books.
 *
 * The reading time comes from `readingStatsAtom` and what is shown from
 * `statsPlaceAtom`, so the stories seed both. The marks of the opened day are a
 * prop: the `StatsWorkspace` container reads them from the store, which only
 * the desktop app has.
 */
const meta = {
  title: "Interface/Stats/StatsWorkspace",
  component: StatsWorkspaceView,
  parameters: { layout: "fullscreen" },
  args: { books: sampleBooks, dayMarks: noMarks, onOpenBook: () => {} },
} satisfies Meta<typeof StatsWorkspaceView>;

export default meta;
type Story = StoryObj<typeof meta>;

const START = { view: "month", month: null, day: null, year: null, book: null } as const;

export const Month: Story = {
  decorators: [withAtoms(seed(readingStatsAtom, sampleStore))],
};

/** A day opened: its books, and what was marked on it. */
export const Day: Story = {
  args: { dayMarks: sampleMarks },
  decorators: [withAtoms(seed(readingStatsAtom, sampleStore), seed(statsPlaceAtom, { ...START, day: lastDay }))],
};

/** The marks of the day could not be read; its books are there all the same. */
export const DayMarksFailed: Story = {
  args: {
    dayMarks: {
      ...noMarks,
      failure: { error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }) },
    },
  },
  decorators: [withAtoms(seed(readingStatsAtom, sampleStore), seed(statsPlaceAtom, { ...START, day: lastDay }))],
};

export const Year: Story = {
  decorators: [withAtoms(seed(readingStatsAtom, sampleStore), seed(statsPlaceAtom, { ...START, view: "year" }))],
};

/** One book followed through the year: its volumes stand out in every pile. */
export const YearOfOneBook: Story = {
  decorators: [
    withAtoms(
      seed(readingStatsAtom, sampleStore),
      seed(statsPlaceAtom, { ...START, view: "year", book: "meditations" }),
    ),
  ],
};

/** Two days of reading: the month is nearly bare, and the year one thin book. */
export const JustStarted: Story = {
  args: { books: [{ ...sampleBooks[1]!, readingStatus: "reading", finishedAt: null, progressPercent: 8 }] },
  decorators: [withAtoms(seed(readingStatsAtom, freshStore))],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText(/41/)[0]).toBeVisible();
    await userEvent.click(canvas.getAllByRole("tab")[1]!);
    await expect(canvas.getAllByRole("button", { name: /Walden/ })[0]).toBeVisible();
  },
};

/** Books removed since they were read keep their days, under a blank cover. */
export const RemovedBooks: Story = {
  args: { books: sampleBooks.slice(3) },
  decorators: [withAtoms(seed(readingStatsAtom, sampleStore))],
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
