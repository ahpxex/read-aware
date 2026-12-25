import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRef } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { ActiveReadingClock } from "../lib/reading-session-policy";
import { TextUnitReadoutChip } from "./TextUnitReadoutChip";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const chip = (props: Partial<Parameters<typeof TextUnitReadoutChip>[0]> = {}) => (
  <TextUnitReadoutChip
    visible
    containerRef={createRef()}
    progress={{ ordinal: 11, total: 87 }}
    showProgress
    sessionTimer
    readingClock={new ActiveReadingClock(performance.now(), true)}
    {...props}
  />
);
const place = () => app.screen.queryByLabelText("Position in chapter: 12 / 87");
const time = () => app.screen.queryByLabelText(/^Time this session: /);

test("the chip says the place in the chapter, counted from one, and the time of the session", async () => {
  await app.render(chip());
  expect(place()?.textContent).toBe("12 / 87");
  expect(time()?.textContent).toBe("0:00");
});

test("each readout stands alone where the other is off or has nothing to say", async () => {
  await app.render(chip({ sessionTimer: false }));
  expect([!!place(), !!time()]).toEqual([true, false]);
  await app.render(chip({ showProgress: false }));
  expect([!!place(), !!time()]).toEqual([false, true]);
  await app.render(chip({ progress: null }));
  expect([!!place(), !!time()]).toEqual([false, true]);
});

test("with nothing to say, or the mode off, there is no chip", async () => {
  for (const props of [
    { showProgress: false, sessionTimer: false },
    { progress: null, sessionTimer: false },
    { visible: false },
  ]) {
    await app.render(chip(props));
    expect(app.screen.queryByRole("button")).toBeNull();
  }
});

test("a click trades the session's time for the time of day and back", async () => {
  await app.render(chip());
  await app.user.click(
    app.screen.getByRole("button", { name: /Time this session: 0:00$/, description: "Show current time" }),
  );
  expect(app.screen.getByLabelText(/^Current time: \d{1,2}:\d{2}/)).toBeDefined();
  await app.user.click(app.screen.getByRole("button", { name: /Current time: /, description: "Show session time" }));
  expect(time()?.textContent).toBe("0:00");
});

test("without a timer a click changes nothing", async () => {
  await app.render(chip({ sessionTimer: false }));
  await app.user.click(app.screen.getByRole("button", { name: "Position in chapter: 12 / 87" }));
  expect(place()).not.toBeNull();
  expect(app.screen.queryByLabelText(/^Current time: /)).toBeNull();
});
