import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { WhatsNewEntry } from "../lib/changelog-feed";
import { WhatsNewDialogView } from "./WhatsNewDialogView";

const entry: WhatsNewEntry = {
  version: "0.6.0",
  codename: "Cambria",
  date: "2026-09-20",
  text: {
    letter: null,
    thanks: [],
    summary: "A more capable reading companion, reliable offline progress, and more ways to make ReadAware your own.",
    notices: [],
    groups: [
      {
        kind: "new",
        items: [
          {
            title: "Reading insights for your assistant",
            body: "Your assistant can work with reading history and trends to help you reflect on what you have read.",
          },
          {
            title: "More capable plugins",
            body: "Plugins can work with your library, annotations and reading context through shared app capabilities.",
          },
        ],
      },
      {
        kind: "improved",
        items: [
          {
            title: "Backup and restore",
            body: "Review the contents of an encrypted backup and choose what to restore.",
          },
          { body: "Find the project and its community directly in About." },
        ],
      },
      {
        kind: "fixed",
        items: [
          {
            title: "Offline reading progress",
            body: "Reconnecting a device keeps the furthest reading position across devices.",
          },
        ],
      },
    ],
  },
};

/**
 * The post-upgrade notice.
 *
 * It exists as a dialog rather than a header chip because a one-time
 * announcement has no business competing with the primary navigation. The
 * release notes come from the same hand-written registry the website
 * changelog serves — and versions the site hasn't curated (pre-releases) fall
 * back to one line plus the external link.
 *
 * The version to announce and the fetch both live in the container, so these
 * stories cover the bodies without a network.
 */
const meta = {
  title: "Interface/Update/WhatsNewDialog",
  component: WhatsNewDialogView,
  parameters: { layout: "fullscreen" },
  args: {
    version: "0.6.0",
    codename: "Cambria",
    entry,
    loading: false,
    close: () => {},
  },
} satisfies Meta<typeof WhatsNewDialogView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A curated release: summary, then New / Improved / Fixed in that order. */
export const Curated: Story = {};

/**
 * The dialog opens immediately and fills in when the notes land, so the
 * skeletons echo the filled layout's shape and the swap-in doesn't reflow.
 */
export const Loading: Story = {
  args: { entry: null, loading: true },
};

/**
 * A pre-release the site deliberately doesn't curate: one line plus the
 * changelog link, never an empty body.
 */
export const Uncurated: Story = {
  args: { version: "0.6.0-rc.1", codename: null, entry: null },
};

/**
 * A release with something the reader must not miss: its notice leads the
 * notes, set apart above the summary.
 */
export const WithNotice: Story = {
  args: {
    entry: {
      ...entry,
      text: {
        ...entry.text,
        notices: [
          {
            title: "Plugin settings have moved",
            body: "Plugins no longer add their own entries to the Settings sidebar. Open Settings → Plugins and select a plugin: its settings are on its own page, along with its permissions.",
          },
        ],
      },
    },
  },
};

/**
 * A release told as a letter: the greeting opens it, the changes are its body,
 * and thanks and a name close it. Made at Christmas, it has a tree beside its
 * number and snows once as it opens; the tree brings another snowfall.
 */
export const ChristmasLetter: Story = {
  args: {
    version: "0.7.2",
    codename: "Recalire",
    entry: {
      ...entry,
      version: "0.7.2",
      codename: "Recalire",
      date: "2026-12-25",
      text: {
        ...entry.text,
        letter: {
          greeting: "A greeting stands here",
          opening: [
            "The first paragraph of a letter, at about the length a few sentences run to, so that its lines wrap.",
            "A second, shorter one.",
          ],
          closing: ["A last sentence before the name."],
          signature: "A name",
        },
        thanks: [
          { name: "a-reader", body: "reported what went wrong, and it no longer does." },
          { name: "another", body: "asked for something that is in this release." },
        ],
      },
    },
  },
  play: async () => {
    const dialog = within(document.body).getByRole("dialog");
    await expect(within(dialog).queryByText(entry.text.summary)).toBeNull();
    const [greeting, thanks] = ["A greeting stands here", "With thanks to"].map((name) =>
      within(dialog).getByRole("heading", { name }),
    );
    await expect(greeting.compareDocumentPosition(thanks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  },
};

/** A release with no codename — the version stands alone. */
export const WithoutCodename: Story = {
  args: { codename: null, entry: { ...entry, codename: null } },
};

/** Entries with no date recorded simply omit the timestamp. */
export const WithoutDate: Story = {
  args: { entry: { ...entry, date: "" } },
};

/** Only fixes this time; absent groups are skipped, not rendered empty. */
export const FixesOnly: Story = {
  args: {
    entry: {
      ...entry,
      text: {
        letter: null,
        thanks: [],
        summary: "A maintenance release.",
        notices: [],
        groups: [entry.text.groups[2]],
      },
    },
  },
};

/** Items without a run-in title are plain sentences. */
export const UntitledItems: Story = {
  args: {
    entry: {
      ...entry,
      text: {
        letter: null,
        thanks: [],
        summary: "A quiet release.",
        notices: [],
        groups: [
          {
            kind: "improved",
            items: [
              { body: "Faster shelf loading on large libraries." },
              { body: "Fewer redundant relay round-trips." },
            ],
          },
        ],
      },
    },
  },
};

/** A long release: the body scrolls inside its cap, header and footer fixed. */
export const LongRelease: Story = {
  args: {
    entry: {
      ...entry,
      text: {
        ...entry.text,
        groups: entry.text.groups.map((group) => ({
          ...group,
          items: Array.from({ length: 8 }, (_, i) => ({
            title: `Change number ${i + 1}`,
            body: "Described at about the length a real changelog entry runs to, which is a sentence or two.",
          })),
        })),
      },
    },
  },
};

/** Nothing to announce: the dialog renders nothing at all. */
export const NoVersion: Story = {
  args: { version: null },
};
