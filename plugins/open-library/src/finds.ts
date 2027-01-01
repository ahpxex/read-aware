/** What a lookup found for a book, in a line: the values that are short, and the names of the rest. */
import type { Fields } from "./open-library";
import { tr, type StringKey } from "./strings";

export type Finds = { fields: Fields; cover: boolean };

/** Short enough to be shown as they are. */
const VALUES: readonly [field: string, label: StringKey][] = [
  ["open-library.rating", "rating"],
  ["open-library.pages", "pages"],
  ["open-library.firstPublished", "firstPublished"],
];
/** Only named: the book's details show them. */
const NAMES: readonly [field: string, label: StringKey][] = [
  ["publisher", "publisher"],
  ["description", "description"],
  ["subjects", "subjects"],
];

export function describeFinds(locale: string, { fields, cover }: Finds): string {
  const held = (key: string) => fields[key] !== undefined && fields[key] !== null;
  const parts = [
    ...VALUES.filter(([key]) => held(key)).map(([key, label]) => `${tr(locale, label)} ${String(fields[key])}`),
    ...NAMES.filter(([key]) => held(key)).map(([, label]) => tr(locale, label)),
    ...(cover ? [tr(locale, "cover")] : []),
  ];
  return (parts.length ? parts : [tr(locale, "url")]).join(" · ");
}
