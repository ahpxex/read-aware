import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Provider } from "jotai";
import { ArrowsClockwise, Export, Trash } from "@phosphor-icons/react";
import { Button, IconButton, ScrollArea } from "@read-aware/ui";
import { PHONE_VIEWPORT_QUERY } from "@read-aware/ui/media";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { buildStore, seed, withAtoms } from "@/story-support/atoms";
import {
  CORE_MENU_DEFAULTS,
  CORE_OVERFLOW_DEFAULTS,
  menuConfigAtom,
  type MenuConfig,
  type MenuSurface,
  type SurfaceLayout,
} from "@/features/menus/state/menu-config";
import { headerActionsAtom } from "@/features/plugins/state/plugin-store";
import type { RegisteredHeaderAction } from "@/features/plugins/lib/plugin-types";
import { SyncIndicatorView } from "@/features/sync/components/SyncIndicatorView";
import { uploadingBook } from "@/features/sync/components/sync.fixtures";
import { UpdateIndicator } from "@/features/update/components/UpdateIndicator";
import { softwareUpdateAtom } from "@/features/update/state/software-update";
import type { HeaderActionEntry } from "../lib/header-actions";
import { AppHeader } from "./AppHeader";
import { PageTitle, type PageTitleChoice } from "./PageTitle";
import { shelfViewControl } from "./header.fixtures";

const pluginActions: RegisteredHeaderAction[] = [
  {
    id: "notebook",
    title: "Vocabulary notebook",
    icon: "notebook",
    surface: "shelf",
    presentation: "page",
    key: "vocab:notebook",
    pluginId: "vocab",
    pluginName: "Vocabulary",
    view: () => ({ kind: "detail", content: [] }),
  },
  {
    id: "feeds",
    title: "Feeds",
    icon: "rows",
    surface: "shelf",
    presentation: "popup",
    key: "rss:feeds",
    pluginId: "rss",
    pluginName: "RSS Reader",
    view: () => ({ kind: "detail", content: [] }),
  },
];

/** The Agent page's conversation actions, shown ahead of the shelf items. */
const conversationActions: HeaderActionEntry[] = [
  {
    id: "new",
    inline: (
      <IconButton
        size="sm"
        label="New conversation"
        icon={<ArrowsClockwise size={16} weight="regular" aria-hidden="true" />}
      />
    ),
    overflow: { id: "new", label: "New conversation", run: () => {} },
  },
  {
    id: "export",
    inline: (
      <IconButton
        size="sm"
        label="Export conversation"
        icon={<Export size={16} weight="regular" aria-hidden="true" />}
      />
    ),
    overflow: { id: "export", label: "Export conversation", run: () => {} },
  },
  {
    id: "clear",
    inline: (
      <IconButton size="sm" label="Clear conversation" icon={<Trash size={16} weight="regular" aria-hidden="true" />} />
    ),
    overflow: { id: "clear", label: "Clear conversation", run: () => {} },
  },
];

/**
 * Stamps the shell attributes the desktop app sets on `<html>`.
 *
 * The window-chrome clearances are CSS, keyed off `data-tauri`/`data-os` — the
 * 8.25rem reserved for self-drawn caption controls, the macOS traffic-light
 * inset. Passing `chrome` alone would move the cluster but leave those insets
 * at 0, so the bar would render a arrangement that never actually ships.
 */
// The values are the app's own (environment.ts writes `mac`, not `macos`) —
// the CSS keys off these exact strings.
const withShellAttrs = (os: "mac" | "windows" | "linux"): Decorator =>
  function ShellAttrs(Story) {
    useEffect(() => {
      const html = document.documentElement;
      const prevOs = html.getAttribute("data-os");
      const prevTauri = html.getAttribute("data-tauri");
      html.setAttribute("data-os", os);
      html.setAttribute("data-tauri", "true");
      return () => {
        if (prevOs === null) html.removeAttribute("data-os");
        else html.setAttribute("data-os", prevOs);
        if (prevTauri === null) html.removeAttribute("data-tauri");
        else html.setAttribute("data-tauri", prevTauri);
      };
    }, []);
    return <Story />;
  };

/**
 * The app's single top bar on macOS: user-arranged primary destinations in the
 * centre, contextual and utility actions at the edges — never competing with
 * the navigation.
 *
 * The native traffic lights float over the top-LEFT, so the bar reserves an
 * inset there and keeps its own utility cluster on the right. The frameless
 * Windows/Linux arrangement is the mirror image of this and lives in its own
 * group, because almost nothing about the two layouts lines up.
 *
 * As the window narrows, utility actions collapse into the dots menu one at a
 * time, so the primary navigation is never the thing that gets squeezed —
 * resize the viewport on any story to see it. Only on a phone, once every icon
 * has gone, does the navigation's own tail fold into the dots menu too (the
 * PhoneNavigation stories).
 */
const meta = {
  title: "Interface/Navigation/AppHeader/macOS",
  component: AppHeader,
  parameters: { layout: "fullscreen" },
  args: {
    chrome: "mac",
    activeTopNav: "shelf",
    isImporting: false,
    onImport: () => {},
    onImportFolder: () => {},
    onOpenSettings: () => {},
    onOpenSearch: () => {},
    onTopNavChange: () => {},
  },
  decorators: [
    withShellAttrs("mac"),
    withAtoms(seed(headerActionsAtom, [])),
    (Story) => (
      <div className="min-h-64">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The shelf, the app's default destination. */
export const Shelf: Story = {};

/** The Agent page. */
export const Agent: Story = {
  args: { activeTopNav: "agent" },
};

/** A plugin page, which occupies the top-nav state like any other destination. */
export const PluginPage: Story = {
  args: { activeTopNav: "plugin:vocab:notebook" },
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** The stats page, which is a destination like any other. */
export const Stats: Story = {
  args: { activeTopNav: "stats" },
};

/** An import running: the action reports it rather than going quiet. */
export const Importing: Story = {
  args: { isImporting: true },
};

/** With a contextual control in the cluster — the shelf's view menu. */
export const WithViewControl: Story = {
  args: {
    viewControl: shelfViewControl,
  },
};

/** A quiet status beside the window controls — here, an available update. */
export const WithLeadingStatus: Story = {
  args: {
    leadingStatus: <span className="text-caption text-fg-muted">Update available</span>,
  },
};

/** The Agent page: its own actions first, then the user-arranged shelf items —
 *  as the window narrows the shelf items fold into the dots menu first. */
export const WithConversationActions: Story = {
  args: { activeTopNav: "agent", actions: conversationActions },
};

/** Plugin contributions in the header, alongside the core actions. */
export const WithPluginActions: Story = {
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** Everything at once — the bar's most crowded state. */
export const Crowded: Story = {
  args: {
    isImporting: true,
    leadingStatus: <span className="text-caption text-fg-muted">Update available</span>,
    viewControl: shelfViewControl,
  },
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** A phone-width viewport, where the cluster collapses to one overflow menu. */
export const PhoneWidth: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
  decorators: [
    (Story) => (
      <div className="w-[22rem] bg-[var(--ra-main-surface-color)]">
        <Story />
      </div>
    ),
  ],
};

/** A sync uploading files beside a ready update: both chips of the leading slot. */
const syncAndUpdate = (
  <>
    <SyncIndicatorView
      status={uploadingBook}
      backlog={null}
      open={false}
      onOpenChange={() => {}}
      onOpenSettings={() => {}}
    />
    <UpdateIndicator />
  </>
);
const updateReady = withAtoms(
  seed(softwareUpdateAtom, {
    phase: "available",
    currentVersion: "0.5.2",
    availableVersion: "0.6.0",
    progress: null,
    errorStage: null,
    errorCode: null,
    installedVersion: null,
  }),
);

/**
 * Both quiet statuses at once — a sync running long enough to show, and an
 * update ready to install — in the slot beside the window controls.
 */
export const WithSyncAndUpdate: Story = {
  args: { leadingStatus: syncAndUpdate },
  decorators: [updateReady],
};

/**
 * The same two statuses on a phone: the sync chip keeps only its mark (the
 * label stays its accessible name), so both fit beside the navigation.
 */
export const PhoneWithSyncAndUpdate: Story = {
  globals: PhoneWidth.globals,
  args: { leadingStatus: syncAndUpdate },
  decorators: [...(PhoneWidth.decorators as Decorator[]), updateReady],
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    await expect(within(canvasElement).getByRole("button", { name: "Uploading 2 of 3" })).toBeVisible();
  },
};

const allFourDestinations = ["core:library", "core:agent", "core:annotations", "core:stats"];

/**
 * The built-in menus, with the phone navigation set to `visible`. The built-in
 * destinations left out go to the navigation's overflow, as Settings places
 * them; left unplaced, they would join the navigation again.
 */
function primaryNavConfig(visible: string[]): MenuConfig {
  const defaults = (surface: MenuSurface): SurfaceLayout => ({
    visible: [...CORE_MENU_DEFAULTS[surface]],
    overflow: [...CORE_OVERFLOW_DEFAULTS[surface]],
  });
  return {
    primaryNav: { visible, overflow: allFourDestinations.filter((id) => !visible.includes(id)) },
    shelfHeader: defaults("shelfHeader"),
    readerHeader: defaults("readerHeader"),
    readerToolbar: defaults("readerToolbar"),
    selection: defaults("selection"),
  };
}

/** The narrowest phone (320px): four destinations no longer fit beside the dots. */
const narrowPhone: Decorator = (Story) => (
  <div className="w-[20rem] bg-[var(--ra-main-surface-color)]">
    <Story />
  </div>
);

async function expectPhoneWidth(canvasElement: HTMLElement) {
  const view = canvasElement.ownerDocument.defaultView;
  await expect(view?.matchMedia(PHONE_VIEWPORT_QUERY).matches, "rendered at phone width").toBe(true);
}

/** The labels the navigation shows, in order. */
function navLabels(canvasElement: HTMLElement): string[] {
  const nav = within(canvasElement).getByRole("navigation", { name: "Primary navigation" });
  return within(nav)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "");
}

/** The rows of the dots menu, read with it open and closed again after. */
async function moreRows(canvasElement: HTMLElement): Promise<string[]> {
  const more = within(canvasElement).getByRole("button", { name: "More" });
  await userEvent.click(more);
  const panel = await waitFor(() => {
    const id = more.getAttribute("aria-controls");
    const element = id ? canvasElement.ownerDocument.getElementById(id) : null;
    if (!element) throw new Error("the More menu did not open");
    return element;
  });
  const rows = within(panel)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(more).not.toHaveAttribute("aria-controls"));
  return rows;
}

/** Every destination is in the bar or in the dots menu, exactly once. */
async function expectEachPlacedOnce(canvasElement: HTMLElement, labels: string[]) {
  const shown = navLabels(canvasElement);
  const rows = await moreRows(canvasElement);
  for (const label of labels) {
    const count = shown.filter((item) => item === label).length + rows.filter((row) => row === label).length;
    await expect(count, `${label} is placed once`).toBe(1);
  }
}

/**
 * A phone with all four destinations in the navigation. Once the icons have
 * gone into the dots menu, the destinations that still do not fit fold into it
 * too, from the tail, instead of scrolling out of sight. The page you are on
 * always stays in the bar (see the Stats variant below).
 */
export const PhoneNavigationFolds: Story = {
  globals: PhoneWidth.globals,
  decorators: [narrowPhone, withAtoms(seed(menuConfigAtom, primaryNavConfig(allFourDestinations)))],
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    await expect(navLabels(canvasElement)).not.toContain("Reading stats");
    await expect(await moreRows(canvasElement)).toContain("Reading stats");
    await expectEachPlacedOnce(canvasElement, ["Library", "Agent", "Notes", "Reading stats"]);
  },
};

/** The same phone on the Reading stats page: the current page takes a slot. */
export const PhoneNavigationFoldsOnStats: Story = {
  ...PhoneNavigationFolds,
  args: { activeTopNav: "stats" },
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const nav = within(canvasElement).getByRole("navigation", { name: "Primary navigation" });
    await expect(within(nav).getByRole("button", { name: "Reading stats" })).toHaveAttribute("aria-current", "page");
    // It took the slot of the destination before it, which went into the dots menu.
    await expect(navLabels(canvasElement)).not.toContain("Notes");
    await expectEachPlacedOnce(canvasElement, ["Library", "Agent", "Notes", "Reading stats"]);
  },
};

/** The header beside two story-only buttons that rearrange its navigation live. */
function RearrangingHeader(props: ComponentProps<typeof AppHeader>) {
  const [store] = useState(() =>
    buildStore([seed(headerActionsAtom, []), seed(menuConfigAtom, primaryNavConfig(allFourDestinations))]),
  );
  return (
    <Provider store={store}>
      <AppHeader {...props} />
      <div className="flex gap-2 p-3">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            store.set(menuConfigAtom, primaryNavConfig(["core:library", "core:annotations", "core:stats"]))
          }
        >
          Remove Agent
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => store.set(menuConfigAtom, primaryNavConfig([...allFourDestinations].reverse()))}
        >
          Reverse order
        </Button>
      </div>
    </Provider>
  );
}

/**
 * Rearranging a folded navigation (from Settings, or a plugin page going
 * away): the fold is measured again for the new list, never applied to it.
 */
export const PhoneNavigationRearranged: Story = {
  globals: PhoneWidth.globals,
  args: { activeTopNav: "stats" },
  decorators: [narrowPhone],
  render: (args) => <RearrangingHeader {...args} />,
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const canvas = within(canvasElement);
    await expect(navLabels(canvasElement)).not.toContain("Notes");

    // A destination before the current page goes away.
    await userEvent.click(canvas.getByRole("button", { name: "Remove Agent" }));
    await waitFor(() => expect(navLabels(canvasElement)).not.toContain("Agent"));
    await expect(navLabels(canvasElement)).toContain("Reading stats");
    await expectEachPlacedOnce(canvasElement, ["Library", "Notes", "Reading stats"]);

    // The same destinations in another order: the bar follows the new order.
    await userEvent.click(canvas.getByRole("button", { name: "Reverse order" }));
    await waitFor(() => expect(navLabels(canvasElement)[0]).toBe("Reading stats"));
    const order = ["Reading stats", "Notes", "Agent", "Library"];
    await expect(navLabels(canvasElement)).toEqual(order.slice(0, navLabels(canvasElement).length));
    await expectEachPlacedOnce(canvasElement, order);
  },
};

/** The header over a page column that scrolls, as App lays them out. */
function HeaderOverPage(props: ComponentProps<typeof AppHeader>) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(props.activeTopNav);
  return (
    <div className="flex h-96 flex-col">
      <AppHeader {...props} activeTopNav={page} onTopNavChange={setPage} contentRef={contentRef} />
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        <ScrollArea aria-label="Page" className="h-full min-h-0 flex-1">
          {page === "agent" ? (
            <ScrollArea aria-label="Conversation" className="h-full">
              <div className="h-[60rem] px-6 pt-5">A conversation that scrolls by itself.</div>
            </ScrollArea>
          ) : page === "shelf" ? (
            <div className="h-[60rem] px-6 pt-5">A shelf longer than the window.</div>
          ) : (
            <div className="px-6 pt-5">
              <p>A list below controls of its own.</p>
              <ScrollArea aria-label="List" className="h-40">
                <div className="h-[60rem]" />
              </ScrollArea>
            </div>
          )}
        </ScrollArea>
      </div>
    </div>
  );
}

/**
 * On a phone the page and the bar are one surface: the line under the bar
 * shows only while something has scrolled under it, whichever element of the
 * page scrolls. The navigation starts at the page's margin and stays there.
 */
export const PhoneLineOnScroll: Story = {
  globals: PhoneWidth.globals,
  decorators: [narrowPhone],
  render: (args) => <HeaderOverPage {...args} />,
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const canvas = within(canvasElement);
    const header = canvas.getByRole("banner");
    const line = (shown: boolean) =>
      waitFor(() =>
        expect(getComputedStyle(header).borderBottomColor === "rgba(0, 0, 0, 0)" ? "hidden" : "shown").toBe(
          shown ? "shown" : "hidden",
        ),
      );
    const scroll = (name: string, top: number) => canvas.getByRole("region", { name }).scrollTo({ top });
    const navStart = () => canvas.getByRole("button", { name: "Library" }).getBoundingClientRect().left;

    const start = navStart();
    await line(false);
    scroll("Page", 200);
    await line(true);
    scroll("Page", 0);
    await line(false);

    await userEvent.click(canvas.getByRole("button", { name: "Agent" }));
    scroll("Conversation", 200);
    await line(true);
    await expect(navStart()).toBe(start);

    // The conversation leaves with its page, without a last scroll event.
    await userEvent.click(canvas.getByRole("button", { name: "Notes" }));
    await line(false);
    scroll("List", 200);
    await line(false);
    await expect(navStart()).toBe(start);
  },
};

/**
 * A phone whose navigation is a bar at the bottom: the header says what the
 * page shows, at the page's margin, and keeps the page's first action.
 * A long title is cut short; it takes no icon's place.
 */
export const PhoneNavigationAtBottom: Story = {
  globals: PhoneWidth.globals,
  args: { activeTopNav: "agent", actions: conversationActions, navigationPlacement: "bottom" },
  render: (args) => (
    <>
      <AppHeader {...args} />
      <PageTitle page="agent" text="What the Karamazov brothers owe their father" />
    </>
  ),
  decorators: [...(PhoneWidth.decorators as Decorator[]), withAtoms(seed(headerActionsAtom, pluginActions))],
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const canvas = within(canvasElement);
    const title = await canvas.findByRole("heading", { level: 1, name: /^Agent, What the Karamazov/ });
    await expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
      canvas.getByRole("button", { name: "Search" }).getBoundingClientRect().left,
    );
    await expect(canvas.queryByRole("navigation")).toBeNull();
    // A menu's trigger and a plain icon button stand on one line.
    const middle = (name: string) => {
      const { top, height } = canvas.getByRole("button", { name }).getBoundingClientRect();
      return top + height / 2;
    };
    await expect(Math.abs(middle("Search") - middle("More"))).toBeLessThan(1);
    for (const name of ["Search", "New conversation"]) await expect(canvas.getByRole("button", { name })).toBeVisible();
    await expect(await moreRows(canvasElement)).toEqual(
      expect.arrayContaining(["Export conversation", "Clear conversation"]),
    );
  },
};

/** A page that finds its own things from its title leaves the app's search to the dots menu. */
export const PhoneSearchInTheMenu: Story = {
  ...PhoneNavigationAtBottom,
  args: { ...PhoneNavigationAtBottom.args, searchInMenu: true },
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: "New conversation" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Search" })).toBeNull();
    await expect(await moreRows(canvasElement)).toContain("Search");
  },
};

const collections: PageTitleChoice = {
  label: "Collections",
  value: "",
  options: [
    { value: "", label: "All books", count: 128 },
    { value: "russian", label: "Russian novels", count: 9 },
    { value: "essays", label: "Essays", count: 14 },
  ],
  onChange: () => {},
};
function ShelfTitle() {
  const [value, setValue] = useState("");
  return <PageTitle page="shelf" text="All books" choice={{ ...collections, value, onChange: setValue }} />;
}

/** The shelf's title opens its collections. */
export const PhoneNavigationAtBottomOnShelf: Story = {
  globals: PhoneWidth.globals,
  args: { navigationPlacement: "bottom" },
  render: (args) => (
    <>
      <AppHeader {...args} />
      <ShelfTitle />
    </>
  ),
  decorators: PhoneWidth.decorators,
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const title = await within(canvasElement).findByRole("combobox", { name: "Collections" });
    await userEvent.click(title);
    const list = within(document.body).getByRole("listbox", { name: "Collections" });
    await expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await userEvent.click(within(list).getByRole("option", { name: /^Russian novels/ }));
    await expect(title).toHaveTextContent("Russian novels");
  },
};

function HeaderWithPageSearch(props: ComponentProps<typeof AppHeader>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const close = () => {
    setQuery("");
    setOpen(false);
  };
  return (
    <>
      <AppHeader
        {...props}
        pageSearch={{ label: "Search highlights and notes", open, onOpen: () => setOpen(true), onClose: close }}
      />
      <PageTitle
        page="annotations"
        text="All notes"
        search={{
          open,
          label: "Search highlights and notes",
          query,
          onQueryChange: setQuery,
          onClose: close,
          closeLabel: "Close search",
        }}
      />
    </>
  );
}

/**
 * A page with a search of its own has it behind the header's search icon: the
 * field takes the title's place and the icon's, up to the menu.
 */
export const PhonePageSearch: Story = {
  globals: PhoneWidth.globals,
  args: { activeTopNav: "annotations", navigationPlacement: "bottom" },
  render: (args) => <HeaderWithPageSearch {...args} />,
  decorators: PhoneWidth.decorators,
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    const canvas = within(canvasElement);
    const icon = () => canvas.findByRole("button", { name: "Search highlights and notes" });
    await userEvent.click(await icon());
    const field = await canvas.findByRole("searchbox");
    await expect(field).toHaveFocus();
    await expect(canvas.queryByRole("button", { name: "Search highlights and notes" })).toBeNull();
    const close = canvas.getByRole("button", { name: "Close search" }).getBoundingClientRect();
    const more = canvas.getByRole("button", { name: "More" }).getBoundingClientRect();
    await expect(close.right).toBeLessThanOrEqual(more.left);
    await expect(more.left - close.right).toBeLessThan(24);
    await userEvent.type(field, "woods{Escape}");
    // Put away, the focus is back on the icon.
    await expect(await icon()).toHaveFocus();
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent("All notes");
    await userEvent.click(await icon());
    await expect(canvas.getByRole("searchbox")).toHaveValue("");
  },
};

/** The same header with both status chips beside the title. */
export const PhoneNavigationAtBottomWithSyncAndUpdate: Story = {
  ...PhoneWithSyncAndUpdate,
  args: { leadingStatus: syncAndUpdate, navigationPlacement: "bottom" },
  render: PhoneNavigationAtBottomOnShelf.render,
};

/** The statistics open with a heading of their own, so the header only leads back. */
export const PhoneNavigationAtBottomOnStats: Story = {
  globals: PhoneWidth.globals,
  args: { activeTopNav: "stats", navigationPlacement: "bottom" },
  decorators: PhoneWidth.decorators,
  play: async ({ canvasElement }) => {
    await expectPhoneWidth(canvasElement);
    await expect(within(canvasElement).queryByRole("heading")).toBeNull();
    await expect(within(canvasElement).getByRole("button", { name: "Back to shelf" })).toBeVisible();
  },
};
