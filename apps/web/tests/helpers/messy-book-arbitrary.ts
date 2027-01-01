/** Random messy books (see messy-book.ts): a few chapters, most of them with something wrong. */
import fc from "fast-check";
import {
  EXTRAS,
  FILE_FAULTS,
  PACKAGE_FAULTS,
  STYLES,
  WRAPS,
  type FileFault,
  type MessyBook,
  type MessyChapter,
  type MessyReading,
  type PackageFault,
  type Style,
  type Wrap,
} from "./messy-book";

const keyOf = <T extends string>(table: Record<T, string>) => fc.constantFrom(...(Object.keys(table) as T[]));

const anyChapter: fc.Arbitrary<MessyChapter> = fc.record({
  fault: fc.option(keyOf<FileFault>(FILE_FAULTS), { freq: 2 }),
  wrap: fc.oneof({ weight: 1, arbitrary: fc.constant<Wrap>("plain") }, { weight: 4, arbitrary: keyOf<Wrap>(WRAPS) }),
  styles: fc.uniqueArray(keyOf<Style>(STYLES), { maxLength: 2 }),
  extras: fc.uniqueArray(fc.constantFrom(...EXTRAS), { maxLength: 2 }),
  paragraphs: fc.integer({ min: 1, max: 12 }),
  length: fc.integer({ min: 5, max: 500 }),
  script: fc.constantFrom("latin", "latin", "han", "arabic"),
  linear: fc.integer({ min: 0, max: 9 }).map((chance) => chance > 0),
  toc: fc.uniqueArray(fc.constantFrom("start", "middle", "inline", "nowhere"), { maxLength: 3 }),
});

/** Where a letter is as tall as the page, a few words are pages enough: a walk turns ten a second. */
const chapter = anyChapter.map((any) =>
  any.styles.includes("hugeText")
    ? { ...any, paragraphs: Math.min(any.paragraphs, 4), length: Math.min(any.length, 20) }
    : any,
);

export const messyBook: fc.Arbitrary<MessyBook> = fc.record({
  title: fc.constant("A Messy Book"),
  faults: fc.uniqueArray(keyOf<PackageFault>(PACKAGE_FAULTS), { maxLength: 2 }),
  chapters: fc.array(chapter, { minLength: 1, maxLength: 5 }),
});

export const messyReading: fc.Arbitrary<MessyReading> = fc.record({
  book: messyBook,
  mode: fc.constantFrom("paginated-single", "paginated-double", "scroll"),
  width: fc.constantFrom(390, 820, 1280),
  height: fc.constantFrom(560, 844),
});
