/** Every kind of view a plugin can show, through a plugin that shows them all; and a plugin's way from the marketplace and back off the device. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { connectModel } from "./ai";
import { FakeModel } from "./fake-model";
import { refuseListing, refuseReports, release, sentReports, standInForMarketplace } from "./marketplace";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeDetails,
  closeSettings,
  goTo,
  installPluginFolder,
  leaveReader,
  openBook,
  openDetails,
  openPluginPage,
  openSettings,
  openSettingsPage,
  readToTheEnd,
  showReaderControls,
} from "./ui";

const SPECIMENS = join(import.meta.dir, "specimen-plugin");

/** A plugin's header action starts out in the header's More menu. */
async function fromMore(app: App, action: string): Promise<void> {
  await app.getByRole("button", { name: "More", exact: true }).click();
  await app.getByRole("button", { name: action, exact: true }).click();
}

const toast = (app: App, text: string) => app.getByRole("status").filter({ hasText: text });

describe("what a plugin shows", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await installPluginFolder(app, SPECIMENS, "View Specimens");
    await closeSettings(app);
  });
  afterAll(() => app?.close());

  /** Runs `check` on one of the plugin's views, opened from the plugin's page. */
  async function specimen(name: string, check: (page: Locator) => Promise<void>): Promise<void> {
    const main = app.getByRole("main");
    await fromMore(app, "Specimens");
    await main.getByRole("button", { name, exact: true }).click();
    await check(main);
    await goTo(app, "Library");
  }

  test("a table is sorted by its columns, and a row opens", async () => {
    await specimen("Table", async (page) => {
      const cities = async () =>
        (await page.getByRole("row").allInnerTexts()).slice(1).map((row) => row.trim().split(/\s/)[0]);
      const sorted = (order: string[]) => expect(async () => assert(await cities()).toEqual(order)).toPass();
      await sorted(["Oslo", "Bergen", "Tromsø"]);
      await page.getByRole("button", { name: "City" }).click();
      await sorted(["Bergen", "Oslo", "Tromsø"]);
      await page.getByRole("button", { name: "City" }).click();
      await sorted(["Tromsø", "Oslo", "Bergen"]);
      await page.getByRole("button", { name: "People, thousands" }).click();
      await sorted(["Tromsø", "Bergen", "Oslo"]);
      await expect(page.getByRole("columnheader", { name: "People, thousands" })).toHaveAttribute(
        "aria-sort",
        "ascending",
      );
      await page.getByRole("button", { name: "Open Bergen" }).click();
      await expect(page.getByText("All about Bergen.")).toBeVisible();
      await app.getByRole("button", { name: "Back", exact: true }).click();
      await sorted(["Tromsø", "Bergen", "Oslo"]);
    });
  });

  test("a tree is opened and walked with the pointer and with the keyboard", async () => {
    await specimen("Tree", async (page) => {
      const item = (name: string) => page.getByRole("treeitem", { name });
      await expect(item("Owl")).toHaveCount(0);
      await page.getByRole("button", { name: "Expand Birds" }).click();
      await item("Wren").click();
      await expect(toast(app, "Chosen: Wren")).toBeVisible();
      await page.getByRole("button", { name: "Collapse Birds" }).click();
      await expect(item("Wren")).toHaveCount(0);

      await item("Birds").focus();
      await app.keyboard.press("ArrowRight");
      await expect(item("Owl")).toBeVisible();
      await app.keyboard.press("ArrowRight");
      await expect(item("Owl")).toBeFocused();
      await app.keyboard.press("End");
      await expect(item("Fox")).toBeFocused();
      await app.keyboard.press("Enter");
      await expect(toast(app, "Chosen: Fox")).toBeVisible();
      await app.keyboard.press("Home");
      await app.keyboard.press("ArrowLeft");
      await expect(item("Owl")).toHaveCount(0);
    });
  });

  test("an editor keeps the text it is told to, and says why it will not", async () => {
    await specimen("Editor", async (page) => {
      const text = page.getByRole("textbox", { name: "Text" });
      await expect(text).toHaveValue("A first line.");
      await text.fill("A bad line.");
      await page.getByRole("button", { name: "Keep it" }).click();
      await expect(page.getByText("Not that word.")).toBeVisible();
      await expect(text).toHaveValue("A bad line.");
      await text.fill("A better line.");
      await expect(page.getByText("14 / 40")).toBeVisible();
      await text.press("ControlOrMeta+Enter");
      await expect(toast(app, "Kept: A better line.")).toBeVisible();
    });
    // Given up, the text is as it was kept.
    await specimen("Editor", async (page) => {
      const text = page.getByRole("textbox", { name: "Text" });
      await expect(text).toHaveValue("A better line.");
      await text.fill("Never mind.");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(text).toHaveCount(0);
    });
    await specimen("Editor", (page) =>
      expect(page.getByRole("textbox", { name: "Text" })).toHaveValue("A better line."),
    );
  });

  test("a long list goes page by page, and one that searches asks the plugin", async () => {
    await specimen("Pages", async (page) => {
      const back = page.getByRole("button", { name: "Previous page" });
      const on = page.getByRole("button", { name: "Next page" });
      await expect(back).toBeDisabled();
      await on.click();
      await expect(page.getByText("Row of page 2")).toBeVisible();
      await on.click();
      await expect(page.getByText("Page 3 of 3")).toBeVisible();
      await expect(on).toBeDisabled();
      await back.click();
      await expect(page.getByText("Row of page 2")).toBeVisible();
    });
    await specimen("Finder", async (page) => {
      const field = page.getByRole("searchbox", { name: "Find a tree" });
      await field.fill("b");
      await expect(page.getByText("alder")).toHaveCount(0);
      await expect(page.getByText("birch")).toBeVisible();
      await field.fill("z");
      await expect(page.getByText("No matching items")).toBeVisible();
      await field.fill("as");
      await expect(page.getByText("ash")).toBeVisible();
      await field.press("Enter");
      await expect(toast(app, "Found: ash")).toBeVisible();
    });
  });

  test("a diary shows the time asked for, and what is searched in it", async () => {
    await specimen("Timeline", async (page) => {
      await expect(page.getByText("Wrote a test")).toBeVisible();
      await expect(page.getByText("Bought a boat")).toHaveCount(0);
      await page.getByRole("tab", { name: "All" }).click();
      await expect(page.getByText("Bought a boat")).toBeVisible();
      // By a word that is not shown.
      await page.getByRole("searchbox", { name: "Search the diary" }).fill("sea");
      await expect(page.getByText("Wrote a test")).toHaveCount(0);
      await expect(page.getByText("Bought a boat")).toBeVisible();
    });
  });

  test("a form hands over what its fields hold, once they hold what it asks for", async () => {
    await specimen("Form", async (page) => {
      const pick = async (field: string, option: string) => {
        await page.getByRole("combobox", { name: field }).click();
        await app.getByRole("option", { name: option, exact: true }).click();
      };
      const send = page.getByRole("button", { name: "Plan it" });
      await send.click();
      await expect(page.getByText("Say where.")).toBeVisible();

      await page.getByRole("textbox", { name: "Where to" }).fill("Narvik");
      await page.getByRole("textbox", { name: "Why" }).fill("To see the end of the line");
      const days = page.getByRole("spinbutton", { name: "Days" });
      await days.fill("30");
      await page.getByRole("checkbox", { name: "A book" }).click();
      await send.click();
      await expect(page.getByText("Enter a number from 1 to 9.")).toBeVisible();
      await days.fill("5");
      await page.getByRole("checkbox", { name: "A coat" }).click();
      await pick("Leaving on — Month", "July");
      await pick("Leaving at — Hours", "10");
      await pick("Travel by", "Boat");
      await page.getByRole("button", { name: "First", exact: true }).click();
      await page.getByRole("switch", { name: "Come back" }).click();
      const who = page.getByRole("textbox", { name: "Which friends" });
      await expect(who).toHaveCount(0);
      await page.getByRole("checkbox", { name: "Bring friends" }).click();
      await who.fill("All of them");
      await pick("Hotel", "The Grand");
      // A list the plugin makes up need not hold the answer.
      await pick("Hotel", "Enter manually…");
      const hotel = page.getByRole("textbox", { name: "Hotel" });
      await hotel.fill("A tent");
      await hotel.press("Tab");
      await send.click();
      await expect(page.getByText("Planned", { exact: true })).toBeVisible();
      assert(JSON.parse(await page.getByText(/^\{.*\}$/).innerText())).toEqual({
        where: "Narvik",
        why: "To see the end of the line",
        days: 5,
        on: "2026-07-05",
        at: "10:30",
        by: "boat",
        class: "first",
        pack: ["coat"],
        return: true,
        friends: true,
        who: "All of them",
        hotel: "A tent",
      });
    });
  });

  test("work in progress is stopped, and a dialog beside the book closes when the plugin is done", async () => {
    await specimen("Progress", async (page) => {
      await expect(page.getByRole("progressbar", { name: "Copying" })).toHaveAttribute("aria-valuenow", "2");
      await page.getByRole("button", { name: "Stop copying" }).click();
      await expect(toast(app, "Stopped: copying")).toBeVisible();
      await page.getByRole("button", { name: "Ask first" }).click();
      await expect(page.getByRole("textbox", { name: "Text" })).toBeVisible();
    });
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await fromMore(app, "Specimens beside the book");
    await app.getByRole("button", { name: "Progress", exact: true }).click();
    const dialog = app.getByRole("dialog", { name: "Progress" });
    await dialog.getByRole("button", { name: "Leave" }).click();
    await expect(toast(app, "Left")).toBeVisible();
    await expect(dialog).toHaveCount(0);
  });

  test("a plugin's actions are put in the bars themselves, where one opens its page and one a popup", async () => {
    await leaveReader(app);
    /** Moves an action from a bar's More menu into the bar, by its keyboard menu. */
    const pin = async (bar: string, action: string) => {
      const settings = await openSettingsPage(app, "Customize", bar);
      const item = settings
        .getByRole("list", { name: `${bar}: More menu`, exact: true })
        .getByRole("button", { name: action, exact: true });
      await item.focus();
      await app.keyboard.press("Enter");
      await app.getByRole("menuitem", { name: `Move to ${bar}` }).click();
      await expect(item).toHaveCount(0);
    };
    await pin("Shelf header", "Specimens");
    await pin("Reader header", "Specimens beside the book");
    await closeSettings(app);

    await app.getByRole("button", { name: "Specimens", exact: true }).click();
    await expect(app.getByRole("main").getByRole("button", { name: "Table", exact: true })).toBeVisible();
    await goTo(app, "Library");

    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    const action = app.getByRole("button", { name: "Specimens beside the book", exact: true });
    await action.click();
    const popup = app.getByRole("dialog", { name: "Specimens beside the book" });
    await popup.getByRole("button", { name: "Table", exact: true }).click();
    const table = app.getByRole("dialog", { name: "Table" });
    await expect(table.getByRole("button", { name: "Open Bergen" })).toBeVisible();
    // Escape closes one layer at a time.
    await app.keyboard.press("Escape");
    await expect(table).toHaveCount(0);
    await expect(popup).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
  });
});

describe("a plugin's block on the app's pages", () => {
  let app: LaunchedApp;
  const title = BOOKS.refactoring.title;
  const model = FakeModel.start();
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
    await installPluginFolder(app, SPECIMENS, "View Specimens");
    await closeSettings(app);
    // The Agent's page is about setting it up until it is.
    await connectModel(app, model);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  const block = () => app.getByRole("region", { name: "Specimen block" });

  test("it stands on a book's details at first, tells of the book and leads further", async () => {
    const details = await openDetails(app, title);
    await expect(block().getByText("book:below: a book")).toBeVisible();
    await block().getByRole("button", { name: "Tell more" }).click();
    await expect(block().getByText("More of book:below.")).toBeVisible();
    await block().getByRole("button", { name: "Back", exact: true }).click();
    await expect(block().getByText("book:below: a book")).toBeVisible();
    await expect(details.getByRole("button", { name: "Close" })).toBeVisible();
    await closeDetails(app);
    await goTo(app, "Agent");
    await expect(app.getByRole("textbox").first()).toBeVisible();
    await expect(block()).toHaveCount(0);
  });

  test("the reader has it stand on other pages instead", async () => {
    const settings = await openSettingsPage(app, "Customize", "On the app’s pages");
    const at = (page: string) =>
      settings.getByRole("region", { name: page, exact: true }).getByRole("switch", { name: "Specimen block" });
    await expect(at("Book details")).toHaveAttribute("aria-checked", "true");
    await at("Book details").click();
    await at("Agent").click();
    await at("After a book’s last page").click();
    await closeSettings(app);
    await expect(block().getByText("agent:below", { exact: true })).toBeVisible();

    await goTo(app, "Library");
    await openDetails(app, title);
    await expect(block()).toHaveCount(0);
    await closeDetails(app);

    await openBook(app, title);
    const end = await readToTheEnd(app, title);
    await expect(end.getByRole("region", { name: "Specimen block" }).getByText("book-end:below: a book")).toBeVisible();
    await leaveReader(app);
  });

  test("switched off with its plugin, it comes back where it stood", async () => {
    await goTo(app, "Agent");
    await expect(block()).toBeVisible();
    const page = await openPluginPage(app, "View Specimens");
    const enabled = page.getByRole("switch").first();
    await enabled.click();
    await closeSettings(app);
    await expect(block()).toHaveCount(0);
    await (await openPluginPage(app, "View Specimens")).getByRole("switch").first().click();
    await closeSettings(app);
    await expect(block().getByText("agent:below", { exact: true })).toBeVisible();
  });
});

describe("the marketplace", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({
      library: [BOOKS.refactoring.file],
      // The marketplace and its keepers cannot be reached.
      errors: [/plugin report failed/, /marketplace registry fetch failed/],
    });
  });
  afterAll(() => app?.close());

  test("a plugin is found, installed, updated, reported and uninstalled", async () => {
    await standInForMarketplace(app, [release(SPECIMENS, "1.0.0")]);
    const settings = await openSettings(app, "Plugins");
    await settings.getByRole("tab", { name: "Marketplace" }).click();
    const market = settings.getByRole("tabpanel", { name: "Marketplace" });
    await settings.getByRole("button", { name: "Refresh" }).click();
    await expect(market.getByText("View Specimens")).toBeVisible();
    const search = settings.getByRole("searchbox", { name: "Search plugins…" });
    await search.fill("nothing like it");
    await expect(market.getByText("No plugins match your search.")).toBeVisible();
    await search.fill("specimens");

    const consent = app.getByRole("dialog", { name: "Install View Specimens?" });
    await market.getByRole("button", { name: "Install", exact: true }).click();
    await consent.getByRole("button", { name: "Cancel" }).click();
    await expect(consent).toHaveCount(0);
    await market.getByRole("button", { name: "Install", exact: true }).click();
    await consent.getByRole("button", { name: "Install", exact: true }).click();
    await expect(toast(app, "View Specimens installed and enabled")).toBeVisible();
    await expect(market.getByText("Installed", { exact: true })).toBeVisible();

    await standInForMarketplace(app, [release(SPECIMENS, "1.1.0")]);
    await settings.getByRole("button", { name: "Refresh" }).click();
    await market.getByRole("button", { name: "Update" }).click();
    await app.getByRole("dialog", { name: "Update View Specimens?" }).getByRole("button", { name: "Update" }).click();
    await expect(toast(app, "View Specimens updated to v1.1.0")).toBeVisible();

    const report = app.getByRole("dialog", { name: "Report View Specimens" });
    await market.getByRole("button", { name: "Report View Specimens" }).click();
    await report.getByRole("button", { name: "Cancel" }).click();
    await expect(report).toHaveCount(0);
    await refuseReports(app, true);
    await market.getByRole("button", { name: "Report View Specimens" }).click();
    await report.getByRole("combobox", { name: "Reason" }).click();
    await app.getByRole("option", { name: "Doesn’t work" }).click();
    await report.getByRole("textbox", { name: "What happened" }).fill("It shows too much.");
    await report.getByRole("textbox", { name: "Email for a reply (optional)" }).fill("reader@example.com");
    await report.getByRole("button", { name: "Send report" }).click();
    await expect(report.getByText(/The report couldn’t be sent/)).toBeVisible();
    assert(await sentReports(app)).toEqual([]);
    await refuseReports(app, false);
    await report.getByRole("button", { name: "Send report" }).click();
    await expect(toast(app, "Thanks. Your report was sent.")).toBeVisible();
    await expect(report).toHaveCount(0);
    assert(await sentReports(app)).toMatchObject([
      {
        pluginId: "view-specimens",
        pluginVersion: "1.1.0",
        reason: "broken",
        details: "It shows too much.",
        contact: "reader@example.com",
      },
    ]);

    await settings.getByRole("tab", { name: "Installed" }).click();
    await settings.getByRole("button", { name: /^View Specimens/ }).click();
    await settings.getByRole("button", { name: "Uninstall" }).click();
    const goodbye = app.getByRole("dialog", { name: "Uninstall View Specimens?" });
    await goodbye.getByRole("button", { name: "Cancel" }).click();
    await expect(goodbye).toHaveCount(0);
    await settings.getByRole("button", { name: "Uninstall" }).click();
    await goodbye.getByRole("button", { name: "Uninstall" }).click();
    await expect(goodbye).toHaveCount(0);
    await expect(settings.getByRole("switch", { name: "Enable View Specimens" })).toHaveCount(0);
    await closeSettings(app);
    await app.getByRole("button", { name: "More", exact: true }).click();
    await expect(app.getByRole("button", { name: "Select books" })).toBeVisible();
    await expect(app.getByRole("button", { name: "Specimens", exact: true })).toHaveCount(0);
    await app.keyboard.press("Escape");
  });

  test("a marketplace that cannot be reached is tried again", async () => {
    await standInForMarketplace(app, []);
    await refuseListing(app, true);
    const settings = await openSettings(app, "Plugins");
    await settings.getByRole("tab", { name: "Marketplace" }).click();
    const market = settings.getByRole("tabpanel", { name: "Marketplace" });
    await expect(market.getByRole("button", { name: "Retry" })).toBeVisible();
    await standInForMarketplace(app, [release(SPECIMENS, "1.0.0")]);
    await refuseListing(app, false);
    await market.getByRole("button", { name: "Retry" }).click();
    await expect(market.getByText("View Specimens")).toBeVisible();
    await closeSettings(app);
  });

  test("a plugin's reach over the shelf is narrowed when it is installed, and changed on its page", async () => {
    await app.standIns.queue("dialog.open", [SPECIMENS]);
    let settings = await openSettings(app, "Plugins");
    await settings.getByRole("button", { name: "Install plugin" }).click();
    await app.getByRole("menuitem", { name: "From folder…" }).click();
    const consent = app.getByRole("dialog", { name: "Install View Specimens?" });
    await consent.getByRole("button", { name: "One specific book" }).click();
    await consent.getByRole("combobox", { name: "Book" }).click();
    await app.getByRole("option", { name: BOOKS.refactoring.title }).click();
    await consent.getByRole("button", { name: "Install", exact: true }).click();
    await expect(toast(app, "View Specimens installed and enabled")).toBeVisible();

    await settings.getByRole("button", { name: /^View Specimens/ }).click();
    await expect(settings.getByRole("combobox", { name: "Book" })).toContainText(BOOKS.refactoring.title);
    await settings.getByRole("button", { name: "Current book" }).click();
    await settings.getByRole("button", { name: "Save access" }).click();
    await expect(settings.getByRole("button", { name: "Save access" })).toBeDisabled();
    await closeSettings(app);

    settings = await openSettings(app, "Plugins");
    await settings.getByRole("button", { name: /^View Specimens/ }).click();
    await expect(settings.getByRole("button", { name: "Current book" })).toHaveAttribute("aria-pressed", "true");
    await closeSettings(app);
  });
});
