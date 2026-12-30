import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { Dialog } from "./Dialog";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const HINT = "Closing the window keeps ReadAware in the menu bar.";
const row = (
  <SettingsRow
    title="Keep running"
    hint={HINT}
    control={<Toggle aria-label="Keep running" checked={false} onChange={() => {}} />}
  />
);
const mark = () => dom.screen.getByRole("button", { name: "About Keep running", description: HINT });
const tip = () => dom.screen.queryByRole("tooltip");

test("a row's hint stands behind a mark named by the row, and a screen reader hears it unopened", async () => {
  await dom.render(row);
  expect(mark().getAttribute("type")).toBe("button");
  expect(tip()).toBeNull();
  // The control keeps the row's name to itself.
  expect(dom.screen.getByRole("switch", { name: "Keep running" })).toBeDefined();
});

test("a press opens the hint and another closes it", async () => {
  await dom.render(row);
  await dom.user.click(mark());
  expect(tip()?.textContent).toBe(HINT);
  await dom.user.click(mark());
  expect(tip()).toBeNull();
});

test("a press elsewhere closes the hint", async () => {
  await dom.render(row);
  await dom.user.click(mark());
  await dom.user.click(dom.screen.getByRole("switch", { name: "Keep running" }));
  expect(tip()).toBeNull();
});

test("the keyboard's focus shows the hint, and Escape closes it without closing the dialog around it", async () => {
  function Settings() {
    const [open, setOpen] = useState(true);
    return (
      <Dialog open={open} onClose={() => setOpen(false)} aria-label="Settings">
        {row}
      </Dialog>
    );
  }
  await dom.render(<Settings />);
  await act(async () => mark().focus());
  expect(tip()?.textContent).toBe(HINT);
  await dom.user.keyboard("{Escape}");
  expect(tip()).toBeNull();
  expect(dom.screen.getByRole("dialog", { name: "Settings" })).toBeDefined();
});
