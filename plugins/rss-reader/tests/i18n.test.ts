import { describe, expect, test } from "bun:test";
import manifest from "../manifest.json";
import { parseFeed } from "../src/feed";
import { scheduleCopy } from "../src/schedule-strings";
import { storageCopy } from "../src/storage-view";
import { articlesTag, COUNTS, localized, STRINGS, tr, trCount } from "../src/strings";

const TRANSLATED = ["de", "es", "fr", "it", "ja", "ko", "pt-BR", "ru", "zh-Hans", "zh-Hant"];
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const nonEmpty = (value: unknown) => typeof value === "string" && value.trim().length > 0;

describe("RSS Reader localization", () => {
  test("every runtime string has all seven translations with the default's placeholders", () => {
    for (const [key, bundle] of Object.entries(STRINGS)) {
      const { default: fallback, ...translations } = bundle as Record<string, string>;
      expect({ key, locales: Object.keys(translations).sort() }).toEqual({ key, locales: TRANSLATED });
      for (const [locale, text] of Object.entries(translations)) {
        expect({ key, locale, ok: nonEmpty(text) }).toEqual({ key, locale, ok: true });
        expect({ key, locale, params: placeholders(text) }).toEqual({ key, locale, params: placeholders(fallback!) });
      }
    }
  });

  test("every count string has all seven translations, an `other` form and the same placeholders", () => {
    for (const [key, bundle] of Object.entries(COUNTS)) {
      const { default: fallback, ...translations } = bundle as Record<string, Record<string, string>>;
      expect({ key, locales: Object.keys(translations).sort() }).toEqual({ key, locales: TRANSLATED });
      const expected = placeholders(fallback!.other!);
      for (const [locale, forms] of Object.entries({ default: fallback!, ...translations })) {
        expect({ key, locale, other: nonEmpty(forms.other) }).toEqual({ key, locale, other: true });
        for (const text of Object.values(forms)) {
          expect({ key, locale, params: placeholders(text) }).toEqual({ key, locale, params: expected });
        }
      }
    }
  });

  test("schedule and storage copy cover every locale", () => {
    const en = scheduleCopy("en");
    for (const locale of TRANSLATED) {
      const copy = scheduleCopy(locale);
      expect(copy).not.toBe(en);
      expect(Object.keys(copy).sort()).toEqual(Object.keys(en).sort());
      expect(Object.values(copy).every(nonEmpty)).toBe(true);
      const storage = storageCopy(locale);
      expect(storage).not.toBe(storageCopy("en"));
      expect(storage).toHaveLength(storageCopy("en").length);
      expect(storage.every(nonEmpty)).toBe(true);
    }
  });

  test("registration-time copy is a whole bundle the host can re-resolve", () => {
    expect(localized("feedsTitle")).toEqual({
      default: "RSS Feeds",
      translations: expect.objectContaining({ "zh-Hans": "RSS 订阅", ja: "RSSフィード" }),
    });
    expect(Object.keys(localized("toolListFeeds").translations).sort()).toEqual(TRANSLATED);
  });

  test("resolves exact tag, base language, script-less Chinese and the English default", () => {
    expect(tr("zh-Hant", "refresh")).toBe("重新整理");
    expect(tr("zh-TW", "refresh")).toBe("重新整理");
    expect(tr("zh-CN", "refresh")).toBe("刷新");
    expect(tr("de-AT", "refresh")).toBe("Aktualisieren");
    expect(tr("nl", "refresh")).toBe("Refresh");
  });

  test("counts take the language's plural form", () => {
    expect(articlesTag("en", 1)).toBe("1 article");
    expect(articlesTag("en", 0)).toBe("0 articles");
    expect(articlesTag("ru", 1)).toBe("1 статья");
    expect(articlesTag("ru", 3)).toBe("3 статьи");
    expect(articlesTag("ru", 5)).toBe("5 статей");
    expect(articlesTag("ru", 21)).toBe("21 статья");
    expect(articlesTag("fr", 0)).toBe("0 article");
    expect(trCount("en", "refreshedAll", 1, { n: 1 })).toBe("Refreshed 1 feed");
    expect(trCount("de", "refreshedAll", 2, { n: 2 })).toBe("2 Feeds aktualisiert");
    expect(trCount("en", "refreshedSome", 1200, { ok: 1000, total: 1200 })).toBe("Refreshed 1,000 of 1,200 feeds");
    expect(trCount("ru", "refreshedSome", 1, { ok: 0, total: 1 })).toBe("Обновлено 0 из 1 ленты");
    expect(trCount("es", "refreshedAll", 1_000_000, { n: 1_000_000 })).toBe(
      `${new Intl.NumberFormat("es").format(1_000_000)} fuentes actualizadas`,
    );
  });

  test("the generated book's chrome follows the locale; article text does not", async () => {
    const xml = `<rss><channel><title>T</title>
      <item><link>https://example.com/a</link><description>&lt;p&gt;Body&lt;/p&gt;</description></item>
      <item><guid>b</guid></item></channel></rss>`;
    const en = await parseFeed(xml, "https://example.com/feed");
    const zh = await parseFeed(xml, "https://example.com/feed", 30, "zh-Hans");
    expect(en.articles.map((article) => article.title)).toEqual(["Article 1", "Article 2"]);
    expect(zh.articles.map((article) => article.title)).toEqual(["文章 1", "文章 2"]);
    expect(en.content.sections[0]!.html).toContain(">Read on the web</a>");
    expect(zh.content.sections[0]!.html).toContain(">在网页上阅读</a></p><p>Body</p>");
    expect(zh.content.sections[1]!.html).toBe("<p>（订阅源中没有正文）</p>");
    // Article identity never depends on the language the snapshot was built in,
    // including an anonymous article whose body is the placeholder.
    expect(zh.articles.map((article) => article.id)).toEqual(en.articles.map((article) => article.id));
    const anonymous = "<rss><channel><item><title>Same</title></item></channel></rss>";
    expect((await parseFeed(anonymous, "https://example.com/feed", 30, "ja")).articles[0]!.id).toBe(
      (await parseFeed(anonymous, "https://example.com/feed")).articles[0]!.id,
    );
  });

  test("the manifest translates its name, description and schedule into every locale", () => {
    const translations = (manifest as { translations?: Record<string, Record<string, unknown>> }).translations ?? {};
    expect(Object.keys(translations).sort()).toEqual(TRANSLATED);
    for (const [locale, entry] of Object.entries(translations)) {
      expect({ locale, name: nonEmpty(entry.name), description: nonEmpty(entry.description) }).toEqual({
        locale,
        name: true,
        description: true,
      });
      const schedules = entry.schedules as Record<string, string>;
      expect(Object.keys(schedules)).toEqual(manifest.schedules.map((schedule) => schedule.id));
      expect(Object.values(schedules).every(nonEmpty)).toBe(true);
    }
    for (const setting of manifest.settings) {
      for (const text of [setting.label, setting.helperText]) {
        expect(Object.keys(text.translations).sort()).toEqual(TRANSLATED);
        expect(Object.values(text.translations).every(nonEmpty)).toBe(true);
      }
    }
  });
});
