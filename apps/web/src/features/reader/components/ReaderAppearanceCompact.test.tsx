/**
 * The phone's appearance controls over the settings they change: the global
 * reading preferences and the book's own (`useReaderAppearance`), as the
 * drawer of the reader's bottom bar holds them.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { DEFAULT_READER_PREFERENCES, type ReaderSettingsPreferences } from "@/features/settings/lib/reader-settings";
import { headerFooterSettingsAtom, readerOverridesAtom, readerPreferencesAtom } from "@/state/ui";
import { ReaderAppearanceCompact } from "./ReaderAppearanceCompact";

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
  await app.render(<ReaderAppearanceCompact bookId="dune" fixedLayout={fixedLayout} />);
}
const button = (name: string | RegExp) => app.screen.getByRole<HTMLButtonElement>("button", { name });
const size = () => app.within(app.screen.getByRole("group", { name: "Font Size" }));

test("text size steps through the named sizes, up to the largest and down to the smallest", async () => {
  await show({ fontSize: "xx-large", typographyMode: "preset" });
  await app.user.click(button("Larger text"));
  expect(prefs().fontSize).toBe("xxx-large");
  expect(button("Larger text").disabled).toBe(true);
  await app.user.click(button("Smaller text"));
  expect(prefs().fontSize).toBe("xx-large");
  expect(button("Larger text").disabled).toBe(false);
  await show({ fontSize: "xx-small", typographyMode: "preset" });
  expect(button("Smaller text").disabled).toBe(true);
  expect(button("Larger text").disabled).toBe(false);
});

test("an exact text size steps by a pixel, from 12 to 40", async () => {
  const custom = (fontSizePx: number): Partial<ReaderSettingsPreferences> => ({
    typographyMode: "custom",
    customTypography: {
      fontSizePx,
      lineHeight: 1.6,
      paragraphSpacingEm: 0.5,
      pageMarginPercent: 8,
      textIndentEm: 0,
    },
  });
  await show(custom(39));
  expect(size().getByText("39 px")).toBeDefined();
  await app.user.click(button("Larger text"));
  expect(prefs().customTypography).toMatchObject({ fontSizePx: 40, lineHeight: 1.6 });
  expect(button("Larger text").disabled).toBe(true);
  await show(custom(13));
  await app.user.click(button("Smaller text"));
  expect(prefs().customTypography?.fontSizePx).toBe(12);
  expect(button("Smaller text").disabled).toBe(true);
});

test("the page color and the reading mode change for every book, or for this one alone once asked", async () => {
  await show({ theme: "light", readingMode: "paginated-double" });
  await app.user.click(button("Dark"));
  expect(prefs().theme).toBe("dark");
  await app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
  await app.user.click(button("Scroll"));
  expect(prefs().readingMode).toBe("paginated-double");
  expect(store.get(readerOverridesAtom).dune).toMatchObject({ scope: "book", settings: { readingMode: "scroll" } });
  expect(app.screen.getByText("Changes affect this book only.")).toBeDefined();
  // Back to every book's settings: the page follows them again.
  await app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
  expect(button("Scroll").getAttribute("aria-pressed")).toBe("false");
});

test("the font and the finer layout open as pages with a way back", async () => {
  await show();
  await app.user.click(button(/^Font/));
  expect(app.screen.queryByRole("button", { name: "Larger text" }) === null).toBe(true);
  await app.user.click(button("Reading appearance"));
  await app.user.click(button("More layout settings"));
  expect(app.screen.queryByRole("button", { name: "Larger text" }) === null).toBe(true);
  await app.user.click(button("Reading appearance"));
  expect(button("Larger text")).toBeDefined();
});

test("a book of fixed pages keeps the controls that still change it, on its own reading mode", async () => {
  await show({ readingMode: "paginated-double", fixedLayoutReadingMode: "paginated-double" }, true);
  expect(app.screen.queryByRole("button", { name: "Larger text" }) === null).toBe(true);
  expect(app.screen.queryByRole("button", { name: "More layout settings" }) === null).toBe(true);
  expect(app.screen.getByText(/Fixed-layout books \(PDF, comics\)/)).toBeDefined();
  await app.user.click(button("Scroll"));
  expect(prefs()).toMatchObject({ fixedLayoutReadingMode: "scroll", readingMode: "paginated-double" });
});

test("the header and footer are a choice in scroll mode alone, for this book too", async () => {
  const offered = () => app.screen.queryByRole("switch", { name: "Header and footer in scroll mode" });
  await show({ readingMode: "paginated-single" });
  expect(offered()).toBeNull();
  await app.user.click(button("Scroll"));
  await app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
  await app.user.click(offered()!);
  expect(prefs().scrollHeaderFooter).toBe(false);
  expect(store.get(readerOverridesAtom).dune).toMatchObject({ settings: { scrollHeaderFooter: true } });
  await act(async () => showStrips(false));
  expect(offered()).toBeNull();
});
