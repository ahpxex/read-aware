import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { readingStatsAtom } from "../../../state/ui";
import { seed, withAtoms } from "../../../story-support/atoms";
import { emptyHourBuckets } from "../../reader/lib/reading-stats";
import { BookDetailsDialogView, type BookDetailsDialogViewProps } from "./BookDetailsDialogView";
import { book, marksState } from "./book-dialogs.fixtures";
import type { BookMetadataState } from "../hooks/useBookMetadata";

/** A book whose file named its series and publisher, the user rated and tagged it, and a provider added its score. */
const metadataState = (overrides: Partial<BookMetadataState> = {}): BookMetadataState => ({
  record: {
    bookId: book.id,
    rating: 4.5,
    tags: ["Science fiction", "To reread"],
    extractedVersion: 1,
    fields: [
      { field: "series", value: "Dune Chronicles", source: "file", candidates: [] },
      { field: "seriesIndex", value: 1, source: "file", candidates: [] },
      { field: "publisher", value: "Chilton Books", source: "user", candidates: [] },
      { field: "published", value: "1965-08-01", source: "file", candidates: [] },
      { field: "language", value: "en", source: "file", candidates: [] },
      { field: "identifiers", value: [{ scheme: "isbn", value: "9780441172719" }], source: "file", candidates: [] },
      { field: "contributors", value: [{ name: "Ann Lee", role: "trl" }], source: "file", candidates: [] },
      { field: "subjects", value: ["Ecology", "Politics"], source: "file", candidates: [] },
      {
        field: "description",
        value:
          "Set on the desert planet Arrakis, Dune is the story of Paul Atreides, heir to a noble family tasked with ruling an inhospitable world where the only thing of value is the spice melange. A stunning blend of adventure and mysticism, environmentalism and politics.",
        source: "file",
        candidates: [],
      },
      { field: "open-library.rating", value: 4.2, source: "plugin:open-library", candidates: [] },
    ],
  },
  loading: false,
  loadFailure: null,
  retry: () => {},
  tagSuggestions: ["Science fiction", "History", "To reread"],
  saving: false,
  saveFields: async () => true,
  setRating: () => {},
  setTags: () => {},
  lookingUp: null,
  lookUp: () => {},
  ...overrides,
});

/** 14h 20m of reading against this book, so the stat strip isn't all zeroes. */
const withReadingTime = withAtoms(
  seed(readingStatsAtom, {
    [book.id]: {
      bookId: book.id,
      firstStartedAt: Date.UTC(2026, 0, 2),
      lastReadAt: Date.UTC(2026, 5, 28),
      totalMs: 51_600_000,
      daily: { "2026-06-28": 3_600_000 },
      byHour: emptyHourBuckets(),
    },
  }),
);

/**
 * Book details from the shelf. No visible title — the cover and the book's own
 * title say what this is. The highlight and note counts open a second page in
 * the same dialog that lists, filters and searches the book's marks; a row
 * there opens the book at the passage.
 *
 * The `BookDetailsDialog` container observes the marks from the desktop
 * store, so these stories render the view with the marks handed in.
 */
const meta = {
  title: "Interface/Shelf/BookDetailsDialog",
  component: BookDetailsDialogView,
  parameters: { layout: "fullscreen" },
  args: { book, open: true, onClose: () => {}, marks: marksState() },
  decorators: [withReadingTime],
} satisfies Meta<typeof BookDetailsDialogView>;

export default meta;
type Story = StoryObj<typeof meta>;

const page = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

/**
 * The page once the dialog has finished appearing. The dialog focuses itself
 * when its entrance becomes visible; a click before that has the focus it
 * moves taken back, which no reader is fast enough to see but a play function is.
 */
const settled = async (canvasElement: HTMLElement) => {
  const body = page(canvasElement);
  await waitFor(() => expect(body.getByRole("dialog", { name: "Book details" })).toHaveFocus());
  return body;
};

/**
 * Asserts the page's scrolling region spans the dialog wall to wall, so its
 * scrollbar sits at the border rather than a padding's width inside it.
 */
const scrollsToDialogEdge = async (body: ReturnType<typeof page>) => {
  const dialog = body.getByRole("dialog", { name: "Book details" });
  const scroller = dialog.querySelector(".ra-scrollarea");
  if (!scroller) throw new Error("The page has no scrolling region");
  const panel = dialog.getBoundingClientRect();
  const region = scroller.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(dialog).borderRightWidth);
  await expect(Math.abs(panel.right - border - region.right)).toBeLessThan(1);
  await expect(Math.abs(region.left - panel.left - border)).toBeLessThan(1);
};

/** Details, read-only: no `onUpdateMetadata`, so no Edit action is offered. */
export const Details: Story = {};

/** With metadata editing available — the case the shelf actually uses. */
export const DetailsEditable: Story = {
  args: { onUpdateMetadata: () => {} },
};

/** The inline title/author form, for correcting auto-detected metadata. */
export const DetailsEditing: Story = {
  args: { onUpdateMetadata: () => {} },
  play: async ({ canvasElement }) => {
    await userEvent.click(await page(canvasElement).findByRole("button", { name: "Edit" }));
  },
};

const withProvider = {
  extensionFields: { "open-library.rating": { label: "Open Library rating", type: "rating", max: 5 } },
  providerName: () => "Open Library",
  providers: [{ pluginId: "open-library", name: "Open Library" }],
} satisfies Partial<Story["args"]>;

/**
 * Stars and tags beside the cover, with the title and author; everything the
 * sources describe waits behind the format line, which glimpses the
 * publisher, date and language.
 */
export const WithMetadata: Story = {
  args: { onUpdateMetadata: () => {}, metadata: metadataState(), ...withProvider },
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await body.findByRole("button", { name: /^Information/ });
    await waitFor(() =>
      expect(
        body.getByRole("button", { name: /^Information: .* · Chilton Books · 1965-08-01 · English$/ }),
      ).toBeVisible(),
    );
    await expect(body.getByRole("slider", { name: "Your rating" })).toBeInTheDocument();
    await expect(body.getByRole("combobox", { name: "Tags" })).toBeInTheDocument();
    await expect(body.queryByText("Ecology")).toBeNull();
    await expect(body.queryByText(/desert planet Arrakis/)).toBeNull();
  },
};

/** The reader chose this cover: its menu offers a new image or the automatic cover. */
export const ChosenCover: Story = {
  args: {
    onUpdateMetadata: () => {},
    metadata: metadataState(),
    cover: { chosen: true, busy: false, choose: () => {}, reset: () => {} },
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: "Change cover" }));
  },
};

/** Editing with the book's information: the author sort name sits under the authors. */
export const EditingInformation: Story = {
  args: {
    book: { ...book, authorSort: "Nabokov, Vladimir" },
    onUpdateMetadata: () => {},
    metadata: metadataState(),
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(await page(canvasElement).findByRole("button", { name: "Edit" }));
    await expect(await page(canvasElement).findByDisplayValue("Nabokov, Vladimir")).toBeInTheDocument();
  },
};

/**
 * The information page: every resolved field with where it came from, the
 * subjects, the whole description and the lookups; focus lands on the way back.
 */
export const InformationPage: Story = {
  args: {
    book: { ...book, authorSort: "Nabokov, Vladimir" },
    onUpdateMetadata: () => {},
    metadata: metadataState(),
    ...withProvider,
  },
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /^Information/ }));
    const back = await body.findByRole("button", { name: "Back to book details" });
    await waitFor(() => expect(back).toHaveFocus());
    await waitFor(() => expect(body.getByText("9780441172719")).toBeVisible());
    await waitFor(() => expect(body.getByText("Ecology")).toBeVisible());
    await waitFor(() => expect(body.getByText(/A stunning blend of adventure/)).toBeVisible());
    await waitFor(() => expect(body.getByRole("button", { name: "Look up with Open Library" })).toBeVisible());
  },
};

/** Back returns to the details with focus on the format line that opened the page. */
export const BackFromInformation: Story = {
  args: { metadata: metadataState(), ...withProvider },
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /^Information/ }));
    await userEvent.click(await body.findByRole("button", { name: "Back to book details" }));
    await waitFor(() => expect(body.getByRole("button", { name: /^Information/ })).toHaveFocus());
  },
};

/**
 * A provider that found a lot: only the fields scroll, between the way back
 * and the lookups, however long the description runs, and they scroll to the
 * dialog's edge.
 */
export const LongInformation: Story = {
  args: {
    metadata: metadataState({
      record: {
        ...metadataState().record!,
        fields: [
          ...metadataState().record!.fields.filter(
            (field) => field.field !== "description" && field.field !== "contributors",
          ),
          {
            field: "contributors",
            value: [
              { name: "Ann Lee", role: "trl" },
              { name: "Brian Herbert", role: "edt" },
              { name: "John Schoenherr", role: "ill" },
              { name: "Simon Vance", role: "nrt" },
            ],
            source: "plugin:open-library",
            candidates: [],
          },
          {
            field: "description",
            value: Array.from(
              { length: 12 },
              (_, index) =>
                `Part ${index + 1}. Set on the desert planet Arrakis, Dune is the story of Paul Atreides, heir to a noble family tasked with ruling an inhospitable world where the only thing of value is the spice melange.`,
            ).join("\n\n"),
            source: "plugin:open-library",
            candidates: [],
          },
        ],
      },
    }),
    ...withProvider,
  },
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /^Information/ }));
    await waitFor(() => expect(body.getByRole("button", { name: "Look up with Open Library" })).toBeVisible());
    await expect(body.getByRole("button", { name: "Back to book details" })).toBeVisible();
    await scrollsToDialogEdge(body);
  },
};

/** Book details whose lookup lands: the provider's values arrive and the title is corrected underneath. */
function LookupLands(props: BookDetailsDialogViewProps) {
  const [record, setRecord] = useState(props.metadata!.record!);
  const [title, setTitle] = useState(props.book.title);
  return (
    <BookDetailsDialogView
      {...props}
      book={{ ...props.book, title }}
      metadata={{
        ...props.metadata!,
        record,
        lookUp: () => {
          setRecord((current) => ({
            ...current,
            fields: [
              ...current.fields,
              { field: "subtitle", value: "A Poem in Four Cantos", source: "plugin:open-library", candidates: [] },
            ],
          }));
          setTitle("Pale Fire: A Novel");
        },
      }}
    />
  );
}

/** A lookup that lands while the information page is open keeps the reader there. */
export const LookupOnInformationPage: Story = {
  args: { metadata: metadataState(), ...withProvider },
  render: (args) => <LookupLands {...args} />,
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /^Information/ }));
    await userEvent.click(await body.findByRole("button", { name: "Look up with Open Library" }));
    await waitFor(() => expect(body.getByText("A Poem in Four Cantos")).toBeVisible());
    await expect(body.getByRole("button", { name: "Back to book details" })).toBeInTheDocument();
  },
};

/** Nothing described yet, but a provider can look the book up: the line still opens the page, which says so. */
export const NoInformationWithProvider: Story = {
  args: { metadata: metadataState({ record: { ...metadataState().record!, fields: [] } }), ...withProvider },
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /^Information/ }));
    await body.findByText("Nothing more is known about this book yet.");
    await waitFor(() => expect(body.getByRole("button", { name: "Look up with Open Library" })).toBeVisible());
  },
};

/**
 * Nothing described and nothing to look it up with: no row. A file's own
 * bookkeeping id and an uninstalled provider's field count as nothing.
 */
export const NoInformation: Story = {
  args: {
    metadata: metadataState({
      record: {
        ...metadataState().record!,
        fields: [
          { field: "identifiers", value: [{ scheme: "uuid", value: "urn:uuid:1" }], source: "file", candidates: [] },
          { field: "douban.rating", value: 8.1, source: "plugin:douban", candidates: [] },
        ],
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await body.findByRole("slider", { name: "Your rating" });
    await expect(body.queryByRole("button", { name: /^Information/ })).toBeNull();
  },
};

/** Editing every standard field; a field the user edited offers its automatic value back. */
export const MetadataEditing: Story = {
  args: { onUpdateMetadata: () => {}, metadata: metadataState() },
  play: async ({ canvasElement }) => {
    await userEvent.click(await page(canvasElement).findByRole("button", { name: "Edit" }));
    await page(canvasElement).findByRole("button", { name: "Use the automatic value" });
  },
};

/** The information could not be read: the section says so and offers retry when it may help. */
export const MetadataFailed: Story = {
  args: {
    metadata: metadataState({ record: null, loadFailure: { body: "The library could not be read.", retryable: true } }),
  },
};

/** No highlights or notes yet: the counts read 0 and open nothing. */
export const NoMarks: Story = {
  args: { marks: marksState({ marks: [] }) },
  play: async ({ canvasElement }) => {
    await page(canvasElement).findByText("Highlights");
    await expect(page(canvasElement).queryByRole("button", { name: /Highlights/ })).toBeNull();
  },
};

/** The marks are still loading: the counts are unknown, not zero. */
export const MarksLoading: Story = {
  args: { marks: marksState({ marks: [], isLoading: true }) },
};

/** The marks could not be read: the counts show "-" and the failure says so. */
export const MarksFailed: Story = {
  args: { marks: marksState({ marks: [], loadFailed: true, loadErrorCode: "annotations/observation-failed" }) },
};

/** No cover extracted: the generated placeholder stands in. */
export const DetailsWithoutCover: Story = {
  args: { book: { ...book, coverUrl: null } },
};

/** An unopened book — progress reads "not started" rather than 0%. */
export const DetailsNotStarted: Story = {
  args: {
    book: { ...book, progressPercent: 0, readingStatus: "unread", progress: null },
  },
};

/** Long titles and authors wrap instead of overflowing the identity column. */
export const DetailsLongMetadata: Story = {
  args: {
    book: {
      ...book,
      title: "The Annals of the Former World: A Geological History of North America",
      author: "John Angus McPhee, with additional notes by the editors",
    },
  },
};

/**
 * The highlight count opens the marks page on the highlights, grouped by
 * chapter; focus lands on the way back. The list runs to the dialog's edges.
 */
export const HighlightsPage: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Highlights/ }));
    const back = await body.findByRole("button", { name: "Back to book details" });
    await waitFor(() => expect(back).toHaveFocus());
    await waitFor(() => expect(body.getByText("Commentary")).toBeVisible());
    await expect(body.queryByText(/Kinbote reads himself/)).toBeNull();
    await scrollsToDialogEdge(body);
  },
};

/** The notes count opens the same page filtered to notes. */
export const NotesPage: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Notes/ }));
    await waitFor(() => expect(body.getByText(/Kinbote reads himself/)).toBeVisible());
    await expect(body.queryByText(/waxwing slain/)).toBeNull();
  },
};

/** Searching the passages and the note text; switching to All widens the filter. */
export const SearchingMarks: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Highlights/ }));
    await userEvent.click(await body.findByRole("button", { name: "All" }));
    await userEvent.click(body.getByRole("button", { name: "Search highlights and notes" }));
    await userEvent.type(body.getByRole("searchbox", { name: "Search highlights and notes" }), "message");
    await waitFor(() => expect(body.getByText(/scribbled in the dark/)).toBeVisible());
    await expect(body.queryByText(/waxwing slain/)).toBeNull();
  },
};

/** A search with no hits says so instead of showing an empty list. */
export const NoSearchMatches: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Highlights/ }));
    await userEvent.click(await body.findByRole("button", { name: "Search highlights and notes" }));
    await userEvent.type(body.getByRole("searchbox", { name: "Search highlights and notes" }), "Zembla");
    await waitFor(() => expect(body.getByText("Nothing matches “Zembla”.")).toBeVisible());
  },
};

/** Without the book's contents the marks still list, newest first, ungrouped. */
export const MarksWithoutChapters: Story = {
  args: { marks: marksState({ chapters: [] }) },
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Highlights/ }));
    await waitFor(() => expect(body.getByText(/waxwing slain/)).toBeVisible());
    await expect(body.queryByText("Commentary")).toBeNull();
  },
};

/** Back returns to the details with focus on the count that was opened. */
export const BackToDetails: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Notes/ }));
    await userEvent.click(await body.findByRole("button", { name: "Back to book details" }));
    await waitFor(() => expect(body.getByRole("button", { name: /Notes/ })).toHaveFocus());
  },
};

/**
 * Search is an icon at the end of the filter row; it opens a field in its
 * place. Escape closes the search — clearing it — without closing the dialog,
 * and focus returns to the icon.
 */
export const SearchOpensAndCloses: Story = {
  play: async ({ canvasElement }) => {
    const body = await settled(canvasElement);
    await userEvent.click(await body.findByRole("button", { name: /Highlights/ }));
    await expect(body.queryByRole("searchbox")).toBeNull();
    await userEvent.click(await body.findByRole("button", { name: "Search highlights and notes" }));
    const field = body.getByRole("searchbox", { name: "Search highlights and notes" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.type(field, "waxwing");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("searchbox")).toBeNull());
    await expect(body.getByRole("dialog", { name: "Book details" })).toBeInTheDocument();
    await waitFor(() => expect(body.getByRole("button", { name: "Search highlights and notes" })).toHaveFocus());
    await waitFor(() => expect(body.getByText(/flowing shade/)).toBeVisible());
  },
};
