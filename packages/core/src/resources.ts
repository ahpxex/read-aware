import type { OperationCondition } from "./operation-availability";
import externalFormats from "./resource-external-formats.json";
/** Document/media extensions accepted for a host-confirmed OS handoff. Not format validation. */
export const RESOURCE_EXTERNAL_EXTENSIONS: readonly string[] = Object.freeze(externalFormats);
/** Opaque, activation/thread-local reference. Never a path or native storage key. */
export type ResourceRef = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  state: "writing" | "ready";
  expiresAt: number;
  source: "picked" | "created" | "book" | "cover" | "image" | "context" | "asset";
};
export type ResourcePickOptions = { multiple?: boolean; extensions?: string[] };
/** User-selected live directory grant. Paths below it are relative, never ambient filesystem paths. */
export type ResourceDirectoryRef = { id: string; name: string; expiresAt: number };
export type ResourceDirectoryQuery = { relativePath?: string; cursor?: string; limit?: number };
export type ResourceDirectoryPage = {
  entries: {
    name: string;
    relativePath: string;
    kind: "file" | "directory";
    size: number | null;
    /** Resources 1.8: when it was last written, in milliseconds since 1970, where the file system tells. */
    modifiedAt: number | null;
  }[];
  nextCursor: string | null;
  omittedCount: number;
};
export type ResourceCreateOptions = { name: string; mimeType?: string };
export type ResourceChunk = { data: ArrayBuffer; nextOffset: number; eof: boolean };
export type ResourceImageReceipt = { copied: true; width: number; height: number };
export type ResourceOperationQuery =
  /** Resources 1.7: whether this device can offer a directory grant now (platform, grant capacity). */
  | { operation: "resources.pickDirectory" }
  | { operation: "resources.save"; resourceId: string; filename?: string }
  | { operation: "resources.openAssociated"; resourceId: string };
export type ResourcePort = {
  /** Owner-local check; never reads bytes, opens a dialog or dispatches an export. */
  conditions(query: ResourceOperationQuery, signal?: AbortSignal): Promise<OperationCondition[]>;
  /** Four grants per owner, one hour lifetime. Cancellation returns no grant. */
  pickDirectory(signal?: AbortSignal): Promise<{ cancelled: boolean; directory: ResourceDirectoryRef | null }>;
  /** Direct children only; 1..100 entries/page. Changed listings invalidate cursors. Symlinks/special files are omitted. */
  listDirectory(id: string, query?: ResourceDirectoryQuery, signal?: AbortSignal): Promise<ResourceDirectoryPage>;
  /** Copies the current regular file into a sealed ResourceRef. Listing does not freeze its contents. */
  openDirectoryFile(id: string, relativePath: string, signal?: AbortSignal): Promise<ResourceRef>;
  /** Revokes browsing; existing copied file references live independently. */
  releaseDirectory(id: string): Promise<void>;
  pick(options?: ResourcePickOptions, signal?: AbortSignal): Promise<{ cancelled: boolean; resources: ResourceRef[] }>;
  /** Returns null for a book with no locally available original file. Never fetches it remotely. */
  openBook(bookId: string, signal?: AbortSignal): Promise<ResourceRef | null>;
  /** Local cover snapshot; null means not locally available. Does not generate or download covers. */
  openCover(bookId: string, signal?: AbortSignal): Promise<ResourceRef | null>;
  create(options: ResourceCreateOptions, signal?: AbortSignal): Promise<ResourceRef>;
  stat(id: string, signal?: AbortSignal): Promise<ResourceRef>;
  read(id: string, offset: number, length: number, signal?: AbortSignal): Promise<ResourceChunk>;
  append(id: string, offset: number, data: Uint8Array | ArrayBuffer, signal?: AbortSignal): Promise<ResourceRef>;
  commit(id: string, signal?: AbortSignal): Promise<ResourceRef>;
  save(id: string, filename?: string, signal?: AbortSignal): Promise<{ saved: boolean }>;
  /** Host confirmation, then a temporary copy opened by the system association.
   * opened means OS dispatch, not rendering. No edit-back; context bundles are excluded. */
  openAssociated(id: string, signal?: AbortSignal): Promise<{ opened: boolean }>;
  /** Decode a sealed image in the host and replace the image clipboard. No bytes enter the model. */
  copyImage(id: string, signal?: AbortSignal): Promise<ResourceImageReceipt>;
  /** Aborts an unfinished writer or releases a sealed reference. Both are idempotent. */
  release(id: string): Promise<void>;
};
export const RESOURCE_MAX_CHUNK = 1024 * 1024;
export const RESOURCE_MAX_SIZE = 1024 * 1024 * 1024;
export const RESOURCE_LIFETIME_MS = 60 * 60 * 1000;
