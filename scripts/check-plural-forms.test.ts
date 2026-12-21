import { expect, test } from "bun:test";
import { type Catalog, pluralFindings } from "./check-plural-forms";

const catalog = (locale: string, json: unknown, namespace = "shelf"): Catalog => ({
  file: `${locale}/${namespace}.json`,
  locale,
  namespace,
  json,
});
const found = (...catalogs: Catalog[]) =>
  pluralFindings(catalogs).map(({ file, key, problem }) => `${file} ${key}: ${problem}`);

const english = catalog("en", { books_one: "{{count}} book", books_other: "{{count}} books" });

test("each language needs exactly the plural forms Intl.PluralRules gives it", () => {
  expect(
    found(
      english,
      catalog("ru", { books_one: "{{count}} книга", books_other: "{{count}} книги" }),
      catalog("fr", { books_one: "{{count}} livre", books_other: "{{count}} livres" }),
      catalog("ja", { books_one: "{{count}} 冊", books_other: "{{count}} 冊" }),
    ),
  ).toEqual([
    "ru/shelf.json books: lacks the few, many form(s) ru uses",
    "fr/shelf.json books: lacks the many form(s) fr uses",
    "ja/shelf.json books: has one form(s), which ja never selects",
  ]);
});

test("complete families in every language pass", () => {
  expect(
    found(
      english,
      catalog("ru", {
        books_one: "{{count}} книга",
        books_few: "{{count}} книги",
        books_many: "{{count}} книг",
        books_other: "{{count}} книги",
      }),
      catalog("fr", {
        books_one: "{{count}} livre",
        books_many: "{{count}} de livres",
        books_other: "{{count}} livres",
      }),
      catalog("ja", { books_other: "{{count}} 冊" }),
    ),
  ).toEqual([]);
});

test("a plain twin of a family and a phrase counted in only one language are reported", () => {
  expect(
    found(
      catalog("en", { books: "{{count}} books", books_one: "{{count}} book", books_other: "{{count}} books" }),
      catalog("zh-Hans", { books: "{{count}} 本书" }),
      catalog("de", {
        books_one: "{{count}} Buch",
        books_other: "{{count}} Bücher",
        pages_one: "{{count}} Seite",
        pages_other: "{{count}} Seiten",
      }),
    ),
  ).toEqual([
    "en/shelf.json books: is both a plain key and a plural family; drop the plain key",
    "zh-Hans/shelf.json books: is counted in en but not here",
    "zh-Hans/shelf.json books: interpolates {{count}} but has no plural forms",
    "de/shelf.json pages: is counted here but not in en",
  ]);
});

test("{{count}} in a plain key is reported, with or without a format", () => {
  expect(
    found(
      catalog("en", {
        shown: "Showing the first {{count}}",
        total: "{{ count, number }} in all",
        page: "Page {{page}}",
      }),
    ),
  ).toEqual([
    "en/shelf.json shown: interpolates {{count}} but has no plural forms",
    "en/shelf.json total: interpolates {{count}} but has no plural forms",
  ]);
});

test("English that puts a placeholder before a plural noun needs plural forms; a verb does not", () => {
  expect(
    found(
      catalog("en", {
        credits: "{{used}} of {{limit}} credits",
        verb: "{{name}} uses this book",
        noun: "{{plugin}} needs access",
        notPlural: "{{percent}} into {{book}}",
        glass: "{{name}} glass",
      }),
    ),
  ).toEqual(['en/shelf.json credits: puts {{limit}} before "credits" without plural forms']);
});

test("a form that also covers numbers other than 1 must show the number", () => {
  expect(
    found(
      catalog("en", { failed_one: "“{{title}}” couldn't be imported.", failed_other: "{{count}} books failed" }),
      catalog("ru", {
        failed_one: "Не удалось импортировать «{{title}}».",
        failed_few: "{{count}} книги",
        failed_many: "{{count}} книг",
        failed_other: "{{count}} книги",
      }),
      catalog("fr", {
        failed_one: "« {{title}} » n’a pas pu être importé.",
        failed_many: "{{count}} de livres",
        failed_other: "{{count}} livres",
      }),
    ),
  ).toEqual([
    "ru/shelf.json failed_one: leaves out {{count}}, but ru also reads 21 with this form; show the number, or give exactly one its own key",
    "fr/shelf.json failed_one: leaves out {{count}}, but fr also reads 0 with this form; show the number, or give exactly one its own key",
  ]);
});

test("namespaces are compared with the same namespace in English only", () => {
  expect(
    found(
      english,
      catalog("en", { pages: "Page {{page}}" }, "reader"),
      catalog("de", { books_one: "{{count}} Buch", books_other: "{{count}} Bücher" }),
      catalog("de", { pages: "Seite {{page}}" }, "reader"),
    ),
  ).toEqual([]);
});
