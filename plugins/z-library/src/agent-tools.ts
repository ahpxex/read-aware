/**
 * Z-Library tools for the reading agent: search the catalogue and download a
 * chosen result into the library. The download tool asks for host approval
 * because it changes the library.
 */
import type { PluginContext } from "@read-aware/plugin-types";
import { ZlibError, type ZlibClient } from "./client";
import { localized } from "./strings";
import type { SearchFilters, SearchOrder, ZlibBook } from "./zlibrary";

const ORDERS: readonly SearchOrder[] = [
  "popular",
  "bestmatch",
  "date",
  "titleA",
  "title",
  "year",
  "filesize",
  "filesizeA",
];

function searchLimit(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(20, Math.max(1, Math.floor(value))) : 10;
}

function textParam(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

export function registerZLibraryTools(ctx: PluginContext, client: ZlibClient): void {
  const tools = ctx.contributions.agentTools;
  if (!tools) return;
  tools.register({
    name: "search_books",
    label: localized("toolSearchLabel"),
    contexts: ["global"],
    description:
      "Search Z-Library for books. Returns matching catalogue entries with title, author, year, publisher, language, format, size, rating, ISBN, book page path and the download token accepted by the Z-Library download tool. The reader’s Z-Library account must be signed in in the plugin settings.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 200 },
        language: { type: "string", maxLength: 40 },
        extension: { type: "string", maxLength: 10 },
        order: { type: "string", enum: ORDERS },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async (params) => {
      const query = textParam(params.query, 200);
      if (!query) throw new ZlibError("invalid-input", "query must be 1 to 200 characters");
      const language = params.language === undefined ? undefined : textParam(params.language, 40)?.toLowerCase();
      const extension = params.extension === undefined ? undefined : textParam(params.extension, 10)?.toUpperCase();
      const order =
        typeof params.order === "string" && (ORDERS as readonly string[]).includes(params.order)
          ? (params.order as SearchOrder)
          : "bestmatch";
      const filters: SearchFilters = {
        query,
        order,
        ...(language ? { language } : {}),
        ...(extension ? { extension } : {}),
      };
      const result = await client.search(filters, 1);
      const limit = searchLimit(params.limit);
      return {
        query,
        hasNextPage: result.hasNext,
        results: result.books.slice(0, limit).map((book) => ({
          title: book.title,
          author: book.author,
          year: book.year,
          publisher: book.publisher,
          language: book.language,
          extension: book.extension,
          filesize: book.filesize,
          rating: book.rating,
          isbn: book.isbn,
          href: book.href,
          download: book.download,
          zlibId: book.id,
        })),
      };
    },
  });
  tools.register({
    name: "download_book",
    label: localized("toolDownloadLabel"),
    contexts: ["global"],
    approval: "required",
    description:
      "Download one Z-Library result returned by the Z-Library search tool and add it to the reader’s library. Give its download token (/dl/…) and title; the file is streamed into the library, deduplicated by content hash, and filled with catalogue details where the file lacks them. Downloading uses the account’s daily limit.",
    parameters: {
      type: "object",
      properties: {
        download: { type: "string", minLength: 4, maxLength: 80 },
        title: { type: "string", minLength: 1, maxLength: 500 },
        extension: { type: "string", maxLength: 10 },
        href: { type: "string", maxLength: 1000 },
        isbn: { type: "string", maxLength: 32 },
      },
      required: ["download", "title"],
      additionalProperties: false,
    },
    execute: async (params) => {
      const download = textParam(params.download, 80);
      const title = textParam(params.title, 500);
      if (!download || !/^\/dl\/[A-Za-z0-9]+$/.test(download))
        throw new ZlibError("invalid-input", "download must be a /dl/{token} path");
      if (!title) throw new ZlibError("invalid-input", "title must be 1 to 500 characters");
      const extension = textParam(params.extension, 10)?.toLowerCase() ?? "";
      const href = textParam(params.href, 1000) ?? "";
      const isbn = textParam(params.isbn, 32) ?? "";
      const book: ZlibBook = {
        id: "",
        isbn,
        href,
        download,
        publisher: "",
        language: "",
        year: "",
        extension,
        filesize: "",
        rating: "",
        quality: "",
        title,
        author: "",
        note: "",
        coverUrl: null,
      };
      const outcome = await client.download(book);
      return {
        status: outcome.status,
        bookId: outcome.book.id,
        title: outcome.book.title,
        warnings: outcome.warnings,
      };
    },
  });
}
