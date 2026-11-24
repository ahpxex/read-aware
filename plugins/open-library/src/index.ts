/**
 * Open Library as a ReadAware metadata provider. Lookups run only when the
 * user asks (book details) or asks the agent: each one tells Open Library the
 * book's title, authors or ISBN.
 */
import type { PluginContext, PluginMetadataBook, PluginModule } from "@read-aware/plugin-types";
import {
  editionFields,
  isbnOf,
  searchMatch,
  workDescription,
  workFields,
  workKeyOfEdition,
  workRating,
  type Fields,
} from "./open-library";

const ORIGIN = "https://openlibrary.org";
const SEARCH_FIELDS =
  "key,title,author_name,first_publish_year,ratings_average,ratings_count,number_of_pages_median,subject";

type Network = NonNullable<PluginContext["services"]["network"]>;

const label = (value: string, translations: Record<string, string>) => ({ default: value, translations });

async function getJson(network: Network, path: string, query: Record<string, string> = {}): Promise<unknown> {
  const url = new URL(path, ORIGIN);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await network.fetch(url.toString(), { headers: { accept: "application/json" } }, { retry: "safe" });
  // A redirect stub or a missing record is no answer, not a failure.
  if (response.status === 404) return null;
  if (!response.ok)
    throw Object.assign(new Error(`Open Library answered ${response.status}`), { code: "plugin/network-failed" });
  return response.json();
}

/** The work's description and rating, added to what the edition or search gave. */
async function addWork(network: Network, workKey: string | null, fields: Fields): Promise<Fields> {
  if (!workKey?.startsWith("/works/")) return fields;
  const [work, ratings] = await Promise.all([
    getJson(network, `${workKey}.json`),
    fields["open-library.rating"] === undefined ? getJson(network, `${workKey}/ratings.json`) : null,
  ]);
  const description = workDescription(work);
  return { ...fields, ...(description ? { description } : {}), ...workRating(ratings) };
}

export async function lookUp(network: Network, book: PluginMetadataBook): Promise<Fields> {
  const isbn = isbnOf(book);
  if (isbn) {
    const edition = editionFields(
      await getJson(network, "/api/books", { bibkeys: `ISBN:${isbn}`, format: "json", jscmd: "data" }),
      isbn,
    );
    if (edition) {
      const workKey = edition.editionKey
        ? workKeyOfEdition(await getJson(network, `${edition.editionKey}.json`))
        : null;
      return addWork(network, workKey, edition.fields);
    }
  }
  // Open Library refuses queries shorter than three characters.
  if (Array.from(book.title.trim()).length < 3) return {};
  const query: Record<string, string> = { title: book.title, limit: "1", fields: SEARCH_FIELDS };
  if (book.authors[0]) query.author = book.authors[0];
  const doc = searchMatch(await getJson(network, "/search.json", query), book);
  if (!doc) return {};
  return addWork(network, typeof doc.key === "string" ? doc.key : null, workFields(doc));
}

const plugin: PluginModule = {
  activate(ctx) {
    const providers = ctx.contributions.metadataProviders;
    const network = ctx.services.network;
    if (!providers || !network) throw new Error("Open Library needs the library:metadata and network capabilities");
    providers.register({
      name: "Open Library",
      fields: [
        {
          key: "rating",
          type: "rating",
          max: 5,
          label: label("Open Library rating", {
            "zh-Hans": "Open Library 评分",
            "zh-Hant": "Open Library 評分",
            ja: "Open Library の評価",
            de: "Open-Library-Bewertung",
            fr: "Note Open Library",
            es: "Valoración en Open Library",
            ru: "Оценка Open Library",
          }),
        },
        {
          key: "ratingCount",
          type: "number",
          label: label("Open Library ratings", {
            "zh-Hans": "Open Library 评分人数",
            "zh-Hant": "Open Library 評分人數",
            ja: "Open Library の評価数",
            de: "Open-Library-Bewertungen",
            fr: "Nombre de notes Open Library",
            es: "Valoraciones en Open Library",
            ru: "Число оценок Open Library",
          }),
        },
        {
          key: "pages",
          type: "number",
          label: label("Pages", {
            "zh-Hans": "页数",
            "zh-Hant": "頁數",
            ja: "ページ数",
            de: "Seiten",
            fr: "Pages",
            es: "Páginas",
            ru: "Страниц",
          }),
        },
        {
          key: "firstPublished",
          type: "date",
          label: label("First published", {
            "zh-Hans": "首次出版",
            "zh-Hant": "首次出版",
            ja: "初版",
            de: "Erstausgabe",
            fr: "Première publication",
            es: "Primera publicación",
            ru: "Первое издание",
          }),
        },
        {
          key: "url",
          type: "url",
          label: label("Open Library page", {
            "zh-Hans": "Open Library 页面",
            "zh-Hant": "Open Library 頁面",
            ja: "Open Library のページ",
            de: "Open-Library-Seite",
            fr: "Page Open Library",
            es: "Página de Open Library",
            ru: "Страница Open Library",
          }),
        },
      ],
      lookup: (book) => lookUp(network, book),
    });
  },
};

export default plugin;
