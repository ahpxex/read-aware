/**
 * The imported-font registry as the desktop app keeps it: `refreshUserFonts`,
 * the registry atoms, the dangling-selection sweep and the reader preferences
 * it writes through device-local KV, with only the native store answered
 * (`user_fonts_list`), and a font picker reading the registry.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import type { UserFontEntry } from "@/domain/fonts";
import { readerPreferencesAtom } from "@/state/ui";
import { FontField } from "../components/FontField";
import { CONTENT_TYPOGRAPHY_KEY } from "./content-typography";
import { READER_OVERRIDES_KEY } from "./reader-overrides";
import { DEFAULT_READER_PREFERENCES, READER_PREFERENCES_KEY, toSystemFont, toUserFont } from "./reader-settings";
import { refreshUserFonts, removeUserFont, userFontsAtom, userFontsReadFailureAtom } from "./user-fonts";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  getDefaultStore().set(userFontsAtom, []);
  getDefaultStore().set(userFontsReadFailureAtom, null);
  await seedLocalKV({ [READER_PREFERENCES_KEY]: null, [READER_OVERRIDES_KEY]: null, [CONTENT_TYPOGRAPHY_KEY]: null });
});
afterEach(() => app.cleanup());

function font(id: string, name: string): UserFontEntry {
  return {
    id: id.repeat(64),
    name,
    format: "otf",
    fileName: `${name}.otf`,
    mimeType: "font/otf",
    byteSize: 40_000,
    sha256: id.repeat(64),
    blobKey: `userfont:${id.repeat(64)}`,
    weight: 400,
    weightMax: null,
    italic: false,
    createdAt: "2026-12-01T10:00:00.000Z",
    bytesLocal: true,
  };
}
const garamond = font("a", "Garamond Premier");
const brill = font("b", "Brill");

test("a slow earlier registry read does not undo a newer one, nor sweep the font chosen since", async () => {
  // The first read is still on its way when a newer one (the import's event) answers.
  const stale = Promise.withResolvers<UserFontEntry[]>();
  const answers = [() => stale.promise, () => [garamond, brill]];
  app.native.answer("user_fonts_list", () => answers.shift()!());
  const first = refreshUserFonts();
  const second = refreshUserFonts();
  await second;
  expect(
    getDefaultStore()
      .get(userFontsAtom)
      .map((entry) => entry.name),
  ).toEqual(["Garamond Premier", "Brill"]);

  // The reader picks the font just imported (reading preferences are device-local KV).
  app.native.answer("set_kv", null);
  getDefaultStore().set(readerPreferencesAtom, {
    ...getDefaultStore().get(readerPreferencesAtom),
    fontFamily: toUserFont(brill.id),
  });
  stale.resolve([garamond]);
  await first;

  expect(
    getDefaultStore()
      .get(userFontsAtom)
      .map((entry) => entry.name),
  ).toEqual(["Garamond Premier", "Brill"]);
  expect(getDefaultStore().get(readerPreferencesAtom).fontFamily).toBe(toUserFont(brill.id));
});

test("a registry the store cannot read is said under the picker, with a retry, never an empty list", async () => {
  app.native.answer("list_system_fonts", []);
  app.native.fail("user_fonts_list", "db/locked", "database is locked");
  await app.render(<FontField value={toSystemFont("Georgia")} onChange={() => {}} />);
  await act(() => refreshUserFonts());

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not read your imported fonts.");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");

  app.native.answer("user_fonts_list", [garamond]);
  await app.user.click(app.screen.getByRole("button", { name: "Retry" }));
  await wait(0);
  expect(app.screen.queryByRole("alert")).toBeNull();
  expect(
    getDefaultStore()
      .get(userFontsAtom)
      .map((entry) => entry.name),
  ).toEqual(["Garamond Premier"]);
});

/** The preference and override keys the app wrote to the native store since `from` calls. */
function preferenceWrites(from: number): string[] {
  return app.native.calls
    .slice(from)
    .flatMap(({ command, args }) =>
      command === "set_kv"
        ? [(args as { key: string }).key]
        : command === "set_kv_batch"
          ? (args as { entries: [string, unknown][] }).entries.map(([key]) => key)
          : [],
    )
    .filter((key) => key === READER_PREFERENCES_KEY || key === READER_OVERRIDES_KEY);
}

async function seedFontChoices(fontFamily: string) {
  await seedLocalKV({
    [READER_PREFERENCES_KEY]: JSON.stringify({
      ...DEFAULT_READER_PREFERENCES,
      fontFamily,
      languageFonts: { ja: { fontFamily: toSystemFont("Hiragino Mincho ProN"), fontWeight: 400 } },
    }),
    [READER_OVERRIDES_KEY]: JSON.stringify({
      "book-dune": { scope: "book", settings: { ...DEFAULT_READER_PREFERENCES, fontFamily } },
    }),
  });
  app.native
    .answer("commit_events", { appended: 1, applied: 1 })
    .answer("user_fonts_release_files", null)
    .answer("set_kv", null);
}

test("removing a font nothing uses leaves the reading preferences unwritten", async () => {
  await seedFontChoices(toSystemFont("Georgia"));
  const from = app.native.calls.length;

  await removeUserFont(garamond);

  expect(preferenceWrites(from)).toEqual([]);
  expect(getDefaultStore().get(readerPreferencesAtom).fontFamily).toBe(toSystemFont("Georgia"));
});

test("removing a font the reader and a book use puts both back on the default font", async () => {
  await seedFontChoices(toUserFont(garamond.id));
  const from = app.native.calls.length;

  await removeUserFont(garamond);

  await eventually(() => expect(preferenceWrites(from).sort()).toEqual([READER_OVERRIDES_KEY, READER_PREFERENCES_KEY]));
  const prefs = getDefaultStore().get(readerPreferencesAtom);
  expect(prefs.fontFamily).toBe(DEFAULT_READER_PREFERENCES.fontFamily);
  expect(prefs.languageFonts?.ja?.fontFamily).toBe(toSystemFont("Hiragino Mincho ProN"));
});
