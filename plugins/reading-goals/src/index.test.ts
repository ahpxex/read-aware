import { beforeEach, expect, test } from "bun:test";
import type { PluginContext, PluginView } from "@read-aware/plugin-types";
import { dayOf } from "./goal";
import plugin from "./index";

const MINUTE = 60_000;
type Block = { view(input: unknown): Promise<PluginView> };
type Status = { provide(input: unknown): Promise<string | null> };

let standing: Block;
let status: Status;
let states: { revision: number }[];
let settings: Record<string, unknown>;
let daily: Record<string, number>;
let changed: () => Promise<void>;
let sat: () => void;

const registry = (keep: (item: never) => void) => ({
  register(item: never) {
    keep(item);
    return { dispose() {}, updateState: async (state: { revision: number }) => (states.push(state), {}) };
  },
});
const start = (locale = "en") =>
  plugin.activate({
    locale,
    contributions: {
      blocks: registry((item) => (standing = item)),
      readerStatus: registry((item) => (status = item)),
    },
    services: {
      storage: { get: () => settings, onChange: (handler: () => Promise<void>) => ((changed = handler), {}) },
    },
    domains: {
      reading: {
        events: { subscribe: (_event: string, handler: () => void) => ((sat = handler), {}) },
        queries: { stats: { overview: async () => ({ daily }) } },
      },
    },
  } as unknown as PluginContext);

const day = (ago: number) => {
  const date = new Date();
  date.setDate(date.getDate() - ago);
  return dayOf(date);
};
/** The bar and the line under it. */
async function shown() {
  const view = await standing.view({ place: "shelf.wall:above" });
  const [group] = (view as Extract<PluginView, { kind: "blocks" }>).blocks;
  const [bar, line] = (
    group as unknown as { blocks: [{ value: number; max: number; label: string }, { text: string }] }
  ).blocks;
  return { value: bar.value, max: bar.max, label: bar.label, line: line.text };
}

beforeEach(() => {
  states = [];
  settings = {};
  daily = {};
});

test("on the way: how far, how much to go, and the days before", async () => {
  daily = { [day(0)]: 12 * MINUTE, [day(1)]: 30 * MINUTE, [day(2)]: 40 * MINUTE };
  await start();
  expect(await shown()).toEqual({ value: 12, max: 30, label: "12 of 30 min", line: "18 min to go · 2 days in a row" });
  expect(await status.provide({})).toBe("12 of 30 min");
});

test("met: the bar is full, whatever was read over it", async () => {
  settings = { minutes: 20 };
  daily = { [day(0)]: 75 * MINUTE };
  await start();
  expect(await shown()).toEqual({ value: 20, max: 20, label: "75 min", line: "Goal met for today" });
  expect(await status.provide({})).toBe("Goal met for today");
});

test("in the reader's language", async () => {
  daily = { [day(0)]: 12 * MINUTE, [day(1)]: 30 * MINUTE, [day(2)]: 40 * MINUTE };
  await start("zh-Hans");
  expect(await shown()).toMatchObject({ label: "12 / 30分钟", line: "还差18分钟 · 连续 2 天" });
});

test("a new goal, and a sitting once it has settled, are shown at once", async () => {
  await start();
  await changed();
  expect(states).toMatchObject([{ revision: 1 }, { revision: 1 }]);
  sat();
  sat();
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  expect(states).toMatchObject([{ revision: 1 }, { revision: 1 }, { revision: 2 }, { revision: 2 }]);
});
