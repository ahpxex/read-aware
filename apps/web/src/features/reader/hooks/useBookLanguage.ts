import { useAtomValue } from "jotai";
import { readerBookLanguagesAtom } from "@/state/ui";

/** The language found for a book when it was opened (`bookLanguage`), where that was possible. */
export function useBookLanguage(bookId: string | undefined): string | undefined {
  const language = useAtomValue(readerBookLanguagesAtom)[bookId ?? ""];
  return language && language !== "und" ? language : undefined;
}
