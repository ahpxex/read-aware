/** The desktop reader's appearance controls, over the settings they change: every book's, or this one's own. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { DEFAULT_READER_PREFERENCES, type ReaderSettingsPreferences } from "@/features/settings/lib/reader-settings";
import { headerFooterSettingsAtom, readerOverridesAtom, readerPreferencesAtom } from "@/state/ui";
import { ReaderAppearanceMenu } from "./ReaderAppearanceMenu";

let app: AppDom;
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
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null).answer("list_system_fonts", []);
  reset();
});
afterEach(async () => {
  await act(async () => reset());
  await app.cleanup();
});

const every = () => store.get(readerPreferencesAtom);
const own = () => store.get(readerOverridesAtom).dune;
const group = (name: string) => app.within(app.screen.getByRole("group", { name }));
const choose = (name: string, option: string) => app.user.click(group(name).getByRole("button", { name: option }));
const tab = (name: string) => app.user.click(app.screen.getByRole("tab", { name }));
const chosen = (name: string) => group(name).getByRole("button", { pressed: true }).textContent;
async function open(fixedLayout = false) {
  await app.render(<ReaderAppearanceMenu bookId="dune" fixedLayout={fixedLayout} />);
  await app.user.click(app.screen.getByRole("button", { name: "Reading appearance" }));
}

test("a change goes to every book until it is said to be for this one, and going back keeps this one's aside", async () => {
  const bookOnly = async () => {
    await tab("Layout");
    await app.user.click(app.screen.getByRole("button", { name: "Advanced typography" }));
    await app.user.click(app.screen.getByRole("switch", { name: "Only this book" }));
    // The way back, after the button the panel hangs from.
    await app.user.click(app.screen.getAllByRole("button", { name: "Reading appearance" }).at(-1)!);
    await tab("Page");
  };
  await open();
  await tab("Page");
  await choose("Reading Mode", "Scroll");
  expect(every().readingMode).toBe("scroll");
  await bookOnly();
  // This book starts from what it was reading with.
  expect(chosen("Reading Mode")).toBe("Scroll");
  await choose("Reading Mode", "Two Pages");
  expect(own()).toMatchObject({ scope: "book", settings: { readingMode: "paginated-double" } });
  expect(every().readingMode).toBe("scroll");
  await bookOnly();
  expect(chosen("Reading Mode")).toBe("Scroll");
  await bookOnly();
  expect(chosen("Reading Mode")).toBe("Two Pages");
});

test("a comic has its own reading mode and page rendering, and no typography to set", async () => {
  await open(true);
  const before = every().readingMode;
  await choose("Reading Mode", "Scroll");
  expect(every()).toMatchObject({ fixedLayoutReadingMode: "scroll", readingMode: before });
  await app.user.click(group("Page Rendering").getAllByRole("button", { pressed: false })[0]!);
  expect(every().fixedLayoutColor).not.toBe(DEFAULT_READER_PREFERENCES.fixedLayoutColor);
  expect(app.document.body.textContent).toContain("font and spacing cannot be changed here");
  expect(app.screen.queryAllByRole("group", { name: "Font Size" })).toHaveLength(0);
});

test.each([
  ["a novel", false],
  ["a comic", true],
])(
  "the header and footer of %s are a choice in scroll mode alone, and only where they are on at all",
  async (_, fixed) => {
    const offered = () => app.screen.queryByRole("switch", { name: "Header and footer in scroll mode" });
    await open(fixed);
    if (!fixed) await tab("Page");
    await choose("Reading Mode", "Two Pages");
    expect(offered()).toBeNull();
    await choose("Reading Mode", "Scroll");
    expect(offered()?.getAttribute("aria-checked")).toBe("false");
    await app.user.click(offered()!);
    expect(every().scrollHeaderFooter).toBe(true);
    await choose("Reading Mode", "Two Pages");
    expect(offered()).toBeNull();
    await choose("Reading Mode", "Scroll");
    expect(offered()?.getAttribute("aria-checked")).toBe("true");
    await act(async () => showStrips(false));
    expect(offered()).toBeNull();
  },
);
