import { afterAll, beforeAll, expect, test } from "bun:test";
import { initI18n, LOCALES } from "@/i18n";
import { i18n } from "@/i18n/instance";
import { backupAddsText, backupMergedText } from "./backup-counts-text";

beforeAll(async () => {
  await initI18n("en");
  await i18n.loadLanguages([...LOCALES]);
});

afterAll(async () => {
  await i18n.changeLanguage("en");
});

const settings = (locale: string) => i18n.getFixedT(locale, "settings");

test("a restore's counts read in the singular for one and the plural for more", () => {
  const t = settings("en");
  expect(backupAddsText(t, { entries: 1, files: 1, plugins: 1, credentials: 1 })).toBe(
    "The backup adds 1 history entry, 1 file, 1 plugin and 1 credential.",
  );
  expect(backupAddsText(t, { entries: 240, files: 3, plugins: 0, credentials: 2 })).toBe(
    "The backup adds 240 history entries, 3 files, 0 plugins and 2 credentials.",
  );
  expect(backupMergedText(t, { entries: 1, files: 1, namespaces: 1, credentials: 1 })).toBe(
    "Merged 1 history entry, 1 file, 1 plugin namespace and 1 credential.",
  );
  expect(backupMergedText(t, { entries: 240, files: 3, namespaces: 2, credentials: 0 })).toBe(
    "Merged 240 history entries, 3 files, 2 plugin namespaces and 0 credentials.",
  );
  expect(t("dataSync.importDialog.eventConflict", { count: 1 })).toContain("1 conflicting");
});

test("a restore's counts follow each language's plural forms", () => {
  expect(backupMergedText(settings("ru"), { entries: 1, files: 3, namespaces: 5, credentials: 21 })).toBe(
    "Объединено: 1 запись истории, 3 файла, 5 пространств данных плагинов и 21 набор учётных данных.",
  );
  expect(backupAddsText(settings("ru"), { entries: 2, files: 1, plugins: 11, credentials: 1 })).toBe(
    "Копия добавит 2 записи истории, 1 файл, 11 плагинов и 1 набор учётных данных.",
  );
  expect(backupAddsText(settings("de"), { entries: 2, files: 1, plugins: 11, credentials: 1 })).toBe(
    "Die Sicherung fügt 2 Verlaufseinträge, 1 Datei, 11 Plugins und 1 Zugangsdatensatz hinzu.",
  );
  for (const locale of LOCALES) {
    const t = settings(locale);
    for (const count of [0, 1, 2, 5, 21, 1_000_000]) {
      for (const text of [
        backupAddsText(t, { entries: count, files: count, plugins: count, credentials: count }),
        backupMergedText(t, { entries: count, files: count, namespaces: count, credentials: count }),
        t("dataSync.importDialog.eventConflict", { count }),
      ]) {
        expect(text, `${locale} ${count}`).toContain(String(count));
        expect(text, `${locale} ${count}`).not.toContain("dataSync.");
        expect(text, `${locale} ${count}`).not.toContain("{{");
      }
    }
  }
});
