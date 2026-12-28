import { type App, expect, type Locator } from "@ahpx/understudy";
import { showReaderControls } from "./ui";

/** A part of the reader's appearance panel: one of its tabs, or the page of exact values that opens from Layout. */
type AppearancePart = "Text" | "Layout" | "Page" | "Advanced typography";

const tabs = (app: App) => app.getByRole("tablist", { name: "Reading appearance" });
const exactSize = (app: App) => app.getByRole("slider", { name: "Font Size" });

/** Shows a part of the appearance panel of a book whose text flows, opening the panel unless it is open. */
export async function openAppearance(app: App, part: AppearancePart): Promise<void> {
  if ((await exactSize(app).count()) > 0) {
    if (part === "Advanced typography") return;
    // The way back, after the toolbar's button of the same name.
    await app.getByRole("button", { name: "Reading appearance" }).last().click();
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
