import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  folderImportNoticeText,
  importFailuresText,
  importNoticeText,
} from "@/features/library/lib/import-notice-text";
import { LOCALES } from "./config";
import { initI18n } from "./index";
import { i18n } from "./instance";

// Counted copy read with one and with many, in languages whose plural rules
// differ: English one/other, Russian one/few/many/other (21 reads like 1),
// French one/many/other (0 reads like 1; a million takes "de"). Which forms
// each catalog has is checked for every key by `scripts/check-plural-forms.ts`
// in `bun run lint`; this reads the words those forms produce.

beforeAll(async () => {
  await initI18n("en");
  await i18n.loadLanguages([...LOCALES]);
});

afterAll(async () => {
  await i18n.changeLanguage("en");
});

const fixed = <N extends "shelf" | "settings" | "reader" | "ai" | "plugins" | "ui">(locale: string, ns: N) =>
  i18n.getFixedT(locale, ns);
/** Digits grouped the way the language writes them (Russian and French use a narrow or plain no-break space). */
const grouped = (locale: string, value: number) => new Intl.NumberFormat(locale).format(value);

test("a folder import's counts read in the singular for one and the plural for more", () => {
  expect(folderImportNoticeText(fixed("en", "shelf"), 1, 1)).toStartWith("1 new book. 1 was already in your library.");
  expect(folderImportNoticeText(fixed("en", "shelf"), 12, 3)).toStartWith(
    "12 new books. 3 were already in your library.",
  );
  expect(folderImportNoticeText(fixed("ru", "shelf"), 1, 21)).toStartWith(
    "1 новая книга. 21 книга уже была в вашей библиотеке.",
  );
  expect(folderImportNoticeText(fixed("ru", "shelf"), 3, 5)).toStartWith(
    "3 новые книги. 5 книг уже было в вашей библиотеке.",
  );
  expect(folderImportNoticeText(fixed("fr", "shelf"), 1, 0)).toStartWith("1 nouveau livre.");
  expect(folderImportNoticeText(fixed("fr", "shelf"), 1_000_000, 0)).toStartWith("1000000 de nouveaux livres.");
  expect(fixed("ru", "shelf")("folderImport.doneTitleMany", { count: 22 })).toBe("Импортированы 22 папки");
});

test("one duplicate or failure is named; 21 in Russian is counted, not named as one book", () => {
  expect(importNoticeText(fixed("en", "shelf"), 0, ["Dune"])).toBe("“Dune” is already in your library.");
  expect(importNoticeText(fixed("en", "shelf"), 2, ["Dune", "Emma"])).toBe(
    "Skipped 2 books already in your library. Imported 2 new books.",
  );
  expect(importNoticeText(fixed("en", "shelf"), 1, ["Dune", "Emma"])).toBe(
    "Skipped 2 books already in your library. Imported 1 new book.",
  );
  const twentyOne = Array.from({ length: 21 }, (_, index) => `Book ${index}`);
  expect(importNoticeText(fixed("ru", "shelf"), 0, ["Дюна"])).toBe("«Дюна» уже есть в вашей библиотеке.");
  expect(importNoticeText(fixed("ru", "shelf"), 0, twentyOne)).toBe(
    "Пропущена 21 книга, которая уже есть в вашей библиотеке.",
  );
  expect(importNoticeText(fixed("ru", "shelf"), 5, ["Дюна", "Эмма"])).toBe(
    "Пропущено 2 книги — они уже есть в вашей библиотеке. Импортировано 5 новых книг.",
  );
  expect(importFailuresText(fixed("ru", "shelf"), ["a.epub"])).toBe("Не удалось импортировать «a.epub».");
  expect(importFailuresText(fixed("ru", "shelf"), twentyOne)).toBe(
    "Не удалось импортировать 21 книгу, в том числе «Book 0».",
  );
  expect(importFailuresText(fixed("ru", "shelf"), twentyOne.slice(0, 11))).toBe(
    "Не удалось импортировать 11 книг, в том числе «Book 0».",
  );
  expect(importFailuresText(fixed("fr", "shelf"), ["a.epub"])).toBe("« a.epub » n’a pas pu être importé.");
  expect(importFailuresText(fixed("fr", "shelf"), ["a.epub", "b.epub"])).toBe(
    "2 livres n’ont pas pu être importés, dont « a.epub ».",
  );
});

test("removing books asks about this book for one and counts every other number", () => {
  expect(fixed("en", "shelf")("removeBooks.bodySingle")).toStartWith("Remove this book");
  expect(fixed("en", "shelf")("removeBooks.body", { count: 3 })).toStartWith("Remove these 3 books");
  expect(fixed("ru", "shelf")("removeBooks.body", { count: 21 })).toStartWith("Удалить эти 21 книгу");
  expect(fixed("ru", "shelf")("removeBooks.body", { count: 25 })).toStartWith("Удалить эти 25 книг");
  expect(fixed("fr", "shelf")("removeBooks.cleanupPending", { count: 1_000_000 })).toStartWith(
    "Les 1000000 de livres ont été supprimés",
  );
});

test("AI credits agree with the number they count", () => {
  const settings = (locale: string) => fixed(locale, "settings");
  expect(settings("en")("dataSync.plan.ai.ok", { used: "250", count: 1 })).toBe("250 of 1 credit");
  expect(settings("en")("dataSync.plan.ai.ok", { used: "250", count: 1000 })).toBe("250 of 1,000 credits");
  expect(settings("en")("dataSync.plan.ai.unlimited", { count: 1 })).toBe("1 credit · no monthly limit");
  expect(settings("ru")("dataSync.plan.ai.ok", { used: "250", count: 21 })).toBe("250 из 21 кредита");
  expect(settings("ru")("dataSync.plan.ai.ok", { used: "250", count: 1000 })).toBe(
    `250 из ${grouped("ru", 1000)} кредитов`,
  );
  expect(settings("ru")("dataSync.offer.gain.aiNew", { count: 2 })).toBe("Встроенный ИИ: 2 кредита в месяц");
  expect(settings("ru")("dataSync.offer.gain.aiNew", { count: 500 })).toBe("Встроенный ИИ: 500 кредитов в месяц");
  expect(settings("fr")("dataSync.plan.ai.ok", { used: "0", count: 1 })).toBe("0 sur 1 crédit");
  expect(settings("fr")("dataSync.plan.ai.ok", { used: "250", count: 1000 })).toBe(
    `250 sur ${grouped("fr", 1000)} crédits`,
  );
  expect(settings("fr")("dataSync.plan.ai.unlimited", { count: 1_000_000 })).toBe(
    `${grouped("fr", 1_000_000)} de crédits · sans limite mensuelle`,
  );
  expect(settings("en")("aiConfig.readaware.credits", { used: "3", count: 500 })).toBe(
    "3 / 500 credits used this month",
  );
});

test("a context bundle's and a repair preview's counts each take their own form", () => {
  const captured = (locale: string, items: number, omitted: number) => {
    const t = fixed(locale, "settings");
    return t("dataSync.contextBundles.captured", {
      version: "v1",
      items: t("dataSync.contextBundles.items", { count: items }),
      omitted: t("dataSync.contextBundles.omitted", { count: omitted }),
    });
  };
  expect(captured("en", 1, 0)).toBe("Published version v1: 1 item, 0 omitted.");
  expect(captured("en", 12, 2)).toBe("Published version v1: 12 items, 2 omitted.");
  expect(captured("ru", 1, 5)).toBe("Опубликована версия v1: 1 элемент, пропущено: 5.");
  expect(captured("ru", 4, 0)).toBe("Опубликована версия v1: 4 элемента, пропущено: 0.");
  expect(captured("ru", 11, 0)).toBe("Опубликована версия v1: 11 элементов, пропущено: 0.");
  expect(captured("fr", 0, 1)).toBe("Version v1 publiée : 0 élément, 1 omis.");
  expect(captured("fr", 1_000_000, 2)).toBe("Version v1 publiée : 1000000 d’éléments, 2 omis.");

  const preview = (locale: string, tables: number, live: number, replay: number) => {
    const t = fixed(locale, "settings");
    return t("about.diagnostics.repair.preview", {
      tables: t("about.diagnostics.repair.tables", { count: tables }),
      live: t("about.diagnostics.repair.liveRows", { count: live }),
      replay: t("about.diagnostics.repair.replayRows", { count: replay }),
    });
  };
  expect(preview("en", 1, 1, 3)).toBe(
    "Differences: 1 table, 1 row only in current data, 3 rows only in replayed data.",
  );
  expect(preview("ru", 2, 21, 5)).toBe(
    "Различия: 2 таблицы, 21 строка только в текущих данных, 5 строк только в воспроизведённых данных.",
  );
});

test("the reader's finishing summary and search cap agree with their numbers", () => {
  const reader = (locale: string) => fixed(locale, "reader");
  expect(reader("en")("completion.summary", { time: "40m", count: 1 })).toBe("40m of reading, on 1 day.");
  expect(reader("en")("completion.summary", { time: "4h", count: 12 })).toBe("4h of reading, across 12 days.");
  expect(reader("ru")("completion.summary", { time: "4 ч", count: 21 })).toBe("4 ч чтения за 21 день.");
  expect(reader("ru")("completion.summary", { time: "4 ч", count: 3 })).toBe("4 ч чтения за 3 дня.");
  expect(reader("ru")("completion.summaryDetail", { perDay: "20 мин", count: 7 })).toBe(
    "в среднем 20 мин в день · самая длинная серия 7 дней",
  );
  expect(reader("fr")("completion.summary", { time: "4 h", count: 1 })).toBe("4 h de lecture, sur 1 jour.");
  expect(reader("fr")("completion.summary", { time: "4 h", count: 12 })).toBe("4 h de lecture, sur 12 jours.");
  expect(reader("en")("searchTextTruncated", { count: 200 })).toBe("Showing the first 200 matches.");
  expect(reader("ru")("searchTextTruncated", { count: 200 })).toBe("Показаны первые 200 совпадений.");
});

test("the remaining counted labels read every count in every language", () => {
  expect(fixed("en", "ai")("chat.tools.calls", { count: 1 })).toBe("1 tool call");
  expect(fixed("fr", "ai")("chat.tools.calls", { count: 1_000_000 })).toBe("1000000 d’appels d’outils");
  expect(fixed("zh-Hans", "ai")("chat.tools.calls", { count: 3 })).toBe("3 次工具调用");
  expect(fixed("fr", "ui")("ratingValue", { count: 1_000_000 })).toBe("1000000 d’étoiles");
  expect(fixed("ru", "plugins")("viewer.editorTooLong", { count: 21 })).toBe("Используйте не более 21 символа.");
  expect(fixed("ru", "plugins")("viewer.editorTooLong", { count: 500 })).toBe("Используйте не более 500 символов.");
  expect(fixed("en", "plugins")("viewer.editorTooLong", { count: 1 })).toBe("Use at most 1 character.");

  for (const locale of LOCALES) {
    for (const count of [0, 1, 2, 5, 21, 1_000_000]) {
      for (const text of [
        fixed(locale, "shelf")("importNotice.combined", { skipped: "", count }),
        fixed(locale, "reader")("completion.summary", { time: "1h", count }),
        fixed(locale, "settings")("dataSync.plan.ai.unlimited", { count }),
        fixed(locale, "settings")("dataSync.offer.gain.aiMore", { count, from: "100" }),
        fixed(locale, "plugins")("viewer.editorTooLong", { count }),
      ]) {
        // Credits are grouped ("1,000,000"); the other counts are bare digits.
        const digits = text.includes(grouped(locale, count)) ? grouped(locale, count) : String(count);
        expect(text, `${locale} ${count}`).toContain(digits);
        expect(text, `${locale} ${count}`).not.toContain("{{");
      }
    }
  }
});
