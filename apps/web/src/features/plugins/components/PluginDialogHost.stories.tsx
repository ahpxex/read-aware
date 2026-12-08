import type { Meta, StoryObj } from "@storybook/react-vite";
import { within } from "storybook/test";
import { seed, withAtoms } from "../../../story-support/atoms";
import type { PluginDialogRequest } from "../state/plugin-store";
import { pluginDialogAtom } from "../state/plugin-store";
import { PluginDialogHost } from "./PluginDialogHost";
import { expectScrollsToEdge, findScroller } from "../../../story-support/surface-edge";
import { everyBlockKind, sampleActions, sampleMetadata } from "./plugin.fixtures";

const request = (view: PluginDialogRequest["view"]): PluginDialogRequest => ({
  requestId: "req-1",
  pluginId: "dictionary",
  pluginName: "Dictionary",
  view,
});

/** Seeds one pending dialog request. */
const pending = (view: PluginDialogRequest["view"], pluginName = "Dictionary") =>
  withAtoms(seed(pluginDialogAtom, { ...request(view), pluginName }));

/**
 * The single modal container for plugin views raised by selection actions and
 * palette commands. The dialog's own title names the owning plugin — provenance
 * stays visible no matter what the view renders inside it.
 */
const meta = {
  title: "Interface/Plugins/PluginDialogHost",
  component: PluginDialogHost,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof PluginDialogHost>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A detail view, the common result of a selection action. */
export const DetailView: Story = {
  decorators: [
    pending({
      kind: "detail",
      title: "waxwing",
      content: [
        {
          kind: "dictionary",
          entry: {
            headword: "waxwing",
            pronunciation: "/ˈwakswɪŋ/",
            senses: [
              {
                partOfSpeech: "noun",
                definition: "A crested passerine bird with waxy red tips on its wing feathers.",
                examples: ["I was the shadow of the waxwing slain."],
              },
            ],
          },
        },
      ],
      metadata: sampleMetadata,
      actions: sampleActions,
    }),
  ],
};

/** A list view opened in the dialog rather than pushed onto a page. */
export const ListView: Story = {
  decorators: [
    pending({
      kind: "list",
      title: "Saved words",
      items: Array.from({ length: 8 }, (_, i) => ({
        id: `w${i}`,
        title: `Entry ${i + 1}`,
        subtitle: "Saved from Pale Fire",
      })),
    }),
  ],
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await expectScrollsToEdge(dialog, await findScroller(dialog));
  },
};

/**
 * A list with a toolbar and no title of its own: the toolbar shares the dialog
 * title's line instead of taking a row above the list, and stays put while the
 * list scrolls.
 */
export const ListWithToolbar: Story = {
  decorators: [
    pending({
      kind: "list",
      items: Array.from({ length: 14 }, (_, i) => ({
        id: `n${i}`,
        title: `Note ${i + 1}`,
        subtitle: "Pale Fire · Canto Two",
      })),
      actions: [
        { id: "new", label: "New note", priority: "primary", run: () => undefined },
        { id: "import", label: "Import", run: () => undefined },
        { id: "export", label: "Export", priority: "secondary", run: () => undefined },
        { id: "clear", label: "Clear all", variant: "danger", priority: "secondary", run: () => undefined },
      ],
    }),
  ],
};

/**
 * A long plugin name with a toolbar: on a phone-width window the toolbar wraps
 * beneath the name instead of squeezing it (narrow the viewport to see it).
 */
export const LongPluginNameWithToolbar: Story = {
  decorators: [
    pending(
      {
        kind: "list",
        items: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, title: `Note ${i + 1}` })),
        actions: [
          { id: "new", label: "New note", priority: "primary", run: () => undefined },
          { id: "import", label: "Import", run: () => undefined },
          { id: "export", label: "Export", priority: "secondary", run: () => undefined },
          { id: "clear", label: "Clear all", variant: "danger", priority: "secondary", run: () => undefined },
        ],
      },
      "Vocabulary Builder Pro",
    ),
  ],
};

/**
 * A detail with more actions than its footer shows inline: the rest fold into
 * a "More" menu that opens upward, inside the dialog, while Close stays last.
 */
export const DetailManyActions: Story = {
  decorators: [
    pending({
      kind: "detail",
      title: "waxwing",
      content: [{ kind: "text", text: "A crested passerine bird with waxy red tips on its wing feathers." }],
      actions: [
        { id: "save", label: "Save to notebook", priority: "primary", variant: "solid", run: () => undefined },
        { id: "copy", label: "Copy", run: () => undefined },
        { id: "share", label: "Share", run: () => undefined },
        { id: "speak", label: "Pronounce", run: () => undefined },
        { id: "report", label: "Report a problem", priority: "secondary", run: () => undefined },
      ],
    }),
  ],
};

/** A form view — the dialog gets a fixed footer for the submit action. */
export const FormView: Story = {
  decorators: [
    pending({
      kind: "form",
      title: "Add a word",
      fields: [
        { kind: "text", id: "word", label: "Word", value: "iridule" },
        { kind: "textarea", id: "note", label: "Note", rows: 3 },
      ],
      submitLabel: "Save",
      onSubmit: () => undefined,
    }),
  ],
};

/**
 * The loading state: a selection action with `presentation: "dialog"` opens the
 * dialog immediately, before its view resolves, so the click feels answered.
 */
export const AwaitingView: Story = {
  decorators: [pending(null)],
};

/**
 * Long content scrolls inside the height cap instead of growing the dialog,
 * to the dialog's edge.
 */
export const LongContentScrolls: Story = {
  decorators: [
    pending({
      kind: "detail",
      title: "A long entry",
      content: [...everyBlockKind, ...everyBlockKind],
      actions: sampleActions,
    }),
  ],
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await expectScrollsToEdge(dialog, await findScroller(dialog));
  },
};

/** The system dictionary, offered on a lookup's heading line (lib/lookup-source). */
const systemDictionary = { openSystem: () => {} };

/**
 * A lookup where the host also has a system dictionary (macOS, iOS): the
 * heading offers it while the answer loads, and choosing it is remembered
 * for the next lookup.
 */
export const LookupOffersSystemDictionary: Story = {
  decorators: [withAtoms(seed(pluginDialogAtom, { ...request(null), lookup: systemDictionary }))],
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Use the system dictionary" });
  },
};

/** The offer stays when the lookup fails — e.g. before AI is set up. */
export const LookupFailedOffersSystemDictionary: Story = {
  decorators: [
    withAtoms(
      seed(pluginDialogAtom, {
        ...request(null),
        lookup: systemDictionary,
        failure: { code: "ai/not-configured", retry: () => {} },
      }),
    ),
  ],
};

/** Nothing pending: the host renders a closed dialog. */
export const Closed: Story = {
  decorators: [withAtoms(seed(pluginDialogAtom, null))],
};
