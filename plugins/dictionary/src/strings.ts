/**
 * User-facing copy. Registration-time titles and tool labels pass the whole
 * bundle (`localized`) so the host follows a language switch; views, toasts
 * and the CSV export resolve against `ctx.locale` when they are built (`tr`):
 * exact tag, then base language, then the English default.
 *
 * Terms follow the app's own dictionary and vocabulary copy
 * (apps/web/src/i18n/locales/<locale>/{reader,ai}.json).
 */

type Localized = { default: string; [locale: string]: string };

const STRINGS = {
  lookUp: {
    default: "Look up",
    "zh-Hans": "查词",
    "zh-Hant": "查詢",
    ja: "調べる",
    ru: "Найти в словаре",
    fr: "Rechercher",
    de: "Nachschlagen",
    es: "Consultar",
  },
  dictionary: {
    default: "Dictionary",
    "zh-Hans": "词典",
    "zh-Hant": "字典",
    ja: "辞書",
    ru: "Словарь",
    fr: "Dictionnaire",
    de: "Wörterbuch",
    es: "Diccionario",
  },
  openSavedWords: {
    default: "Dictionary: saved words",
    "zh-Hans": "词典：已保存的词",
    "zh-Hant": "字典：已儲存的詞",
    ja: "辞書：保存した単語",
    ru: "Словарь: сохранённые слова",
    fr: "Dictionnaire : mots enregistrés",
    de: "Wörterbuch: gespeicherte Wörter",
    es: "Diccionario: palabras guardadas",
  },
  toolDeleteSavedWord: {
    default: "Delete saved word",
    "zh-Hans": "删除已保存的词",
    "zh-Hant": "刪除已儲存的詞",
    ja: "保存した単語を削除",
    ru: "Удалить сохранённое слово",
    fr: "Supprimer un mot enregistré",
    de: "Gespeichertes Wort löschen",
    es: "Eliminar una palabra guardada",
  },
  exportSavedWords: {
    default: "Export saved words",
    "zh-Hans": "导出已保存的词",
    "zh-Hant": "匯出已儲存的詞",
    ja: "保存した単語をエクスポート",
    ru: "Экспортировать сохранённые слова",
    fr: "Exporter les mots enregistrés",
    de: "Gespeicherte Wörter exportieren",
    es: "Exportar palabras guardadas",
  },
  toolLookUpWord: {
    default: "Look up word",
    "zh-Hans": "查词",
    "zh-Hant": "查詢字詞",
    ja: "単語を調べる",
    ru: "Найти слово в словаре",
    fr: "Rechercher un mot",
    de: "Wort nachschlagen",
    es: "Consultar una palabra",
  },
  savedWords: {
    default: "Saved words",
    "zh-Hans": "已保存的词",
    "zh-Hant": "已儲存的詞",
    ja: "保存した単語",
    ru: "Сохранённые слова",
    fr: "Mots enregistrés",
    de: "Gespeicherte Wörter",
    es: "Palabras guardadas",
  },
  toolSaveWord: {
    default: "Save word",
    "zh-Hans": "保存词语",
    "zh-Hant": "儲存詞語",
    ja: "単語を保存",
    ru: "Сохранить слово",
    fr: "Enregistrer un mot",
    de: "Wort speichern",
    es: "Guardar una palabra",
  },
  savedToast: {
    default: "Saved “{term}”",
    "zh-Hans": "已保存“{term}”",
    "zh-Hant": "已儲存「{term}」",
    ja: "「{term}」を保存しました",
    ru: "Сохранено: «{term}»",
    fr: "Mot enregistré : « {term} »",
    de: "„{term}“ gespeichert",
    es: "Se guardó «{term}»",
  },
  writingEntry: {
    default: "Writing the full entry…",
    "zh-Hans": "正在写完整词条…",
    "zh-Hant": "正在撰寫完整詞條…",
    ja: "項目の残りを書いています…",
    ru: "Дописываем статью…",
    fr: "Rédaction de l’article complet…",
    de: "Der vollständige Eintrag wird geschrieben …",
    es: "Escribiendo la entrada completa…",
  },
  tryAgain: {
    default: "Try again",
    "zh-Hans": "重试",
    "zh-Hant": "重試",
    ja: "再試行",
    ru: "Повторить",
    fr: "Réessayer",
    de: "Erneut versuchen",
    es: "Reintentar",
  },
  deletedToast: {
    default: "Deleted “{term}”",
    "zh-Hans": "已删除“{term}”",
    "zh-Hant": "已刪除「{term}」",
    ja: "「{term}」を削除しました",
    ru: "Удалено: «{term}»",
    fr: "Mot supprimé : « {term} »",
    de: "„{term}“ gelöscht",
    es: "Se eliminó «{term}»",
  },
  // One/other by Intl.PluralRules; the translations put the count where no word agrees with it.
  exportedOne: {
    default: "Exported {n} saved word",
    "zh-Hans": "已导出 {n} 个词",
    "zh-Hant": "已匯出 {n} 個詞",
    ja: "{n} 語をエクスポートしました",
    ru: "Экспортировано слов: {n}",
    fr: "Mots exportés : {n}",
    de: "Exportierte Wörter: {n}",
    es: "Palabras exportadas: {n}",
  },
  exportedOther: {
    default: "Exported {n} saved words",
    "zh-Hans": "已导出 {n} 个词",
    "zh-Hant": "已匯出 {n} 個詞",
    ja: "{n} 語をエクスポートしました",
    ru: "Экспортировано слов: {n}",
    fr: "Mots exportés : {n}",
    de: "Exportierte Wörter: {n}",
    es: "Palabras exportadas: {n}",
  },
  emptyNotebook: {
    default: "No saved words yet. Select a word while reading and choose “{action}”.",
    "zh-Hans": "还没有保存的词。阅读时选中一个词，选择“{action}”即可。",
    "zh-Hant": "還沒有儲存的詞。閱讀時選取一個詞，選擇「{action}」即可。",
    ja: "まだ保存された単語はありません。読書中に単語を選択して「{action}」を選んでください。",
    ru: "Пока нет сохранённых слов. Выделите слово во время чтения и выберите «{action}».",
    fr: "Aucun mot enregistré. Sélectionnez un mot pendant la lecture et choisissez « {action} ».",
    de: "Noch keine gespeicherten Wörter. Markiere beim Lesen ein Wort und wähle „{action}“.",
    es: "Aún no hay palabras guardadas. Selecciona una palabra al leer y elige «{action}».",
  },
  searchSavedWords: {
    default: "Search saved words",
    "zh-Hans": "搜索已保存的词",
    "zh-Hant": "搜尋已儲存的詞",
    ja: "保存した単語を検索",
    ru: "Поиск по сохранённым словам",
    fr: "Rechercher dans les mots enregistrés",
    de: "Gespeicherte Wörter durchsuchen",
    es: "Buscar palabras guardadas",
  },
  book: {
    default: "Book",
    "zh-Hans": "书籍",
    "zh-Hant": "書籍",
    ja: "本",
    ru: "Книга",
    fr: "Livre",
    de: "Buch",
    es: "Libro",
  },
  added: {
    default: "Added",
    "zh-Hans": "添加于",
    "zh-Hant": "新增於",
    ja: "追加日",
    ru: "Добавлено",
    fr: "Ajouté le",
    de: "Hinzugefügt",
    es: "Añadida",
  },
  targetLanguage: {
    default: "Target language",
    "zh-Hans": "释义语言",
    "zh-Hant": "釋義語言",
    ja: "解説の言語",
    ru: "Язык толкований",
    fr: "Langue des définitions",
    de: "Sprache der Erklärungen",
    es: "Idioma de las definiciones",
  },
  matchAppLanguage: {
    default: "Match app language",
    "zh-Hans": "跟随应用语言",
    "zh-Hant": "跟隨應用程式語言",
    ja: "アプリの言語に合わせる",
    ru: "Как в приложении",
    fr: "Langue de l’application",
    de: "Wie App-Sprache",
    es: "Idioma de la aplicación",
  },
  deleteWord: {
    default: "Delete word",
    "zh-Hans": "删除词语",
    "zh-Hant": "刪除詞語",
    ja: "単語を削除",
    ru: "Удалить слово",
    fr: "Supprimer le mot",
    de: "Wort löschen",
    es: "Eliminar palabra",
  },
  csvWord: {
    default: "Word",
    "zh-Hans": "词语",
    "zh-Hant": "詞語",
    ja: "単語",
    ru: "Слово",
    fr: "Mot",
    de: "Wort",
    es: "Palabra",
  },
  csvPronunciation: {
    default: "Pronunciation",
    "zh-Hans": "发音",
    "zh-Hant": "發音",
    ja: "発音",
    ru: "Произношение",
    fr: "Prononciation",
    de: "Aussprache",
    es: "Pronunciación",
  },
  csvDefinition: {
    default: "Definition",
    "zh-Hans": "释义",
    "zh-Hant": "釋義",
    ja: "語義",
    ru: "Определение",
    fr: "Définition",
    de: "Definition",
    es: "Definición",
  },
  csvEtymology: {
    default: "Etymology",
    "zh-Hans": "词源",
    "zh-Hant": "詞源",
    ja: "語源",
    ru: "Происхождение",
    fr: "Origine",
    de: "Herkunft",
    es: "Origen",
  },
  csvContextualMeaning: {
    default: "Contextual meaning",
    "zh-Hans": "语境释义",
    "zh-Hant": "語境釋義",
    ja: "文脈での意味",
    ru: "В контексте",
    fr: "En contexte",
    de: "Im Kontext",
    es: "En contexto",
  },
  csvLanguage: {
    default: "Language",
    "zh-Hans": "语言",
    "zh-Hant": "語言",
    ja: "言語",
    ru: "Язык",
    fr: "Langue",
    de: "Sprache",
    es: "Idioma",
  },
  csvSourceContext: {
    default: "Source context",
    "zh-Hans": "原文语境",
    "zh-Hant": "原文語境",
    ja: "原文",
    ru: "Фрагмент текста",
    fr: "Passage",
    de: "Textstelle",
    es: "Pasaje",
  },
  csvAddedAt: {
    default: "Added at",
    "zh-Hans": "添加时间",
    "zh-Hant": "新增時間",
    ja: "追加日時",
    ru: "Дата добавления",
    fr: "Date d’ajout",
    de: "Hinzugefügt am",
    es: "Fecha de adición",
  },
  example: {
    default: "Example: {text}",
    "zh-Hans": "例句：{text}",
    "zh-Hant": "例句：{text}",
    ja: "例文：{text}",
    ru: "Пример: {text}",
    fr: "Exemple : {text}",
    de: "Beispiel: {text}",
    es: "Ejemplo: {text}",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

/** The app's translation tags; every key carries all of them. */
export const TRANSLATED_LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es"] as const;

/** Exposed for the completeness test. */
export const STRING_TABLE: Readonly<Record<StringKey, Localized>> = STRINGS;

export function tr(locale: string, key: StringKey, params?: Record<string, string | number>): string {
  const bundle: Localized = STRINGS[key];
  const requested = locale.toLowerCase();
  const base = requested.split("-")[0];
  const exact = Object.keys(bundle).find(
    (candidate) => candidate !== "default" && candidate.toLowerCase() === requested,
  );
  // Chinese locales without a script subtag: zh-CN/zh-SG read Simplified, zh-TW/zh-HK/zh-MO Traditional.
  const chinese = base === "zh" ? (/-(tw|hk|mo|hant)\b/.test(requested) ? "zh-Hant" : "zh-Hans") : undefined;
  const match =
    exact ??
    chinese ??
    Object.keys(bundle).find((candidate) => candidate !== "default" && candidate.toLowerCase() === base);
  let text = bundle[match ?? "default"] ?? bundle.default;
  for (const [name, value] of Object.entries(params ?? {})) text = text.split(`{${name}}`).join(String(value));
  return text;
}

/** The whole bundle, for registration titles and labels the host resolves against the live locale. */
export function localized(key: StringKey): { default: string; translations: Record<string, string> } {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

/** The export toast, with the plural form chosen by the locale's rules. */
export function exportedToast(locale: string, count: number): string {
  const one = new Intl.PluralRules(locale).select(count) === "one";
  return tr(locale, one ? "exportedOne" : "exportedOther", { n: new Intl.NumberFormat(locale).format(count) });
}

/**
 * Palette matching for the saved-words command. `keywords` is a plain string
 * fixed at registration, so it carries every language's terms at once.
 */
export const COMMAND_KEYWORDS = [
  "saved words dictionary notebook vocabulary",
  "词典 生词 词汇表 已保存",
  "字典 詞彙表 已儲存",
  "辞書 単語帳 単語",
  "словарь сохранённые слова",
  "dictionnaire lexique mots",
  "Wörterbuch Vokabular Wörter",
  "diccionario vocabulario palabras",
].join(" ");
