import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  BatteryCharging,
  BatteryEmpty,
  BatteryFull,
  BatteryHigh,
  BatteryLow,
  BatteryMedium,
  BatteryWarning,
  type Icon,
} from "@phosphor-icons/react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";
import { registerReaderStatusContribution } from "@/features/plugins/state/contributions";
import type { HeaderFooterLayout } from "../lib/header-footer-layout";
import type { ScrollMotion } from "../lib/scroll-motion";
import { ReaderHeaderFooter } from "./ReaderHeaderFooter";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const layout: HeaderFooterLayout = {
  header: { left: ["bookTitle"], center: [], right: ["chapter"] },
  footer: { left: ["progress"], center: [], right: ["pages", "battery"] },
};
const strips = (props: Partial<Parameters<typeof ReaderHeaderFooter>[0]> = {}) => (
  <ReaderHeaderFooter
    layout={layout}
    palette={BUILTIN_READER_PALETTES.light}
    dimmed={false}
    book={{ id: "moby-dick", title: "Moby-Dick" }}
    chapter={{ title: "Loomings", span: { start: 0.2, end: 0.3 } }}
    progress={0.256}
    currentPage={12}
    totalPages={400}
    {...props}
  />
);
const header = () => app.screen.getByLabelText("Header");
const footer = () => app.screen.getByLabelText("Footer");

test("each strip shows what is placed in it", async () => {
  await app.render(strips());
  expect(header().textContent).toBe("Moby-DickLoomings");
  expect(footer().textContent).toBe("26%12 / 400");
});

test("a strip without items is not there, and an item with nothing to say leaves no trace", async () => {
  await app.render(strips({ layout: { header: null, footer: layout.footer }, progress: undefined, totalPages: 0 }));
  expect(app.screen.queryByLabelText("Header")).toBeNull();
  expect(footer().textContent).toBe("");
});

test("a page below the top bar's room has its header strip in the middle of that room", async () => {
  await app.render(strips({ headerInBarRoom: true }));
  expect(header().style.top).toBe("var(--ra-safe-top-full)");
  expect(header().style.bottom).toBe("calc(100% - var(--ra-reader-bar-height-full))");
  expect(footer().style.height).toBe("24px");
});

test("under the controls the strips fade and keep their place", async () => {
  await app.render(strips({ dimmed: true }));
  expect([header().style.opacity, footer().style.opacity]).toEqual(["0", "0"]);
  await app.render(strips());
  expect([header().style.opacity, footer().style.opacity]).toEqual(["1", "1"]);
});

test("while the text scrolls past the strips step aside, and come back at rest", async () => {
  let scrolling = false;
  const told = new Set<() => void>();
  const scroll = (next: boolean) =>
    act(() => {
      scrolling = next;
      for (const changed of told) changed();
    });
  const scrollMotion: ScrollMotion = {
    current: () => scrolling,
    subscribe: (changed) => {
      told.add(changed);
      return () => told.delete(changed);
    },
    attach: () => () => {},
  };
  const opacity = () => [header().style.opacity, footer().style.opacity];
  await app.render(strips({ scrollMotion }));
  expect(opacity()).toEqual(["1", "1"]);
  await scroll(true);
  expect(opacity()).toEqual(["0", "0"]);
  await scroll(false);
  expect(opacity()).toEqual(["1", "1"]);
  // At rest under the controls they stay away.
  await app.render(strips({ scrollMotion, dimmed: true }));
  expect(opacity()).toEqual(["0", "0"]);
});

test("a plugin's item says what the plugin has for the page, asked once, and again when it has something new", async () => {
  const asked: unknown[] = [];
  let minutes = 6;
  const registration = registerReaderStatusContribution({
    key: "time:left",
    pluginId: "time",
    pluginName: "Time",
    id: "left",
    title: "Time left",
    provide: async (input) => {
      asked.push(input);
      return `${minutes} min left`;
    },
  });
  const status = {
    layout: { header: null, footer: { left: ["time:left" as const], center: [], right: ["progress" as const] } },
  };
  await app.render(strips(status));
  await eventually(() => expect(footer().textContent).toBe("6 min left26%"));
  await app.render(strips(status));
  expect(asked).toEqual([
    {
      book: { id: "moby-dick", title: "Moby-Dick" },
      place: { fraction: 0.256, page: 12, pages: 400, chapter: { title: "Loomings", start: 0.2, end: 0.3 } },
    },
  ]);

  minutes = 5;
  await act(() => registration.updateState({ revision: 1, visible: true, enabled: true }));
  await eventually(() => expect(footer().textContent).toBe("5 min left26%"));
  await act(() => registration.updateState({ revision: 2, visible: false, enabled: true }));
  expect(footer().textContent).toBe("26%");
  await act(() => registration.dispose());
  expect(asked).toHaveLength(2);
});

const BATTERY: Array<[level: number, charging: boolean, icon: Icon, text: string]> = [
  [1, false, BatteryFull, "100%"],
  [0.95, false, BatteryFull, "95%"],
  [0.94, false, BatteryHigh, "94%"],
  [0.6, false, BatteryHigh, "60%"],
  [0.59, false, BatteryMedium, "59%"],
  [0.35, false, BatteryMedium, "35%"],
  [0.34, false, BatteryLow, "34%"],
  [0.15, false, BatteryLow, "15%"],
  [0.14, false, BatteryWarning, "14%"],
  [0, false, BatteryEmpty, "0%"],
  [0.14, true, BatteryCharging, "14%"],
];

test("on a phone the battery is drawn as full as it is, or charging, beside its level", async () => {
  Object.defineProperty(app.window.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
  });
  // The drawing says no more than the level beside it, so it has no name: told apart by its shape.
  const shape = (markup: Element | string) => {
    const box = app.document.createElement("div");
    box.innerHTML = typeof markup === "string" ? markup : markup.outerHTML;
    return box.querySelector("path")!.getAttribute("d");
  };
  const batteryOnly = { header: null, footer: { left: [], center: [], right: ["battery" as const] } };
  for (const [level, charging, Expected, text] of BATTERY) {
    app.native.answer("battery_status", { level, charging });
    await app.render(<div key={`${level}-${charging}`}>{strips({ layout: batteryOnly })}</div>);
    await eventually(() => expect(footer().textContent).toBe(text));
    expect([level, shape(footer().querySelector("svg")!)]).toEqual([level, shape(renderToStaticMarkup(<Expected />))]);
  }
});

test("no battery to read shows none", async () => {
  await app.render(strips());
  expect(footer().querySelector("svg")).toBeNull();
  expect(app.native.callsTo("battery_status")).toEqual([]);
});
