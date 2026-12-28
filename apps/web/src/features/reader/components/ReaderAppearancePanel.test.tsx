/**
 * The appearance panel over the settings it changes: the global reading
 * preferences and the book's own (`useReaderAppearance`), as the desktop's
 * popover and the phone's drawer hold it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { DEFAULT_READER_PREFERENCES, type ReaderSettingsPreferences } from "@/features/settings/lib/reader-settings";
import { headerFooterSettingsAtom, readerOverridesAtom, readerPreferencesAtom } from "@/state/ui";
import { ReaderAppearancePanel } from "./ReaderAppearancePanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null).answer("list_system_fonts", []);
  reset();
});
afterEach(async () => {
  await act(async () => reset());
  await app.cleanup();
});
const store = getDefaultStore();
// A font of the system: the default's sample would be downloaded.
const PREFERENCES: ReaderSettingsPreferences = { ...DEFAULT_READER_PREFERENCES, fontFamily: "system:Georgia" };
const showStrips = (enabled: boolean) =>
  store.set(headerFooterSettingsAtom, { ...store.get(headerFooterSettingsAtom), enabled });
function reset() {
  store.set(readerPreferencesAtom, PREFERENCES);
  store.set(readerOverridesAtom, {});
  showStrips(true);
}
const prefs = () => store.get(readerPreferencesAtom);

async function show(start: Partial<ReaderSettingsPreferences> = {}, fixedLayout = false) {
  await act(async () => store.set(readerPreferencesAtom, { ...PREFERENCES, ...start }));
  await app.render(<ReaderAppearancePanel bookId="dune" fixedLayout={fixedLayout} />);
}
const button = (name: string | RegExp) => app.screen.getByRole<HTMLButtonElement>("button", { name });
const tab = (name: string) => app.user.click(app.screen.getByRole("tab", { name }));
const group = (name: string) => app.within(app.screen.getByRole("group", { name }));
const choose = (name: string, option: string) => app.user.click(group(name).getByRole("button", { name: option }));
const chosen = (name: string) => group(name).queryByRole("button", { pressed: true })?.textContent ?? null;
/** A slider moved and let go, for which Testing Library's user has no gesture. */
async function slide(name: string, value: string) {
  const slider = app.screen.getByRole("slider", { name });
  const { set } = Object.getOwnPropertyDescriptor(app.window.HTMLInputElement.prototype, "value")!;
  await act(async () => {
    set!.call(slider, value);
    slider.dispatchEvent(new app.window.Event("input", { bubbles: true }));
    slider.dispatchEvent(new app.window.Event("change", { bubbles: true }));
  });
}
const advanced = async () => {
  await tab("Layout");
  await app.user.click(button("Advanced typography"));
};

test("a named choice is written as itself, on whichever tab it stands", async () => {
  await show();
  await choose("Font Size", "XL");
  await tab("Layout");
  await choose("Line Spacing", "Relaxed");
  await choose("First-line indent", "2 chars");
  await choose("Text Alignment", "Justified");
  await tab("Page");
  await choose("Text width", "Wide");
  await choose("Page Color", "Dark");
  expect(prefs()).toMatchObject({
    typographyMode: "preset",
    fontSize: "x-large",
    lineSpacing: "relaxed",
    textIndent: "two",
    textAlign: "justify",
    pageMargins: "slim",
    theme: "dark",
  });
});

test("an exact value leaves the rest as they stood, and the named choice it lies between is none", async () => {
  await show({ fontSize: "medium", lineSpacing: "relaxed", typographyMode: "preset" });
  await advanced();
  await slide("Font Size", "25");
  expect(prefs()).toMatchObject({ typographyMode: "custom", customTypography: { fontSizePx: 25 } });
  await app.user.click(button("Reading appearance"));
  // The spacing was not touched: still the one chosen by name.
  await tab("Layout");
  expect(chosen("Line Spacing")).toBe("Relaxed");
  await tab("Text");
  expect(chosen("Font Size")).toBeNull();
  expect(group("Font Size").getByText("25 px")).toBeDefined();
  // A named size is taken beside the exact values, and none of them is lost.
  const { lineHeight } = prefs().customTypography!;
  await choose("Font Size", "Large");
  expect(prefs().customTypography).toMatchObject({ fontSizePx: 19, lineHeight });
  expect(group("Font Size").getByRole("button", { name: "Large" }).getAttribute("aria-pressed")).toBe("true");
});

test("restoring the presets goes back to the names, and is offered only while a value is set by hand", async () => {
  await show({ typographyMode: "preset", lineSpacing: "compact" });
  await advanced();
  expect(app.screen.queryByRole("button", { name: "Restore presets" })).toBeNull();
  await slide("Line Spacing", "2");
  await app.user.click(button("Restore presets"));
  expect(prefs()).toMatchObject({ typographyMode: "preset", lineSpacing: "compact" });
  expect(prefs().customTypography).toBeUndefined();
});

test("a change is for this book alone once asked, and for every book again after", async () => {
  await show({ readingMode: "paginated-double" });
  const bookOnly = () => app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
  await advanced();
  await bookOnly();
  expect(app.screen.getByText("Changes affect this book only.")).toBeDefined();
  await app.user.click(button("Reading appearance"));
  await tab("Page");
  await choose("Reading Mode", "Scroll");
  expect(prefs().readingMode).toBe("paginated-double");
  expect(store.get(readerOverridesAtom).dune).toMatchObject({ scope: "book", settings: { readingMode: "scroll" } });
  await advanced();
  await bookOnly();
  await app.user.click(button("Reading appearance"));
  await tab("Page");
  expect(chosen("Reading Mode")).toBe("Two Pages");
});

test("the font and the exact values open as pages with a way back", async () => {
  await show();
  await app.user.click(button(/Change font/));
  expect(app.screen.queryByRole("tab")).toBeNull();
  await app.user.click(button("Reading appearance"));
  await advanced();
  expect(app.screen.queryByRole("tab")).toBeNull();
  await app.user.click(button("Reading appearance"));
  // Back on the tab it was opened from.
  expect(app.screen.getByRole("tab", { selected: true }).textContent).toBe("Layout");
});

test("a book of fixed pages keeps the controls that still change it, on its own reading mode", async () => {
  await show({ readingMode: "paginated-double", fixedLayoutReadingMode: "paginated-double" }, true);
  expect(app.screen.queryByRole("tab")).toBeNull();
  expect(app.screen.queryByRole("group", { name: "Font Size" })).toBeNull();
  expect(app.screen.getByText(/Fixed-layout books \(PDF, comics\)/)).toBeDefined();
  await choose("Reading Mode", "Scroll");
  expect(prefs()).toMatchObject({ fixedLayoutReadingMode: "scroll", readingMode: "paginated-double" });
  await app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
  await choose("Page Rendering", "Original");
  expect(prefs().fixedLayoutColor).toBe("theme");
  expect(store.get(readerOverridesAtom).dune).toMatchObject({ settings: { fixedLayoutColor: "original" } });
});
