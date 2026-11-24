/**
 * The metadata providers plugins register, as host consumers that may not
 * depend on the plugins feature (the agent's ports) reach them. The plugins
 * feature provides the directory while it runs; without it there are none.
 */
import { AppError } from "@read-aware/core";
export type MetadataProviderSummary = {
  providerId: string;
  name: string;
  /** Declared extension field keys (`<providerId>.<key>`). */
  fields: string[];
  automatic: boolean;
};

export type MetadataProviderDirectory = {
  list(): MetadataProviderSummary[];
  /** Look a book up and record what it found; resolves to the number of fields found. */
  lookUp(providerId: string, bookId: string, signal?: AbortSignal): Promise<number>;
};

const NONE: MetadataProviderDirectory = {
  list: () => [],
  lookUp: async (providerId) => {
    throw new AppError("plugin/service-unavailable", `No active metadata provider ${providerId}`);
  },
};

let current: MetadataProviderDirectory = NONE;

/** The plugins feature installs its directory; the returned function removes it. */
export function provideMetadataProviders(directory: MetadataProviderDirectory): () => void {
  current = directory;
  return () => {
    if (current === directory) current = NONE;
  };
}

export function metadataProviders(): MetadataProviderDirectory {
  return current;
}
