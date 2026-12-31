import { useEffect, useState, useSyncExternalStore } from "react";
import { useAtomValue } from "jotai";
import { useLocale } from "@/i18n";
import { actionEnabled, actionVisible, readerStatusAtom, type PluginReaderPlace } from "@/features/plugins/runtime";
import { createLogger } from "@/platform/logger";
import { createStatusTexts, statusText } from "../lib/status-texts";

const log = createLogger("reader-status");

/**
 * What the plugins' items placed in the strips say about the shown pages
 * (`createStatusTexts`). Nothing is asked while `resting` is false: text that
 * runs past has no page to speak of yet, and the strips are out of sight.
 */
export function useReaderStatusTexts(
  book: { id: string; title: string; author?: string },
  placed: ReadonlySet<string>,
  places: readonly PluginReaderPlace[],
  resting: boolean,
): (item: string, place: PluginReaderPlace) => string | null {
  const [texts] = useState(() =>
    createStatusTexts((item, error) => log.warn(`Reader status "${item}" was not answered`, error)),
  );
  const snapshot = useSyncExternalStore(texts.subscribe, texts.current);
  const items = useAtomValue(readerStatusAtom).filter(
    (item) => placed.has(item.key) && actionVisible(item) && actionEnabled(item),
  );
  const { id, title, author } = book;
  const locale = useLocale();
  // Every render: what was asked already is not asked again.
  useEffect(() => {
    if (resting) texts.ask({ id, title, ...(author ? { author } : {}) }, items, places, locale);
  });
  return (item, place) => (items.some(({ key }) => key === item) ? statusText(snapshot, item, place) : null);
}
