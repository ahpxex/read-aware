/**
 * Settings → Customize → Reader header & footer as the desktop app runs it:
 * `HeaderFooterEditor` over the strips the reader saved (device-local
 * settings, through the app's KV seam and its write queue). Only the native
 * store answers (`set_kv`, `set_kv_batch`).
 *
 * Chips are found as a reader finds them: buttons named for their item, in
 * lists named for the position, and arranged by the keyboard alone through
 * each chip's menu of moves and its hide/show button.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { HEADER_FOOTER_SETTINGS_KEY, type HeaderFooterSettings } from "@/domain/settings/header-footer-settings";
import { registerReaderStatusContribution } from "@/features/plugins/state/contributions";
import { headerFooterSettingsAtom } from "@/state/ui";
import { HeaderFooterReset, HeaderFooterEditor } from "./HeaderFooterEditor";

const shown: HeaderFooterSettings = {
  enabled: true,
  slots: {
    "header-left": ["chapter"],
    "header-center": [],
    "header-right": [],
    "footer-left": ["time"],
    "footer-center": [],
    "footer-right": ["progress"],
  },
};

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [HEADER_FOOTER_SETTINGS_KEY]: JSON.stringify(shown) });
});
afterEach(() => app.cleanup());

/** The position's chips, in order, each found by its name. */
function expectChips(position: string, names: string[]) {
  const region = app.within(app.screen.getByRole("list", { name: position }));
  // Each chip holds the button that opens its moves (collapsed, named for the
  // item) and its hide/show button.
  const chips = region.queryAllByRole("button", { expanded: false });
  expect(chips.map((chip) => names.findIndex((name) => region.queryByRole("button", { name }) === chip))).toEqual(
    names.map((_, index) => index),
  );
}

/** The strips the editor last saved on the device. */
function lastSaved(): HeaderFooterSettings {
  const writes = app.native.callsTo("set_kv") as Array<{ key: string; value: string }>;
  const write = writes.findLast((call) => call.key === HEADER_FOOTER_SETTINGS_KEY);
  if (!write) throw new Error("No header and footer were saved");
  return JSON.parse(write.value) as HeaderFooterSettings;
}

test("the keyboard alone moves a chip to another position and along it, with focus kept on it", async () => {
  app.native.answer("set_kv", null);
  await app.render(<HeaderFooterEditor />);
  expectChips("Header left", ["Chapter title"]);
  expectChips("Footer left", ["Time"]);
  expectChips("Not shown", ["Book title", "Page numbers"]);
  const time = () => app.screen.getByRole("button", { name: "Time" });

  time().focus();
  await app.user.keyboard("{Enter}");
  // Alone in its position, it only moves elsewhere.
  expect(app.screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
    "Move to Header left",
    "Move to Header center",
    "Move to Header right",
    "Move to Footer center",
    "Move to Footer right",
  ]);
  await app.user.keyboard("{Enter}");

  expectChips("Header left", ["Chapter title", "Time"]);
  expectChips("Footer left", []);
  expect(app.document.activeElement).toBe(time());
  expect(app.screen.getByText("Time moved to Header left, position 2 of 2.")).toBeDefined();
  await eventually(() => expect(lastSaved().slots["header-left"]).toEqual(["chapter", "time"]));

  await app.user.keyboard("{Enter}");
  expect(app.document.activeElement).toBe(app.screen.getByRole("menuitem", { name: "Move left" }));
  await app.user.keyboard("{Enter}");
  expectChips("Header left", ["Time", "Chapter title"]);
  expect(app.document.activeElement).toBe(time());
  expect(app.screen.getByText("Time moved to Header left, position 1 of 2.")).toBeDefined();
  await eventually(() => expect(lastSaved().slots["header-left"]).toEqual(["time", "chapter"]));
});

test("hiding and showing a chip from its button keeps focus on the chip where it went", async () => {
  app.native.answer("set_kv", null);
  await app.render(<HeaderFooterEditor />);

  app.screen.getByRole("button", { name: "Hide Chapter title" }).focus();
  await app.user.keyboard("{Enter}");
  expectChips("Header left", []);
  expectChips("Not shown", ["Chapter title", "Book title", "Page numbers"]);
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Chapter title" }));
  expect(app.screen.getByText("Chapter title moved to Not shown, position 1 of 3.")).toBeDefined();

  // From the tray, its menu places it in any position.
  await app.user.keyboard("{Enter}{End}{Enter}");
  expectChips("Footer right", ["Reading progress", "Chapter title"]);
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Chapter title" }));
  await eventually(() => expect(lastSaved().slots["footer-right"]).toEqual(["progress", "chapter"]));
});

test("a plugin's status item is arranged like the app's own, and is gone while the plugin is", async () => {
  app.native.answer("set_kv", null);
  const registration = registerReaderStatusContribution({
    key: "reading-time:chapter",
    pluginId: "reading-time",
    pluginName: "Reading time",
    id: "chapter",
    title: "Time left in chapter",
    icon: "clock",
    provide: () => null,
  });
  await app.render(<HeaderFooterEditor />);
  expectChips("Not shown", ["Book title", "Page numbers", "Time left in chapter"]);

  await app.user.click(app.screen.getByRole("button", { name: "Show Time left in chapter" }));
  expectChips("Footer center", ["Time left in chapter"]);
  await eventually(() => expect(lastSaved().slots["footer-center"]).toEqual(["reading-time:chapter"]));

  await act(() => registration.dispose());
  expectChips("Footer center", []);
  expectChips("Not shown", ["Book title", "Page numbers"]);
});

test("a keyboard move the store refuses goes back, and says it was not saved", async () => {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <HeaderFooterEditor />
    </>,
  );
  app.native.fail("set_kv", "db/locked", "database is locked");

  app.screen.getByRole("button", { name: "Reading progress" }).focus();
  await app.user.keyboard("{Enter}{Enter}");

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  await eventually(() => expectChips("Footer right", ["Reading progress"]));
  expectChips("Header left", ["Chapter title"]);
  expect(getDefaultStore().get(headerFooterSettingsAtom).slots).toEqual(shown.slots);
});

test("with the strips off, the chips cannot be moved", async () => {
  await seedLocalKV({ [HEADER_FOOTER_SETTINGS_KEY]: JSON.stringify({ ...shown, enabled: false }) });
  await app.render(<HeaderFooterEditor />);

  expect(app.screen.getByRole("button", { name: "Chapter title" }).hasAttribute("disabled")).toBe(true);
  expect(app.screen.getByRole("button", { name: "Hide Chapter title" }).hasAttribute("disabled")).toBe(true);
});

test("the way back to the default layout is offered once the strips are arranged, and only while they are shown", async () => {
  app.native.answer("set_kv", null);
  await seedLocalKV({ [HEADER_FOOTER_SETTINGS_KEY]: null });
  await app.render(
    <>
      <HeaderFooterReset />
      <HeaderFooterEditor />
    </>,
  );
  const reset = () => app.screen.queryByRole("button", { name: "Reset to defaults" });
  const strips = () => app.screen.getByRole("switch", { name: "Show header and footer" });
  if (strips().getAttribute("aria-checked") !== "true") await app.user.click(strips());
  expect(reset()).toBeNull();

  await app.user.click(app.screen.getByRole("button", { name: "Hide Chapter title" }));
  expect(reset()).not.toBeNull();
  await app.user.click(strips());
  expect(reset()).toBeNull();
  await app.user.click(strips());
  await app.user.click(reset()!);
  expect(app.screen.getByRole("button", { name: "Hide Chapter title" })).toBeDefined();
  expect(reset()).toBeNull();
});
