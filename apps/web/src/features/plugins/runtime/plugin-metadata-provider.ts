import { AppError, checkedMetadataFields, type MetadataFields } from "@read-aware/core";
import type { PluginMetadataField, PluginMetadataProvider } from "@read-aware/plugin-types";
import type { DomainActor } from "../../../platform/domain-actor";
import { contributionKey } from "../lib/plugin-types";
import { registerMetadataProviderContribution } from "../state/plugin-store";
import { consumePluginResult } from "./plugin-result";
import { createLogger } from "../../../platform/logger";

const log = createLogger("plugins");

const FIELD_TYPES: ReadonlySet<PluginMetadataField["type"]> = new Set([
  "text",
  "number",
  "rating",
  "url",
  "date",
  "list",
]);
const MAX_FIELDS = 32;
/** A provider's cover image larger than this is refused before it crosses IPC (mirrors the native cap). */
export const MAX_PROVIDED_COVER_BYTES = 10 * 1024 * 1024;

function normalizeFields(pluginId: string, fields: unknown): RegisteredFields {
  if (fields === undefined) return [];
  if (!Array.isArray(fields) || fields.length > MAX_FIELDS)
    throw new AppError("plugin/invalid-argument", `metadata provider fields must be a list of at most ${MAX_FIELDS}`);
  const seen = new Set<string>();
  return fields.map((field: Partial<PluginMetadataField>) => {
    if (typeof field?.key !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(field.key) || seen.has(field.key))
      throw new AppError(
        "plugin/invalid-argument",
        "metadata provider field keys must be unique and 1-64 of A-Za-z0-9_-",
      );
    seen.add(field.key);
    if (!field.type || !FIELD_TYPES.has(field.type))
      throw new AppError("plugin/invalid-argument", `metadata provider field ${field.key} has no valid type`);
    if (field.label === undefined || (typeof field.label !== "string" && typeof field.label?.default !== "string"))
      throw new AppError("plugin/invalid-argument", `metadata provider field ${field.key} has no label`);
    if (field.max !== undefined && !(typeof field.max === "number" && field.max > 0 && Number.isFinite(field.max)))
      throw new AppError("plugin/invalid-argument", `metadata provider field ${field.key} has an invalid max`);
    return { key: `${pluginId}.${field.key}`, label: field.label, type: field.type, max: field.max };
  });
}
type RegisteredFields = Array<{
  key: string;
  label: PluginMetadataField["label"];
  type: PluginMetadataField["type"];
  max?: number;
}>;

/** A provider's cover answer as bytes the host can hand over, or null for none. */
export function coverBytes(value: unknown): Uint8Array | null {
  if (value === null) return null;
  const bytes = value && typeof value === "object" ? (value as { bytes?: unknown }).bytes : undefined;
  const view = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : undefined;
  if (!view) throw new AppError("plugin/service-result-invalid", "A cover lookup must resolve to { bytes } or null");
  if (view.byteLength === 0 || view.byteLength > MAX_PROVIDED_COVER_BYTES)
    throw new AppError("plugin/service-result-invalid", `A cover must be 1 byte to ${MAX_PROVIDED_COVER_BYTES} bytes`);
  return view;
}

/** A signal cannot cross into the sandbox: the host stops waiting instead. */
function raceAbandon<T>(pending: Promise<T>, signal: AbortSignal, what: string): Promise<T> {
  const abandoned = new Promise<never>((_, reject) => {
    const stop = () => reject(signal.reason ?? new AppError("plugin/service-timeout", "Lookup abandoned"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  // Settling after the host stopped waiting is no longer anyone's result.
  pending.catch((error: unknown) => log.debug(`${what} failed`, error));
  return Promise.race([pending, abandoned]);
}

/**
 * One book-information source per plugin. Its lookups cross the sandbox like
 * every plugin callback; what comes back is checked against the plugin's own
 * namespace before the host records it.
 */
export function registerPluginMetadataProvider(
  pluginId: string,
  provider: PluginMetadataProvider,
  signal: AbortSignal,
  /** The plugin's book grant: throws for a book outside it. */
  assertBook: (bookId: string) => void,
  source?: DomainActor,
) {
  if (!provider || typeof provider.lookup !== "function")
    throw new AppError("plugin/invalid-argument", "metadataProviders.register requires a lookup function");
  if (provider.lookupCover !== undefined && typeof provider.lookupCover !== "function")
    throw new AppError("plugin/invalid-argument", "metadataProviders.register: lookupCover must be a function");
  if (typeof provider.name !== "string" && typeof provider.name?.default !== "string")
    throw new AppError("plugin/invalid-argument", "metadataProviders.register requires a name");
  const fields = normalizeFields(pluginId, provider.fields);
  let registration: ReturnType<typeof registerMetadataProviderContribution> | undefined;
  const check = () => {
    if (signal.aborted || !registration?.isCurrent())
      throw new AppError("plugin/service-unavailable", "The metadata provider has retired");
  };
  registration = registerMetadataProviderContribution(
    {
      key: contributionKey(pluginId, "metadata"),
      pluginId,
      name: provider.name,
      fields,
      automatic: provider.automatic === true,
      covers: (bookId) => {
        try {
          assertBook(bookId);
          return true;
        } catch {
          // Outside the grant is a plain answer here, not a failure.
          return false;
        }
      },
      lookup: async (book, lookupSignal) => {
        check();
        // A book-scoped plugin is told about its own book only.
        assertBook(book.id);
        const pending = consumePluginResult(provider.lookup(book), (value) => {
          check();
          if (!value || typeof value !== "object" || Array.isArray(value))
            throw new AppError("plugin/service-result-invalid", "A metadata lookup must resolve to a fields object");
          return checkedMetadataFields(value as Record<string, unknown>, {
            allowNull: false,
            namespace: pluginId,
          }) as MetadataFields;
        });
        return raceAbandon(pending, lookupSignal, `metadata lookup from ${pluginId}`);
      },
      ...(provider.lookupCover
        ? {
            lookupCover: async (
              book: Parameters<NonNullable<PluginMetadataProvider["lookupCover"]>>[0],
              lookupSignal: AbortSignal,
            ) => {
              check();
              assertBook(book.id);
              const pending = consumePluginResult(provider.lookupCover!(book), (value) => {
                check();
                return coverBytes(value);
              });
              return raceAbandon(pending, lookupSignal, `cover lookup from ${pluginId}`);
            },
          }
        : {}),
    },
    source,
  );
  return registration;
}
