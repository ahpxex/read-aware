import type { Meta, StoryObj } from "@storybook/react-vite";
import { PLUGIN_PERMISSIONS, type PluginBookAccess, type PluginManifest } from "../lib/plugin-types";
import { seed, withAtoms } from "@/story-support/atoms";
import { pluginInstallConsentAtom } from "../state/install-consent";
import { PluginInstallConsentDialog } from "./PluginInstallConsentDialog";

const manifest: PluginManifest = {
  id: "dictionary",
  name: "Dictionary",
  version: "1.4.0",
  schemaVersion: 1,
  requires: {},
  author: "ReadAware",
  description: "Look up words while reading and keep a vocabulary notebook.",
  permissions: ["annotations:read", "annotations:write", "service:network"],
  networkAccess: { origins: ["https://dictionary.example.test", "http://localhost:8080"] },
};

const books = [
  { id: "pale-fire", title: "Pale Fire" },
  { id: "the-trial", title: "The Trial" },
];

/** Pairs a manifest with a resolver, as the install gate does; `installedVersion` makes it an update. */
const consent = (next: PluginManifest, currentGrant: PluginBookAccess = { mode: "all" }, installedVersion?: string) =>
  withAtoms(
    seed(pluginInstallConsentAtom, {
      manifest: next,
      books,
      currentGrant,
      ...(installedVersion ? { installedVersion } : {}),
      resolve: () => {},
    }),
  );

/**
 * Installation is the trust boundary: this gate states who the plugin is, warns
 * that installing runs its code, and spells out every declared permission —
 * before a single file lands. It renders from a pending request on the consent
 * atom, so each story seeds one.
 */
const meta = {
  title: "Interface/Plugins/PluginInstallConsentDialog",
  component: PluginInstallConsentDialog,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof PluginInstallConsentDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A typical first-party plugin asking for three permissions. */
export const Default: Story = {
  decorators: [consent(manifest)],
};

/** A plugin that asks for nothing — the gate says so rather than showing a gap. */
export const NoPermissions: Story = {
  decorators: [consent({ ...manifest, permissions: [], networkAccess: undefined })],
};

/** Every permission the contract defines, which is the worst case for length. */
export const EveryPermission: Story = {
  decorators: [consent({ ...manifest, permissions: [...PLUGIN_PERMISSIONS] })],
};

export const AllNetworkOrigins: Story = {
  decorators: [consent({ ...manifest, networkAccess: { origins: ["*"] } })],
};

/** Open Library's grant: exact origins beside a subdomain pattern, which names its excluded apex. */
export const SubdomainOrigins: Story = {
  decorators: [
    consent({
      ...manifest,
      networkAccess: {
        origins: [
          "https://openlibrary.org",
          "https://covers.openlibrary.org",
          "https://archive.org",
          "https://*.us.archive.org",
        ],
      },
    }),
  ],
};

/** Book scope is offered from the host's current library rows. */
export const BookAccessChoices: Story = {
  decorators: [consent(manifest)],
};

/** An update of an installed plugin says so: its title, the versions it moves between, and its action. */
export const Update: Story = {
  decorators: [consent({ ...manifest, version: "1.5.0" }, { mode: "all" }, "1.4.0")],
};

/** Updating a plugin that holds one book: consent starts from that grant, not from all books. */
export const UpdateKeepsNarrowedGrant: Story = {
  decorators: [consent(manifest, { mode: "book", bookId: "the-trial" }, "1.3.0")],
};

/**
 * A plugin that cannot reach a book on its own (themes only) is not asked for
 * book access: there is nothing for the grant to narrow.
 */
export const NoBookAccessQuestion: Story = {
  decorators: [consent({ ...manifest, permissions: ["ui:themes"], networkAccess: undefined })],
};

/** No author and no description: the identity line degrades to the version. */
export const MinimalManifest: Story = {
  decorators: [
    consent({
      id: "bare",
      name: "Bare plugin",
      version: "0.1.0",
      schemaVersion: 1,
      requires: {},
      permissions: ["service:network"],
    }),
  ],
};

/** A long name and description, to check the dialog's wrapping and cap. */
export const LongMetadata: Story = {
  decorators: [
    consent({
      ...manifest,
      name: "Comprehensive Vocabulary and Etymology Companion",
      author: "A rather long-winded plugin author name",
      description:
        "Looks up words while you read, keeps a vocabulary notebook, tracks review intervals, syncs entries across devices, and exports everything as Markdown or CSV whenever you ask it to.",
      permissions: [...PLUGIN_PERMISSIONS].slice(0, 8),
    }),
  ],
};

/** No pending request: the dialog stays closed. */
export const NoPendingRequest: Story = {
  decorators: [withAtoms(seed(pluginInstallConsentAtom, null))],
};
