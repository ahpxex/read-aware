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
import type { PluginSectionInput, PluginView } from "@read-aware/plugin-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { PluginSectionPlaces, PluginSectionPlacesSummary } from "@/features/settings/components/PluginSectionPlaces";
import type { InstalledPlugin, RegisteredSection } from "../lib/plugin-types";
import { registerSectionContribution } from "../state/contributions";
import { installedPluginsAtom, pluginsReadyAtom } from "../state/installed-plugins";
import { PluginSections } from "./PluginSections";

const PLACES_KEY = "read-aware-plugin-sections";
const HEIGHTS_KEY = "read-aware-plugin-section-heights";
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

function offer(section: Partial<RegisteredSection> & Pick<RegisteredSection, "view">) {
  const registration = registerSectionContribution({
    key: "goals:today",
    pluginId: "goals",
    pluginName: "Goals",
    id: "today",
    title: "Today",
    places: ["shelf", "stats"],
    ...section,
  } as RegisteredSection);
  registered.push(registration);
  return registration;
}
const builtIn = (id: string) =>
  store.set(installedPluginsAtom, [{ builtin: true, manifest: { id } } as unknown as InstalledPlugin]);
const block = () => app.screen.queryByRole("region", { name: "Today" });

test("an installed plugin's block first stands in the first of its places only", async () => {
  offer({ view: ({ place }) => says(`Seen on ${place}`) });
  await app.render(
    <>
      <PluginSections place="shelf" />
      <PluginSections place="stats" />
    </>,
  );
  expect(await app.screen.findByText("Seen on shelf")).toBeDefined();
  expect(app.screen.getAllByRole("heading", { name: "Today" })).toHaveLength(1);
  expect(app.screen.queryByText("Seen on stats")).toBeNull();
});

test("a built-in plugin's stands nowhere until the reader has it stand, and can stand in several places", async () => {
  builtIn("goals");
  offer({ view: ({ place }) => says(`Seen on ${place}`) });
  await app.render(
    <>
      <PluginSectionPlacesSummary />
      <PluginSectionPlaces />
      <PluginSections place="shelf" />
      <PluginSections place="stats" />
    </>,
  );
  expect(app.screen.getByText("Not shown")).toBeDefined();
  expect(block()).toBeNull();
  // Only the pages it can stand on are offered.
  expect(app.screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Library", "Stats"]);
  const [library, stats] = app.screen.getAllByRole("switch", { name: "Today" });
  await app.user.click(stats!);
  expect(await app.screen.findByText("Seen on stats")).toBeDefined();
  await app.user.click(library!);
  expect(await app.screen.findByText("Seen on shelf")).toBeDefined();
  const saved = () =>
    (app.native.callsTo("set_kv") as { key: string; value: string }[]).findLast(({ key }) => key === PLACES_KEY);
  await eventually(() => expect(JSON.parse(saved()!.value)).toEqual({ "goals:today": ["shelf", "stats"] }));
  await app.user.click(stats!);
  await eventually(() => expect(app.screen.queryByText("Seen on stats")).toBeNull());
  expect(app.screen.getByText("Seen on shelf")).toBeDefined();
});

test("a block with nothing to say leaves no heading behind, and comes once there is", async () => {
  let text: string | null = null;
  const registration = registerSectionContribution({
    key: "goals:today",
    pluginId: "goals",
    pluginName: "Goals",
    id: "today",
    title: "Today",
    places: ["shelf"],
    state: { revision: 0, visible: true, enabled: true },
    view: () => (text === null ? null : says(text)),
  } as RegisteredSection);
  registered.push(registration);
  await app.render(<PluginSections place="shelf" />);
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
  expect(block()).toBeNull();
});

test("a block that could not be shown says so under its name, and is asked again on request", async () => {
  let broken = true;
  offer({
    view: async () => {
      if (broken) throw new AppError("network/offline", "socket hang up", { retryable: true });
      return says("Back again");
    },
  });
  await app.render(<PluginSections place="shelf" />);
  expect(await app.screen.findByRole("alert")).toBeDefined();
  expect(block()!.textContent).toContain("Today");
  expect(block()!.textContent).not.toContain("socket");
  broken = false;
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByText("Back again")).toBeDefined();
});

test("on a book's page it is told of the book, and of another one next", async () => {
  const asked: PluginSectionInput[] = [];
  offer({ places: ["book"], view: (input) => (asked.push(input), says(`About ${input.book!.title}`)) });
  await app.render(<PluginSections place="book" book={{ id: "dune", title: "Dune" }} />);
  await app.screen.findByText("About Dune");
  await app.render(<PluginSections place="book" book={{ id: "emma", title: "Emma" }} />);
  await app.screen.findByText("About Emma");
  expect(asked.at(-1)).toEqual({ place: "book", book: { id: "emma", title: "Emma" } });
});

test("the page keeps its room while the plugins are still starting, and gives it back when none comes", async () => {
  await seedLocalKV({ [HEIGHTS_KEY]: JSON.stringify({ shelf: 90 }) });
  store.set(pluginsReadyAtom, false);
  await app.render(
    <div data-testid="page">
      <PluginSections place="shelf" />
    </div>,
  );
  const page = app.screen.getByTestId("page");
  expect((page.firstElementChild as HTMLElement).style.minHeight).toBe("90px");
  await act(async () => store.set(pluginsReadyAtom, true));
  expect(page.firstElementChild).toBeNull();
});
