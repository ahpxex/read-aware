/**
 * The app header as the desktop app runs it: `AppHeader` over the menu
 * layout the reader arranged (device-local settings, read through the app's
 * KV seam) and the pages plugins contribute (the plugin store's header
 * actions, as a running plugin registers and updates them). Only the native
 * store answers (`set_kv_batch`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import type { MenuOverflowAction } from "@/features/menus";
import { MENU_CONFIG_KEY, type MenuConfig } from "@/features/menus/state/menu-config";
import { contributionKey } from "@/features/plugins/lib/plugin-types";
import { registerHeaderActionContribution } from "@/features/plugins/state/contributions";
import type { TopNav } from "@/state/ui";
import { AppHeader } from "./AppHeader";

let app: AppDom;
let registration: ReturnType<typeof registerHeaderActionContribution> | undefined;
beforeEach(async () => {
  app = await installAppDom();
  // The menus know what the system offers for selected text (macOS: Look Up).
  app.native.answer("text_services_list", { lookUp: true, share: false, apps: [] });
});
afterEach(async () => {
  registration?.dispose();
  registration = undefined;
  await app.cleanup();
});

const FEEDS = contributionKey("rss-reader", "feeds");

/** The RSS reader's page, as the running plugin registers it. */
function registerFeeds(state?: { visible: boolean; enabled: boolean }) {
  registration = registerHeaderActionContribution({
    key: FEEDS,
    pluginId: "rss-reader",
    pluginName: "RSS Reader",
    id: "feeds",
    title: "Feeds",
    surface: "shelf",
    presentation: "page",
    view: () => ({ type: "text", text: "" }) as never,
    ...(state ? { state: { revision: 0, ...state } } : {}),
  });
  return registration;
}

/** The reader placed the plugin's page in the primary navigation, after Library. */
async function arrangeNavigation() {
  const config: Partial<MenuConfig> = {
    primaryNav: { visible: ["core:library", `plugin:${FEEDS}`, "core:agent", "core:annotations"], overflow: [] },
  };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify(config) });
}

/** The header as App renders it, following the page it navigates to. */
function Header({ moreCommands }: { moreCommands?: MenuOverflowAction[] } = {}) {
  const [page, setPage] = useState<TopNav>("shelf");
  return (
    <>
      <AppHeader
        chrome="mac"
        activeTopNav={page}
        isImporting={false}
        onImport={() => {}}
        onImportFolder={() => {}}
        onOpenSettings={() => {}}
        onOpenSearch={() => {}}
        onTopNavChange={setPage}
        moreCommands={moreCommands}
      />
      <p>{`Showing ${page}`}</p>
    </>
  );
}

const navigation = () => app.screen.getByRole("navigation", { name: "Primary navigation" });
const pages = () => [...navigation().querySelectorAll("button")].map((button) => button.textContent);

test("a plugin page in the navigation opens from it, and is marked as the current page", async () => {
  await arrangeNavigation();
  registerFeeds();
  await app.render(<Header />);

  await app.user.click(app.screen.getByRole("button", { name: "Feeds" }));

  expect(app.screen.getByText("Showing plugin:rss-reader:feeds")).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Feeds" }).getAttribute("aria-current")).toBe("page");
});

test("a plugin page its plugin hides leaves the navigation, and comes back to its place when shown again", async () => {
  await arrangeNavigation();
  const feeds = registerFeeds();
  await app.render(<Header />);
  expect(pages()).toEqual(["Library", "Feeds", "Agent", "Notes"]);

  await act(async () => {
    await feeds.updateState({ revision: 1, visible: false, enabled: false });
  });
  expect(pages()).toEqual(["Library", "Agent", "Notes"]);

  await act(async () => {
    await feeds.updateState({ revision: 2, visible: true, enabled: true });
  });
  expect(pages()).toEqual(["Library", "Feeds", "Agent", "Notes"]);
});

test("a plugin page its plugin turns off stays in the navigation but does not open", async () => {
  await arrangeNavigation();
  registerFeeds({ visible: true, enabled: false });
  await app.render(<Header />);

  const feeds = app.screen.getByRole("button", { name: "Feeds" });
  expect(feeds.hasAttribute("disabled")).toBe(true);
  await app.user.click(feeds);

  expect(app.screen.getByText("Showing shelf")).toBeDefined();
});

test("a stored page whose plugin is gone is skipped, and the navigation still leads everywhere else", async () => {
  await arrangeNavigation();
  await app.render(<Header />);

  expect(pages()).toEqual(["Library", "Agent", "Notes"]);
  await app.user.click(app.screen.getByRole("button", { name: "Agent" }));
  expect(app.screen.getByText("Showing agent")).toBeDefined();
});

test("the More menu lists what works on the library, then the other pages, then Settings", async () => {
  // Arranged by the reader in another order, which holds within each group.
  const config: Partial<MenuConfig> = {
    shelfHeader: {
      visible: ["core:search"],
      overflow: ["core:settings", "core:importFolder", "core:stats", `plugin:${FEEDS}`, "core:import"],
    },
  };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify(config) });
  registerFeeds();
  await app.render(<Header moreCommands={[{ id: "shelf:selectBooks", label: "Select books", run: () => {} }]} />);
  await app.user.click(app.screen.getByRole("button", { name: "More" }));

  const menu = app.screen.getByRole("button", { name: "Import folder" }).closest("ul")!;
  const rows = [...menu.querySelectorAll(":scope > li")].flatMap((row) => [
    ...(row.querySelector("hr") ? ["—"] : []),
    row.textContent!.trim(),
  ]);
  expect(rows).toEqual([
    // jsdom measures no room for an icon, so search is in the menu as well.
    "Search",
    // Together, whatever the order the reader keeps the icons in.
    "Import",
    "Import folder",
    "Select books",
    "—",
    "Stats",
    "Feeds",
    "—",
    "Settings",
  ]);
});
