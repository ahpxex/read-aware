/**
 * Plugins' blocks on the app's pages: where each stands until the reader
 * chooses, and as the choices in Settings → Customize have it; what one shows,
 * leaves out, fails to show and shows anew. The plugin side is what a plugin
 * registers; only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { AppError } from "@read-aware/core";
import type { PluginBlockInput, PluginView } from "@read-aware/plugin-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { PluginBlockPlaces, PluginBlockPlacesSummary } from "@/features/settings/components/PluginBlockPlaces";
import type { InstalledPlugin, RegisteredBlock } from "../lib/plugin-types";
import { registerBlockContribution } from "../state/contributions";
import { installedPluginsAtom, pluginsReadyAtom } from "../state/installed-plugins";
import { PluginPlace } from "./PluginPlace";

const PLACES_KEY = "read-aware-plugin-blocks";
const HEIGHTS_KEY = "read-aware-plugin-block-heights";
const store = getDefaultStore();

let app: AppDom;
let registered: { dispose(): void }[];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null);
  await seedLocalKV({ [PLACES_KEY]: null, [HEIGHTS_KEY]: null });
  registered = [];
  store.set(pluginsReadyAtom, true);
  store.set(installedPluginsAtom, []);
});
afterEach(async () => {
  await act(async () => registered.forEach((registration) => registration.dispose()));
  store.set(pluginsReadyAtom, false);
  store.set(installedPluginsAtom, []);
  await app.cleanup();
});

const says = (text: string): PluginView => ({ kind: "blocks", blocks: [{ kind: "text", text }] });

function offer(block: Partial<RegisteredBlock> & Pick<RegisteredBlock, "view">) {
  const registration = registerBlockContribution({
    key: "goals:today",
    pluginId: "goals",
    pluginName: "Goals",
    id: "today",
    title: "Today",
    places: ["shelf.wall:above", "stats:above"],
    ...block,
  } as RegisteredBlock);
  registered.push(registration);
  return registration;
}
const builtIn = (id: string) =>
  store.set(installedPluginsAtom, [{ builtin: true, manifest: { id } } as unknown as InstalledPlugin]);
const shown = () => app.screen.queryByRole("region", { name: "Today" });

test("an installed plugin's block first stands in the first of its places only", async () => {
  offer({ view: ({ place }) => says(`Seen on ${place}`) });
  await app.render(
    <>
      <PluginPlace place="shelf.wall:above" />
      <PluginPlace place="stats:above" />
    </>,
  );
  expect(await app.screen.findByText("Seen on shelf.wall:above")).toBeDefined();
  expect(app.screen.getAllByRole("heading", { name: "Today" })).toHaveLength(1);
  expect(app.screen.queryByText("Seen on stats:above")).toBeNull();
});

test("a built-in plugin's stands nowhere until the reader has it stand, and can stand in several places", async () => {
  builtIn("goals");
  offer({ view: ({ place }) => says(`Seen on ${place}`) });
  await app.render(
    <>
      <PluginBlockPlacesSummary />
      <PluginBlockPlaces />
      <PluginPlace place="shelf.wall:above" />
      <PluginPlace place="stats:above" />
    </>,
  );
  expect(app.screen.getByText("Not shown")).toBeDefined();
  expect(shown()).toBeNull();
  // Only the pages it can stand on are offered.
  expect(app.screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Library", "Stats"]);
  const library = app.screen.getByRole("switch", { name: "Today · Above the books" });
  const stats = app.screen.getByRole("switch", { name: "Today" });
  await app.user.click(stats);
  expect(await app.screen.findByText("Seen on stats:above")).toBeDefined();
  await app.user.click(library);
  expect(await app.screen.findByText("Seen on shelf.wall:above")).toBeDefined();
  const saved = () =>
    (app.native.callsTo("set_kv") as { key: string; value: string }[]).findLast(({ key }) => key === PLACES_KEY);
  await eventually(() =>
    expect(JSON.parse(saved()!.value)).toEqual({ "goals:today": ["shelf.wall:above", "stats:above"] }),
  );
  await app.user.click(stats);
  await eventually(() => expect(app.screen.queryByText("Seen on stats:above")).toBeNull());
  expect(app.screen.getByText("Seen on shelf.wall:above")).toBeDefined();
});

test("a block with nothing to say leaves no heading behind, and comes once there is", async () => {
  let text: string | null = null;
  const registration = registerBlockContribution({
    key: "goals:today",
    pluginId: "goals",
    pluginName: "Goals",
    id: "today",
    title: "Today",
    places: ["shelf.wall:above"],
    state: { revision: 0, visible: true, enabled: true },
    view: () => (text === null ? null : says(text)),
  } as RegisteredBlock);
  registered.push(registration);
  await app.render(<PluginPlace place="shelf.wall:above" />);
  await act(async () => {});
  expect(app.screen.queryByRole("heading")).toBeNull();
  text = "Ten minutes";
  await act(async () => {
    await registration.updateState({ revision: 1, visible: true, enabled: true });
  });
  expect(await app.screen.findByText("Ten minutes")).toBeDefined();
  await act(async () => {
    await registration.updateState({ revision: 2, visible: false, enabled: true });
  });
  expect(shown()).toBeNull();
});

test("a block that could not be shown says so under its name, and is asked again on request", async () => {
  let broken = true;
  offer({
    view: async () => {
      if (broken) throw new AppError("network/offline", "socket hang up", { retryable: true });
      return says("Back again");
    },
  });
  await app.render(<PluginPlace place="shelf.wall:above" />);
  expect(await app.screen.findByRole("alert")).toBeDefined();
  expect(shown()!.textContent).toContain("Today");
  expect(shown()!.textContent).not.toContain("socket");
  broken = false;
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByText("Back again")).toBeDefined();
});

test("on a book's page it is told which book it is, and of another one next", async () => {
  const asked: PluginBlockInput[] = [];
  offer({ places: ["book:below"], view: (input) => (asked.push(input), says(`About ${input.book!.id}`)) });
  await app.render(<PluginPlace place="book:below" bookId="dune" />);
  await app.screen.findByText("About dune");
  await app.render(<PluginPlace place="book:below" bookId="emma" />);
  await app.screen.findByText("About emma");
  expect(asked.at(-1)).toEqual({ place: "book:below", book: { id: "emma" } });
});

test("the page keeps its room while the plugins are still starting, and gives it back when none comes", async () => {
  await seedLocalKV({ [HEIGHTS_KEY]: JSON.stringify({ "shelf.wall:above": 90 }) });
  store.set(pluginsReadyAtom, false);
  await app.render(
    <div data-testid="page">
      <PluginPlace place="shelf.wall:above" />
    </div>,
  );
  const page = app.screen.getByTestId("page");
  expect((page.firstElementChild as HTMLElement).style.minHeight).toBe("90px");
  await act(async () => store.set(pluginsReadyAtom, true));
  expect(page.firstElementChild).toBeNull();
});
