import { useState } from "react";
import { Button } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { Annotation } from "@/features/annotations";
import type { BookWords } from "../hooks/useBookWords";

/** Passages shown before the rest are asked for: a day of study may have fifty, and an import hundreds. */
const SHOWN = 6;

type Props = {
  marks: readonly Annotation[];
  words: BookWords;
  /** The day has more than one book, and a passage says which it is from. */
  named: boolean;
};

/** What was marked on a day: the passages, and what was written about them. */
export function Passages({ marks, words, named }: Props) {
  const { t } = useTranslation("stats");
  const [all, setAll] = useState(false);
  const shown = all ? marks : marks.slice(0, SHOWN);
  return (
    <>
      {shown.map((mark, index) => (
        <figure key={mark.id} className="mt-3 mb-1">
          {mark.text && (
            <blockquote className="line-clamp-5 font-serif text-lg leading-8 text-fg">{mark.text}</blockquote>
          )}
          {mark.type === "note" && mark.content && (
            <p className="mt-1.5 line-clamp-6 text-sm leading-6 whitespace-pre-line text-fg-muted">{mark.content}</p>
          )}
          {/* Passages in a row from one book say so once, under the last. */}
          {named && mark.bookId !== shown[index + 1]?.bookId && (
            <figcaption className="mt-1 truncate text-caption text-fg-muted">{words.name(mark.bookId)}</figcaption>
          )}
        </figure>
      ))}
      {shown.length < marks.length && (
        <Button variant="link" size="sm" className="mt-1 font-normal text-fg-muted" onClick={() => setAll(true)}>
          {t("diary.more", { count: marks.length - shown.length })}
        </Button>
      )}
    </>
  );
}
