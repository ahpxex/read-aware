import { useLocale } from "@/i18n";

/**
 * What stands for a saved question where the others have an icon: the first
 * letter of the name the reader gave it, so that two of them side by side in
 * the bar can be told apart. Drawn as an icon is, so it is no part of the words
 * of what it stands on.
 */
export function QuestionGlyph({ name, size }: { name: string; size: number }) {
  const locale = useLocale();
  const [first] = new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(name.trim());
  return (
    <span
      aria-hidden="true"
      data-letter={first?.segment.toLocaleUpperCase(locale)}
      className="flex shrink-0 items-center justify-center font-sans font-medium leading-none before:content-[attr(data-letter)]"
      style={{ width: size, height: size, fontSize: size - 1 }}
    />
  );
}
