import { webImages } from "./images";
import { AppError } from "@read-aware/core";
import type { AgentFetch } from "../models/transport";
import type { WebClient, WebProvider } from "./types";
import {
  domainQuery,
  fetchInput,
  fetchResult,
  jsonRequest,
  malformed,
  record,
  searchInput,
  searchResult,
  sourceUrl,
  string,
} from "./shared";

export function createKeenableClient(apiKey: string, transport: AgentFetch): WebClient {
  const request = jsonRequest("Keenable", apiKey, transport, { "X-API-Key": apiKey.trim() });
  return {
    async search(raw, signal) {
      const input = searchInput(raw);
      // One domain uses the `site` parameter; several go into the query as `site:` operators.
      const single = input.domains?.length === 1 ? input.domains[0] : undefined;
      const data = await request(
        "https://api.keenable.ai/v1/search",
        {
          query: single || !input.domains?.length ? input.query : domainQuery(input),
          max_results: input.limit,
          snippet_max_length: 800,
          // Cards are short-lived generated pages (cards.keenable.ai), not citable sources.
          disable_cards: true,
          ...(single ? { site: single } : {}),
          ...(input.recencyDays ? { published_after: `${input.recencyDays}d` } : {}),
        },
        signal,
      );
      if (!Array.isArray(data.results)) throw malformed();
      return searchResult(
        "keenable",
        input,
        data.results.map((item) => {
          const row = record(item);
          return {
            title: string(row.title, 300),
            url: sourceUrl(row.url),
            snippet: string(row.snippet || row.description, 800),
            ...(typeof row.published_at === "string" ? { publishedAt: row.published_at.slice(0, 80) } : {}),
          };
        }),
        input.language ? ["Keenable has no explicit language filter; results follow the query language."] : undefined,
      );
    },
    async fetch(raw, signal) {
      const input = fetchInput(raw);
      const data = await request(
        "https://api.keenable.ai/v1/fetch",
        {
          urls: [input.url],
          ...(input.includeImages ? { content: { images: 8 } } : {}),
          ...(input.fresh ? { retrieval: { max_age_hours: 0 } } : {}),
        },
        signal,
      );
      if (!Array.isArray(data.results)) throw malformed();
      if (!data.results.length) throw new AppError("search/fetch-failed", "Keenable could not read this URL");
      const row = record(data.results[0]);
      if (row.error) throw new AppError("search/fetch-failed", "Keenable could not read this URL");
      return fetchResult("keenable", input, {
        url: row.url,
        title: row.title,
        text: row.content,
        publishedAt: row.published_at,
        ...(input.includeImages
          ? { images: webImages([row.image, ...(Array.isArray(row.images) ? row.images : [])], row.url, row.title) }
          : {}),
      });
    },
  };
}
export const keenableProvider: WebProvider = {
  id: "keenable",
  label: "Keenable",
  keyUrl: "https://app.keenable.ai/console/api-keys",
  supportsFetch: true,
  create: createKeenableClient,
};
