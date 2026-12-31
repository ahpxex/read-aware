/**
 * Looking a book up with a plugin's metadata provider and recording what it
 * found as that provider's values (docs/features/book-metadata.md).
 *
 * On request (book details, the agent) any provider runs; providers that
 * declare `automatic` also run for every book imported while they are
 * active. Lookups go one at a time: they are network calls on the user's
 * behalf, and a folder import must not fan out into hundreds at once.
 */
import { AppError, resolvedMetadataValue, type MetadataIdentifier, type EventOrigin } from "@read-aware/core";
import type { PluginMetadataBook } from "@read-aware/plugin-types";
import { userDomain } from "@/domain";
import { recordProvidedMetadata } from "@/domain/library-metadata";
import { recordProvidedCover } from "@/domain/library-covers";
import { emitAppEvent } from "@/platform/app-events";
import { onDomainEventBroadcast } from "@/platform/domain-events";
import { createLogger } from "@/platform/logger";
import { listMetadataProviders } from "../state/contributions";
import { provideMetadataProviders } from "@/domain/metadata-providers";
import { contributionText } from "@/i18n/plugin-text";

const log = createLogger("plugins");

/** A lookup is a network call; one that does not answer in this long has failed. */
const LOOKUP_TIMEOUT_MS = 60_000;

let queue: Promise<unknown> = Promise.resolve();

/** What the host tells a provider: the book's identity as its sources resolve it. */
export async function metadataLookupInput(bookId: string): Promise<PluginMetadataBook> {
  const library = userDomain.library.queries;
  const [book, record] = await Promise.all([library.books.get(bookId), library.books.getMetadata(bookId)]);
  if (!book || !record) throw new AppError("library/book-not-found", `No book ${bookId}`);
  const authors = resolvedMetadataValue(record, "authors");
  const identifiers = (resolvedMetadataValue(record, "identifiers") as MetadataIdentifier[] | null | undefined) ?? [];
  const text = (key: "language" | "publisher" | "published" | "series") =>
    resolvedMetadataValue(record, key) ?? undefined;
  return {
    id: book.id,
    title: book.title,
    authors: Array.isArray(authors) && authors.length ? authors : book.author ? [book.author] : [],
    language: text("language"),
    publisher: text("publisher"),
    published: text("published"),
    series: text("series"),
    identifiers: identifiers.filter((identifier) => identifier.scheme !== "uuid"),
  };
}

/**
 * Look one book up with one provider and record the result, replacing that
 * provider's earlier values; a provider that finds covers is then asked for
 * one, in the same lookup. Resolves to how many fields (and covers) it found.
 */
export function lookUpBookMetadata(pluginId: string, bookId: string, signal?: AbortSignal): Promise<number> {
  const run = async () => {
    signal?.throwIfAborted();
    const provider = listMetadataProviders().find((entry) => entry.pluginId === pluginId);
    if (!provider) throw new AppError("plugin/service-unavailable", `No active metadata provider ${pluginId}`);
    const input = await metadataLookupInput(bookId);
    const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    // An abandoned lookup rejects here, so nothing it finds later is recorded.
    const fields = await provider.lookup(input, signal ? AbortSignal.any([signal, timeout]) : timeout);
    signal?.throwIfAborted();
    const origin = `plugin:${pluginId}` as EventOrigin;
    await recordProvidedMetadata(bookId, pluginId, fields, origin);
    let found = Object.keys(fields).length;
    try {
      if (provider.lookupCover) {
        const cover = await provider.lookupCover(input, signal ? AbortSignal.any([signal, timeout]) : timeout);
        signal?.throwIfAborted();
        if (cover && (await recordCover(bookId, pluginId, cover, origin))) found += 1;
        else if (!cover) await recordProvidedCover(bookId, pluginId, null, origin);
      }
    } finally {
      // The shelf repaints the book's row, where a provider's cover shows
      // when the book has none of its own (docs/features/book-metadata.md).
      emitAppEvent("book-changed", { bookId }, origin);
    }
    return found;
  };
  const result = queue.then(run, run);
  // The queue only orders lookups; each caller handles its own lookup's failure.
  queue = result.catch(() => undefined);
  return result;
}

/**
 * Keep a provider's cover. An image the host will not keep (a placeholder, an
 * ornament, SVG, bytes that are no image) means the provider found no usable
 * cover: its earlier one is cleared and the lookup itself still succeeds.
 */
async function recordCover(bookId: string, pluginId: string, cover: Uint8Array, origin: EventOrigin): Promise<boolean> {
  try {
    await recordProvidedCover(bookId, pluginId, cover, origin);
    return true;
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "library/invalid-cover") throw error;
    log.info(`${pluginId} found no usable cover for ${bookId}`, error);
    await recordProvidedCover(bookId, pluginId, null, origin);
    return false;
  }
}

/**
 * While the app runs: the providers are offered to host consumers outside
 * this feature (the agent), and newly imported books go to every automatic
 * provider whose plugin's grant reaches them; an import from a plugin goes too.
 */
export function startMetadataProviders(): () => void {
  const withdraw = provideMetadataProviders({
    list: () =>
      listMetadataProviders().map((provider) => ({
        providerId: provider.pluginId,
        name: contributionText(provider.name),
        fields: provider.fields.map((field) => field.key),
        automatic: provider.automatic,
      })),
    lookUp: lookUpBookMetadata,
  });
  const stopAutomatic = onDomainEventBroadcast((event) => {
    if (event.type !== "book.imported") return;
    const bookId = (event.payload as { bookId: string }).bookId;
    for (const provider of listMetadataProviders()) {
      if (!provider.automatic || !provider.covers(bookId)) continue;
      lookUpBookMetadata(provider.pluginId, bookId).catch((error: unknown) =>
        log.warn(`Automatic metadata lookup with ${provider.pluginId} failed`, error),
      );
    }
  });
  return () => {
    stopAutomatic();
    withdraw();
  };
}
