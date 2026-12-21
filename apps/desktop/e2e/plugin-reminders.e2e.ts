import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { closeSettings, expectStillOpen, openPluginPage, openSettings } from "./ui";

describe("the Reminders plugin", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  test("creates a weekly reminder, turns it off, edits it and deletes it", async () => {
    const settings = await openPluginPage(app, "Reminders");
    await expect(settings.getByText(/^No reminders yet\./)).toBeVisible();
    await settings.getByRole("button", { name: "New reminder" }).click();
    await settings.getByRole("textbox", { name: "Title" }).fill("Read chapter 4");
    await settings.getByRole("button", { name: "Weekly" }).click();
    const days = settings.getByRole("group", { name: "On" });
    // Today's weekday starts checked; pick Monday and Sunday alone.
    for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) {
      const box = days.getByRole("checkbox", { name: day });
      if (day === "Mon" || day === "Sun") await box.check();
      else await box.uncheck();
    }
    await settings.getByRole("combobox", { name: "Time — Hours" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "07" }).click();
    await settings.getByRole("combobox", { name: "Time — Minutes" }).click();
    await app.getByRole("listbox").getByRole("option", { name: "30" }).click();
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    const row = settings.getByRole("button", { name: /^Read chapter 4 Mon, Sun at 7:30 AM · next (Sun|Mon), / });
    await expect(row).toBeVisible();

    await row.click();
    const on = settings.getByRole("switch", { name: "On", exact: true });
    await on.click();
    await expect(on).not.toBeChecked();
    await settings.getByRole("button", { name: "Edit", exact: true }).click();
    await settings.getByRole("textbox", { name: "Title" }).fill("Read chapter 5");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Read chapter 5 Mon, Sun at 7:30 AM · off" })).toBeVisible();

    await settings.getByRole("button", { name: /^Read chapter 5 / }).click();
    await settings.getByRole("button", { name: "Delete reminder" }).click();
    await expect(settings.getByText(/^No reminders yet\./)).toBeVisible();
    await closeSettings(app);
  });

  test("lets this device ring reminders only while it runs", async () => {
    const provided = () => app.invoke<string | null>("get_kv", { key: "device:reminders-provider" });
    await expect(async () => assert(await provided()).toBe("true")).toPass();
    let toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Reminders" });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(async () => assert(await provided()).toBe("false")).toPass();
    await closeSettings(app);

    toggle = (await openSettings(app, "Plugins")).getByRole("switch", { name: "Enable Reminders" });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(async () => assert(await provided()).toBe("true")).toPass();
    await closeSettings(app);
  });

  test("Escape in the Reminders editor closes its time list, then Settings", async () => {
    const settings = await openPluginPage(app, "Reminders");
    await settings.getByRole("button", { name: "New reminder" }).click();
    await settings.getByRole("combobox", { name: "Time — Hours" }).click();
    const hours = app.getByRole("listbox");
    await expect(hours).toBeVisible();
    // One layer per press: the hour list, then Settings with the editor in it.
    await app.keyboard.press("Escape");
    await expect(hours).toHaveCount(0);
    await expectStillOpen(settings);
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });
});
