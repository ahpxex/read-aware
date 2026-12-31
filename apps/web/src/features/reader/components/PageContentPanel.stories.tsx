import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError } from "@read-aware/core";
import type { PluginView, RegisteredHeaderAction, RegisteredPageContent } from "@/features/plugins/lib/plugin-types";
import { pageContentsAtom } from "@/features/plugins/state/contributions";
import { DEFAULT_READER_SETTINGS } from "@/features/settings/lib/reader-settings";
import { readerPageLayout } from "@/features/settings/lib/reader-css";
import { localKV } from "@/platform/local-store";
import { seed, withAtoms } from "@/story-support/atoms";
import { NO_PAGE_CONTENT, pageContentStatusAtom } from "../state/page-content";
import { PageContentPanel } from "./PageContentPanel";

const KEY = "dictionary:translation";
const book = { id: "book-pale-fire", title: "Pale Fire" };
const options = (): PluginView => ({
  kind: "blocks",
  blocks: [
    {
      kind: "form",
      submitMode: "change",
      fields: [
        {
          kind: "select",
          id: "language",
          label: "Translate into",
          value: "zh-Hans",
          options: [{ value: "zh-Hans", label: "简体中文" }],
        },
        {
          kind: "select",
          id: "limit",
          label: "At most per day",
          value: "none",
          options: [{ value: "none", label: "No limit" }],
          helperText: "Translated today: 4,812 characters",
        },
      ],
      onSubmit: () => {},
    },
  ],
});
const translation: RegisteredPageContent = {
  id: "translation",
  key: KEY,
  pluginId: "dictionary",
  pluginName: "Dictionary",
  title: "Translation",
  icon: "translate",
  placements: ["below", "beside", "margin"],
  provide: async () => ({}),
  options,
};
const action: RegisteredHeaderAction = {
  id: "page.translation",
  key: "dictionary:page.translation",
  pluginId: "dictionary",
  pluginName: "Dictionary",
  title: "Translation",
  icon: "translate",
  surface: "reader",
  pageContent: KEY,
  view: options,
};
/** The reader's choice for the book, kept on the device as the reader keeps it. */
const chosen = (placement: string | null) => () =>
  localKV.setItem(
    "read-aware-page-contents",
    JSON.stringify({ books: { [book.id]: placement ? { [KEY]: placement } : {} } }),
  );

/**
 * What the button of a plugin's page content opens: where the content stands
 * on this book's pages, over what its plugin lets the reader set about it.
 */
const meta = {
  title: "Interface/Reader/PageContentPanel",
  component: PageContentPanel,
  parameters: { layout: "centered" },
  args: { action, book, onClose: () => {} },
  beforeEach: chosen(null),
  decorators: [
    (Story) => (
      <div className="w-72 rounded-surface border border-border bg-surface p-4">
        <Story />
      </div>
    ),
    withAtoms(seed(pageContentsAtom, [translation])),
  ],
} satisfies Meta<typeof PageContentPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing is asked of the plugin until the reader chooses a place. */
export const Off: Story = {};

export const Beside: Story = { beforeEach: chosen("beside") };

/** A window too narrow for two columns has it under the text meanwhile. */
export const NoRoomBeside: Story = {
  beforeEach: chosen("beside"),
  decorators: [
    withAtoms(
      seed(pageContentsAtom, [translation]),
      seed(pageContentStatusAtom, {
        ...NO_PAGE_CONTENT,
        layout: readerPageLayout(DEFAULT_READER_SETTINGS, "paginated-single", 390, 844, "beside"),
      }),
    ),
  ],
};

/** The page is in the language it would be translated into. */
export const NothingHere: Story = {
  beforeEach: chosen("below"),
  decorators: [
    withAtoms(
      seed(pageContentsAtom, [translation]),
      seed(pageContentStatusAtom, { ...NO_PAGE_CONTENT, nothingHere: new Set([KEY]) }),
    ),
  ],
};

export const Failed: Story = {
  beforeEach: chosen("below"),
  decorators: [
    withAtoms(
      seed(pageContentsAtom, [translation]),
      seed(pageContentStatusAtom, {
        ...NO_PAGE_CONTENT,
        failures: new Map([[KEY, { error: new AppError("ai/network", "Offline"), retry: () => {} }]]),
      }),
    ),
  ],
};
