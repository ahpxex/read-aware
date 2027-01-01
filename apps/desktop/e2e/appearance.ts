import { expect as assert } from "bun:test";
import { type App, expect, type Locator } from "@ahpx/understudy";
import { bookPage, showReaderControls } from "./ui";

/** A part of the reader's appearance panel: one of its tabs, or the page of exact values that opens from Layout. */
type AppearancePart = "Text" | "Layout" | "Page" | "Advanced typography";

const tabs = (app: App) => app.getByRole("tablist", { name: "Reading appearance" });
const exactSize = (app: App) => app.getByRole("slider", { name: "Font Size" });

/**
 * Comes back to the tabs from a page opened in their place. The reader's button
 * for the panel has the name of the way back: it stands before it on a
 * computer, and behind the drawer the panel is on a phone.
 */
async function backToTabs(app: App): Promise<void> {
  const drawer = app.getByRole("region", { name: "Reading appearance" });
  const panel = (await drawer.count()) > 0 ? drawer : app;
  await panel.getByRole("button", { name: "Reading appearance" }).last().click();
  await expect(tabs(app)).toBeVisible();
}

/** Shows a part of the appearance panel of a book whose text flows, opening the panel unless it is open. */
export async function openAppearance(app: App, part: AppearancePart): Promise<void> {
  if ((await exactSize(app).count()) > 0) {
    if (part === "Advanced typography") return;
    await backToTabs(app);
  } else if ((await tabs(app).count()) === 0) {
    await showReaderControls(app);
    await app.getByRole("button", { name: "Reading appearance" }).click();
  }
  const tab = tabs(app).getByRole("tab", { name: part === "Advanced typography" ? "Layout" : part, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  if (part !== "Advanced typography") return;
  await app.getByRole("button", { name: "Advanced typography" }).click();
  await expect(exactSize(app)).toBeVisible();
}

export async function closeAppearance(app: App): Promise<void> {
  await app.keyboard.press("Escape");
  await expect(tabs(app)).toHaveCount(0);
  await expect(exactSize(app)).toHaveCount(0);
}

/** A choice of the panel, by the name of its group and its own. */
export const appearanceChoice = (app: App, group: string, option: string): Locator =>
  app.getByRole("group", { name: group, exact: true }).getByRole("button", { name: option, exact: true });

export async function chooseAppearance(app: App, group: string, option: string): Promise<void> {
  await appearanceChoice(app, group, option).click();
  await expect(appearanceChoice(app, group, option)).toHaveAttribute("aria-pressed", "true");
}

/** Says whether what is chosen from here on is the open book's alone. */
export async function setBookOnly(app: App, only: boolean): Promise<void> {
  const bookOnly = app.getByRole("switch", { name: "Only this book" });
  if ((await bookOnly.isChecked()) !== only) await bookOnly.click();
  await expect(bookOnly).toHaveAttribute("aria-checked", String(only));
}

/** Chooses a font by its name in the panel's list, and comes back to the tabs. */
export async function chooseFont(app: App, name: string): Promise<void> {
  await openAppearance(app, "Text");
  await app.getByRole("button", { name: /Change font$/ }).click();
  await app.getByRole("button", { name, exact: true }).click();
  await backToTabs(app);
  await expect(app.getByRole("button", { name: `${name} Change font` })).toBeVisible();
}

/**
 * Waits for the open book's text to be drawn in `family`. A page names its
 * font whether or not it could be loaded, so the name alone proves nothing:
 * the letters are measured against those of the font that would stand in, and
 * none of the font's parts may have failed (a Chinese font comes in a hundred,
 * each loaded when the text needs it). The page has to hold text; nothing can
 * be measured on a cover.
 */
export async function expectTextDrawnIn(app: App, family: string): Promise<void> {
  const drawn = () =>
    bookPage(app)
      .locator("body")
      .evaluate((body, wanted) => {
        const doc = body.ownerDocument;
        const plain = (names: string) => names.replaceAll('"', "");
        const width = (stack: string) => {
          const letters = doc.createElement("span");
          letters.textContent = "Hamburgefonstiv 0123 wilting";
          letters.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
          // The page keeps what it holds within its column, which would make every font as wide.
          letters.style.setProperty("max-width", "none", "important");
          letters.style.setProperty("font", `400 40px ${stack}`, "important");
          body.append(letters);
          const { width } = letters.getBoundingClientRect();
          letters.remove();
          return width;
        };
        const faces = [...doc.fonts].filter((face) => plain(face.family) === wanted);
        return {
          text: width("monospace") > 0,
          named: plain(getComputedStyle(body.querySelector("p") ?? body).fontFamily)
            .split(", ")
            .includes(wanted),
          drawn: Math.abs(width(`"${wanted}", monospace`) - width("monospace")) > 1,
          missing: faces.filter((face) => face.status === "loading" || face.status === "error").length,
        };
      }, family);
  await expect(async () => assert(await drawn()).toEqual({ text: true, named: true, drawn: true, missing: 0 })).toPass({
    timeout: 20_000,
  });
}

/**
 * Chooses every page color offered, the plugins' too: the text stays in
 * `family`, at the size it has. Ends on the color it found.
 */
export async function expectFontInEveryPageColor(app: App, family: string): Promise<void> {
  await openAppearance(app, "Page");
  const size = () =>
    bookPage(app)
      .locator("body")
      .evaluate((body) => getComputedStyle(body).fontSize);
  const before = await size();
  const colors = app.getByRole("group", { name: "Page Color", exact: true }).getByRole("button");
  const count = await colors.count();
  // The built-in five, and those of the built-in Editorial Themes.
  assert(count).toBeGreaterThanOrEqual(7);
  const pressed = await Promise.all(
    Array.from({ length: count }, (_, index) => colors.nth(index).getAttribute("aria-pressed")),
  );
  const found = pressed.indexOf("true");
  for (const index of [...pressed.keys(), found]) {
    await colors.nth(index).click();
    await expect(colors.nth(index)).toHaveAttribute("aria-pressed", "true");
    await expectTextDrawnIn(app, family);
    assert(await size()).toBe(before);
  }
}
