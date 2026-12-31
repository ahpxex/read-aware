import { describe, expect, test } from "bun:test";
import type { PluginDocument, PluginListView } from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import { savedWordsCsv } from "../src/export";
import { languageOptions } from "../src/languages";
import { exportedToast, STRING_TABLE, TRANSLATED_LOCALES, tr } from "../src/strings";
import type { DictionaryContext, SavedWord } from "../src/types";
import { notebookView, wordDetailView } from "../src/views";

const word: PluginDocument<SavedWord> = {
  id: "English serendipity",
  updatedAt: "2026-07-24T00:00:00.000Z",
  revision: "a".repeat(32),
  data: {
    term: "serendipity",
    language: "English",
    targetLanguage: "en",
    entry: { headword: "serendipity", senses: [{ partOfSpeech: "noun", definition: "luck", examples: ["By luck."] }] },
    bookTitle: "Frankenstein",
    addedAt: "2026-07-24T00:00:00.000Z",
  },
};

function context(rows: PluginDocument<SavedWord>[]) {
  return {
    locale: "en",
    services: {
      storage: {
        get: () => undefined,
        collection: () => ({ list: async () => rows, delete: async () => {} }),
      },
      ui: { liveView: async (render: () => unknown) => render() },
    },
  } as unknown as DictionaryContext;
}

describe("Dictionary copy", () => {
  test("every string carries all seven translations", () => {
    for (const [key, bundle] of Object.entries(STRING_TABLE)) {
      expect(bundle.default, key).toBeTruthy();
      for (const locale of TRANSLATED_LOCALES) expect(bundle[locale]?.trim(), `${key} ${locale}`).toBeTruthy();
      expect(
        Object.keys(bundle)
          .filter((tag) => tag !== "default")
          .sort(),
        key,
      ).toEqual([...TRANSLATED_LOCALES].sort());
    }
  });

  test("the manifest names and describes the plugin in every app language", () => {
    expect(Object.keys(manifest.translations).sort()).toEqual([...TRANSLATED_LOCALES].sort());
    for (const locale of TRANSLATED_LOCALES) {
      const translation = manifest.translations[locale];
      expect(translation.name.trim(), locale).toBeTruthy();
      expect(translation.description.trim(), locale).toBeTruthy();
    }
  });

  test("views follow the app language at the moment they open", async () => {
    const ctx = context([]);
    (ctx as { locale: string }).locale = "zh-Hans";
    const zh = (await notebookView(ctx)) as PluginListView;
    expect(zh.emptyText).toBe("还没有保存的词。阅读时选中一个词，选择「查词」即可。");
    // Nothing saved, nothing to export.
    expect(zh.actions ?? []).toEqual([]);

    (ctx as { locale: string }).locale = "ja";
    const ja = (await notebookView(ctx)) as PluginListView;
    expect(ja.searchPlaceholder).toBe("保存した単語を検索");
    expect(ja.emptyText).toContain("「調べる」");
  });

  test("the word detail labels its metadata, picker and delete action", async () => {
    const ctx = context([word]);
    (ctx as { locale: string }).locale = "ja";
    const detail = await wordDetailView(ctx, word);
    expect(detail.metadata?.map((item) => ("label" in item ? item.label : ""))).toEqual(["本", "追加日"]);
    expect(detail.controls?.[0]?.label).toBe("解説の言語");
    expect(detail.controls?.[0]?.options[0]?.label).toBe("アプリの言語に合わせる");
    expect(detail.actions?.[0]?.label).toBe("単語を削除");
    expect(await detail.actions?.[0]?.run()).toEqual({ close: true, toast: "「serendipity」を削除しました" });
  });

  test("language names stay in their own language; only the automatic choice is translated", () => {
    const zh = languageOptions("zh-Hans");
    expect(zh[0]).toEqual({ value: "auto", label: "跟随应用语言" });
    expect(zh.find((option) => option.value === "ru")?.label).toBe("Русский");
    expect(languageOptions("en")[0]?.label).toBe("Match app language");
  });

  test("toasts and the CSV export resolve against the locale", () => {
    expect(exportedToast("en", 1)).toBe("Exported 1 saved word");
    expect(exportedToast("en", 3)).toBe("Exported 3 saved words");
    expect(exportedToast("ru", 21)).toBe("Экспортировано слов: 21");
    expect(exportedToast("zh-Hans", 2)).toBe("已导出 2 个词");
    expect(tr("zh-TW", "savedToast", { term: "x" })).toBe("已儲存「x」");
    expect(tr("fr-CA", "deleteWord")).toBe("Supprimer le mot");

    const csv = savedWordsCsv([word], "zh-Hans").split("\r\n");
    expect(csv[0]).toBe('﻿"词语","发音","释义","词源","语境释义","语言","书籍","原文语境","添加时间"');
    expect(csv[1]).toContain("例句：By luck.");
    expect(savedWordsCsv([word], "en")).toContain('"Word","Pronunciation"');
  });
});
