/**
 * Open Library as a ReadAware metadata provider. Lookups run only when the
 * user asks (book details) or asks the agent: each one tells Open Library the
 * book's title, authors or ISBN.
 */
import type { PluginContext, PluginMetadataBook, PluginMetadataCover, PluginModule } from "@read-aware/plugin-types";
import {
  coverIdOf,
  coverUrl,
  editionFields,
  isbnOf,
  searchMatch,
  titleParts,
  workDescription,
  workFields,
  workKeyOfEdition,
  workRating,
  type Fields,
} from "./open-library";

const ORIGIN = "https://openlibrary.org";
const SEARCH_FIELDS =
  "key,title,subtitle,author_name,first_publish_year,ratings_average,ratings_count,number_of_pages_median,subject,cover_i";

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

/**
 * The search result that is this book, under the same strict match as the
 * fields; null when none is. Open Library's `title` query searches only the
 * catalogue's main title, so a title with a subtitle finds nothing as a whole:
 * it is asked for whole first (some records fold the subtitle into the title),
 * then by its main part, and the match still weighs the subtitle.
 */
async function searchFor(network: Network, book: PluginMetadataBook): Promise<Record<string, unknown> | null> {
  const titles = [book.title.trim(), titleParts(book.title).main].filter(
    // Open Library refuses queries shorter than three characters.
    (title, at, all) => Array.from(title).length >= 3 && all.indexOf(title) === at,
  );
  for (const title of titles) {
    const query: Record<string, string> = { title, limit: "1", fields: SEARCH_FIELDS };
    if (book.authors[0]) query.author = book.authors[0];
    const doc = searchMatch(await getJson(network, "/search.json", query), book);
    if (doc) return doc;
  }
  return null;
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
  const doc = await searchFor(network, book);
  if (!doc) return {};
  return addWork(network, typeof doc.key === "string" ? doc.key : null, workFields(doc));
}

/** A cover's bytes; null only when Open Library says it has none (404). */
async function getCover(network: Network, url: string): Promise<PluginMetadataCover | null> {
  const response = await network.fetch(url, { headers: { accept: "image/*" } }, { retry: "safe" });
  if (response.status === 404) return null;
  if (!response.ok)
    throw Object.assign(new Error(`Open Library covers answered ${response.status}`), {
      code: "plugin/network-failed",
    });
  return { bytes: await response.arrayBuffer() };
}

/**
 * The edition's cover by ISBN, else the cover of the search result that is
 * this book. Null clears an earlier cover, so it means only that Open Library
 * has none; a refused or failed request rejects, which records nothing.
 */
export async function lookUpCover(network: Network, book: PluginMetadataBook): Promise<PluginMetadataCover | null> {
  const isbn = isbnOf(book);
  if (isbn) {
    const cover = await getCover(network, coverUrl({ isbn }));
    if (cover) return cover;
  }
  const doc = await searchFor(network, book);
  const id = doc ? coverIdOf(doc) : null;
  return id === null ? null : getCover(network, coverUrl({ id }));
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
      lookupCover: (book) => lookUpCover(network, book),
    });
  },
};

export default plugin;
