import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { FoliateRenderer } from "../lib/foliate-engine";
import { useReaderRest } from "./useReaderRest";

let app: AppDom;
let told: boolean[];
const renderer = { setAtRest: (atRest: boolean) => told.push(atRest) } as unknown as FoliateRenderer;

function Reader({ standby, engine = renderer }: { standby: boolean; engine?: FoliateRenderer }) {
  useReaderRest(engine, standby);
  return null;
}
const advance = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

beforeEach(async () => {
  told = [];
  app = await installAppDom();
  jest.useFakeTimers();
  // The timers of the page are the faked ones.
  window.setTimeout = ((task: () => void, ms: number) => setTimeout(task, ms)) as never;
  window.clearTimeout = ((id: never) => clearTimeout(id)) as never;
});
afterEach(async () => {
  jest.useRealTimers();
  await app.cleanup();
});

test("a book left on the shelf lets go of the pages around the shown one, though not at once", async () => {
  await app.render(<Reader standby={false} />);
  await app.render(<Reader standby />);
  await advance(1_500);
  expect(told).toEqual([false]);
  await advance(1_000);
  expect(told).toEqual([false, true]);
  await app.render(<Reader standby={false} />);
  expect(told).toEqual([false, true, false]);
});

test("a book opened again soon keeps its pages", async () => {
  await app.render(<Reader standby />);
  await advance(1_500);
  await app.render(<Reader standby={false} />);
  await advance(10_000);
  expect(told).toEqual([false]);
});

test("an engine whose pages are text has nothing to let go of", async () => {
  await app.render(<Reader standby engine={{} as FoliateRenderer} />);
  await advance(10_000);
  expect(told).toEqual([]);
});
