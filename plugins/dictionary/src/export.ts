import type { PluginContext, PluginDocument } from "@read-aware/plugin-types";
import { csvCell, definitionForExport, localDateStamp } from "./format";
import { exportedToast, type StringKey, tr } from "./strings";
import type { SavedWord } from "./types";

const COLUMNS: StringKey[] = [
  "csvWord",
  "csvPronunciation",
  "csvDefinition",
  "csvEtymology",
  "csvContextualMeaning",
  "csvLanguage",
  "book",
  "csvSourceContext",
  "csvAddedAt",
];

/** Headers and example labels follow the app language the export runs in. */
export function savedWordsCsv(saved: PluginDocument<SavedWord>[], locale: string): string {
  const rows = [
    COLUMNS.map((column) => tr(locale, column)),
    ...saved.map(({ data: word }) => [
      word.term,
      word.entry.pronunciation,
      definitionForExport(word.entry, locale),
      word.entry.etymology,
      word.entry.contextualMeaning,
      word.language,
      word.bookTitle,
      word.context,
      word.addedAt,
    ]),
  ];

  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

export async function exportSavedWords(
  ctx: PluginContext,
  saved: PluginDocument<SavedWord>[],
): Promise<{ toast: string } | undefined> {
  const exported = await ctx.services.ui.exportFile({
    filename: `readaware-dictionary-${localDateStamp(new Date())}.csv`,
    content: savedWordsCsv(saved, ctx.locale),
    mimeType: "text/csv;charset=utf-8",
  });
  if (!exported) return undefined;

  return { toast: exportedToast(ctx.locale, saved.length) };
}
