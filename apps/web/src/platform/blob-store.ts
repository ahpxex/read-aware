/**
 * Raw-IPC wrappers for the desktop blob store (book files + derivatives).
 *
 * Bytes cross the Tauri bridge as BINARY bodies, never JSON: a serde
 * `Vec<u8>` would serialize a whole book into a JSON array of numbers, and
 * stringifying/parsing tens of millions of array elements froze the webview
 * main thread every time a large book was opened. `get_blob` returns a raw
 * `tauri::ipc::Response` (an `ArrayBuffer` here); `put_blob` sends the payload
 * as the raw request body with the key (and optional MIME type) riding in
 * headers.
 *
 * Storage side (see src-tauri/storage.rs): bytes land as files under
 * `<app_data>/blobs/`, registered in the SQLite `blob_objects` table with
 * their sha256 — which `put_blob` returns, so import paths can stamp
 * `book.imported.sourceSha256` without hashing twice.
 *
 * MOBILE (Android/iOS) takes a staged, chunked path instead — the twin of
 * `readPickedBookBytes` in pick-book-files.ts: Android's WebView never
 * exposes raw POST bodies (a `put_blob` upload would fall back to a JSON
 * number array — parsing a whole book that way stalls the import for
 * minutes), and IPC responses are injected via `evaluateJavascript`, which
 * chokes on one multi-megabyte `get_blob` ArrayBuffer. Downloads pull 256 KiB
 * raw-response chunks; uploads push base64 chunks (one JSON string parses
 * orders of magnitude faster than the number-array fallback).
 *
 * Desktop-only — browser dev builds keep their IndexedDB paths in
 * `library-db.ts` and never call these.
 */
import { invoke } from "./ipc";
import { runDomainWrite, type RunDomainWrite } from "./domain-write-gate";
import { isMobileOS } from "./environment";
import { createLogger } from "./logger";

const log = createLogger("blob-store");

/** Must match `BLOB_KEY_HEADER` / `BLOB_MIME_HEADER` in storage.rs. */
const BLOB_KEY_HEADER = "x-blob-key";
const BLOB_MIME_HEADER = "x-blob-mime";

/** Chunk size for staged mobile transfers (matches BOOK_READ_CHUNK_BYTES). */
const BLOB_CHUNK_BYTES = 256 * 1024;

/**
 * Desktop uploads above this stream as raw chunks instead of one body: a
 * single ~80MB `put_blob` body saturates the WKWebView main thread for
 * seconds (~10MB/s through the IPC scheme handler), while 4MB slices cost
 * ~0.4s each with the event loop breathing between awaits.
 */
const DESKTOP_ONESHOT_MAX_BYTES = 8 * 1024 * 1024;
const DESKTOP_RAW_CHUNK_BYTES = 4 * 1024 * 1024;

/** What the Rust side recorded about the stored payload. */
export type BlobPutResult = { sha256: string; byteSize: number };
type BlobInfo = { byteSize: number; mimeType: string | null; sha256: string | null };

/** Blob-compatible random-access source backed by a managed desktop file. */
export interface DesktopBlobFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice(start?: number, end?: number, contentType?: string): DesktopBlobFile;
}

/** `Blob.slice` index semantics: negative counts from the end, clamped to the file. */
function sliceIndex(value: number | undefined, size: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (Number.isNaN(value)) return 0;
  const integer = Number.isFinite(value) ? Math.trunc(value) : value < 0 ? -size : size;
  return integer < 0 ? Math.max(size + integer, 0) : Math.min(integer, size);
}

class ManagedBlobSlice implements DesktopBlobFile {
  readonly size: number;

  constructor(
    private readonly key: string,
    readonly name: string,
    readonly type: string,
    private readonly offset: number,
    size: number,
  ) {
    this.size = size;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.size === 0) return new ArrayBuffer(0);
    const buffer = await invoke<ArrayBuffer>("get_blob_range", {
      key: this.key,
      offset: this.offset,
      length: this.size,
    });
    if (buffer.byteLength !== this.size) {
      throw new Error(`Managed book file became unavailable while reading ${this.offset}-${this.offset + this.size}.`);
    }
    return buffer;
  }

  slice(start?: number, end?: number, contentType = ""): DesktopBlobFile {
    const relativeStart = sliceIndex(start, this.size, 0);
    const relativeEnd = sliceIndex(end, this.size, this.size);
    return new ManagedBlobSlice(
      this.key,
      this.name,
      contentType.toLowerCase(),
      this.offset + relativeStart,
      Math.max(relativeEnd - relativeStart, 0),
    );
  }
}

async function getBlobChunked(key: string): Promise<Uint8Array | null> {
  const total = await invoke<number>("blob_read_open", { key });
  if (total === 0) return null;
  try {
    const bytes = new Uint8Array(total);
    for (let offset = 0; offset < total; offset += BLOB_CHUNK_BYTES) {
      const chunk = await invoke<ArrayBuffer>("blob_read_chunk", {
        key,
        offset,
        length: BLOB_CHUNK_BYTES,
      });
      bytes.set(new Uint8Array(chunk), offset);
    }
    return bytes;
  } finally {
    // Failed cleanup leaks a native read session — worth a trace, never a throw.
    void invoke("blob_read_close", { key }).catch((error: unknown) => {
      log.warn("blob_read_close failed; native read session may leak", error);
    });
  }
}

/** btoa over a byte range, strided so the argument list stays small. */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const STRIDE = 0x8000;
  for (let i = 0; i < bytes.length; i += STRIDE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STRIDE));
  }
  return btoa(binary);
}

async function putBlobChunked(key: string, data: Uint8Array, mimeType?: string): Promise<BlobPutResult> {
  await invoke("blob_write_open", { key });
  try {
    for (let offset = 0; offset < data.length; offset += BLOB_CHUNK_BYTES) {
      await invoke("blob_write_chunk", {
        key,
        chunkBase64: toBase64(data.subarray(offset, offset + BLOB_CHUNK_BYTES)),
      });
    }
    return await invoke<BlobPutResult>("blob_write_commit", {
      key,
      mimeType: mimeType ?? null,
    });
  } catch (error) {
    // Keep the write receipt through cleanup; preserve the original failure.
    await invoke("blob_write_abort", { key }).catch((abortError: unknown) => {
      log.warn("blob_write_abort failed; native write session may leak", abortError);
    });
    throw error;
  }
}

/**
 * Fetch a blob's bytes. An empty body means "no such key" (see the Rust
 * command: a raw response cannot express `Option`, and no real blob here is
 * zero-length), so zero bytes maps back to `null`.
 */
export async function getDesktopBlob(key: string): Promise<Uint8Array | null> {
  if (isMobileOS()) return getBlobChunked(key);
  const buffer = await invoke<ArrayBuffer>("get_blob", { key });
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

/**
 * Open a managed blob as a lazy, Blob-compatible file. Only requested slices
 * cross IPC, which lets PDF.js render from its native range transport without
 * first allocating another full copy of a large PDF inside WKWebView.
 */
export async function openDesktopBlobFile(
  key: string,
  name: string,
  fallbackType = "",
): Promise<DesktopBlobFile | null> {
  const info = await invoke<BlobInfo | null>("get_blob_info", { key });
  if (!info || info.byteSize <= 0) return null;
  return new ManagedBlobSlice(key, name, info.mimeType || fallbackType, 0, info.byteSize);
}

/** Remove a blob (bytes + registry row). Missing keys are a no-op. */
export async function deleteDesktopBlob(key: string): Promise<void> {
  await runDomainWrite(() => invoke("delete_blob", { key }));
}

/** Metadata for a locally-present blob (null while manifest-only or absent). */
export function getDesktopBlobInfo(key: string): Promise<BlobInfo | null> {
  return invoke<BlobInfo | null>("get_blob_info", { key });
}

/** Desktop staged upload: raw binary slices through the write session. */
async function putBlobChunkedRaw(key: string, data: Uint8Array, mimeType?: string): Promise<BlobPutResult> {
  await invoke("blob_write_open", { key });
  try {
    for (let offset = 0; offset < data.length; offset += DESKTOP_RAW_CHUNK_BYTES) {
      await invoke("blob_write_chunk_raw", data.subarray(offset, offset + DESKTOP_RAW_CHUNK_BYTES), {
        headers: { [BLOB_KEY_HEADER]: key },
      });
    }
    return await invoke<BlobPutResult>("blob_write_commit", {
      key,
      mimeType: mimeType ?? null,
    });
  } catch (error) {
    // Keep the write receipt through cleanup; preserve the original failure.
    await invoke("blob_write_abort", { key }).catch((abortError: unknown) => {
      log.warn("blob_write_abort failed; native write session may leak", abortError);
    });
    throw error;
  }
}

/**
 * A resumable download over the native staging (storage/blob_downloads.rs)
 * — for the sync engine's chunked download, which opens one part at a time
 * and must neither assemble a large book in memory nor start it over after a
 * failure part-way. Each part crosses in slices (raw bodies on desktop, base64
 * on mobile, like the uploads above) and is then sealed, which is what a later
 * attempt resumes from. `nextPart` is where an earlier attempt left off.
 * Commit lands through `register_blob_inner` as bytes the relay holds; the
 * staging itself lives outside the library.
 */
/** What this device had heard of the relay's copies before it asked for one;
 *  a download's commit is compared with it. */
export type DesktopBlobDownloadBasis = {
  account: string | null;
  deletions: string | null;
};

export const desktopBlobDownloadBasis = (): Promise<DesktopBlobDownloadBasis> =>
  invoke<DesktopBlobDownloadBasis>("blob_download_basis");

export type DesktopBlobDownload = {
  readonly nextPart: number;
  appendPart(index: number, bytes: Uint8Array): Promise<void>;
  /** Null, and nothing stored, when the bytes are no longer missing here. */
  commit(mimeType?: string): Promise<BlobPutResult | null>;
};

/** Must match `BLOB_DOWNLOAD_TOKEN_HEADER` in commands/blobs.rs. */
const BLOB_DOWNLOAD_TOKEN_HEADER = "x-blob-download-token";

/** `version` names the version of the blob the parts come from (the relay's
 *  upload id); staged parts of another version are never resumed. */
export async function openDesktopBlobDownload(
  key: string,
  partCount: number,
  version: string | null,
  basis: DesktopBlobDownloadBasis,
): Promise<DesktopBlobDownload> {
  // Opening may take over the staging of an earlier attempt; it touches no
  // library state, but it is admitted like the writes it leads to.
  const { token, nextPart } = await runDomainWrite(() =>
    invoke<{ token: string; nextPart: number }>("blob_download_open", { key, partCount, version }),
  );
  const mobile = isMobileOS();
  return {
    nextPart,
    async appendPart(index, bytes) {
      if (mobile) {
        for (let offset = 0; offset < bytes.length; offset += BLOB_CHUNK_BYTES) {
          await invoke("blob_download_append", {
            key,
            token,
            chunkBase64: toBase64(bytes.subarray(offset, offset + BLOB_CHUNK_BYTES)),
          });
        }
      } else {
        for (let offset = 0; offset < bytes.length; offset += DESKTOP_RAW_CHUNK_BYTES) {
          await invoke("blob_download_append_raw", bytes.subarray(offset, offset + DESKTOP_RAW_CHUNK_BYTES), {
            headers: { [BLOB_KEY_HEADER]: key, [BLOB_DOWNLOAD_TOKEN_HEADER]: token },
          });
        }
      }
      await invoke("blob_download_seal_part", { key, token, index });
    },
    commit(mimeType) {
      return runDomainWrite(() =>
        invoke<BlobPutResult | null>("blob_download_commit", { key, token, mimeType: mimeType ?? null, basis }),
      );
    },
  };
}

/**
 * `length` bytes of a managed blob from `offset`. Desktop takes one raw
 * response; mobile assembles it from small slices, since a multi-megabyte
 * response chokes `evaluateJavascript` there. The sync engine uploads one
 * part at a time through this, so a book never has to sit whole in memory.
 * With `sha256`, bytes of that content only: the native side checks it in the
 * same step as the read, and a blob that holds another content by then gives
 * none (or, in slices, fewer than asked for).
 */
export async function readDesktopBlobRange(
  key: string,
  offset: number,
  length: number,
  sha256: string | null,
): Promise<Uint8Array> {
  if (!isMobileOS()) {
    return new Uint8Array(await invoke<ArrayBuffer>("get_blob_range", { key, offset, length, sha256 }));
  }
  const bytes = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const slice = new Uint8Array(
      await invoke<ArrayBuffer>("get_blob_range", {
        key,
        offset: offset + filled,
        length: Math.min(BLOB_CHUNK_BYTES, length - filled),
        sha256,
      }),
    );
    // A short slice means the file ended (or went away) under us.
    if (slice.length === 0) break;
    bytes.set(slice, filled);
    filled += slice.length;
  }
  return filled === length ? bytes : bytes.subarray(0, filled);
}

/** Store a blob's bytes under `key`, transferred as a raw binary body. */
export async function putDesktopBlob(
  key: string,
  data: Uint8Array,
  mimeType?: string,
  run: RunDomainWrite = runDomainWrite,
): Promise<BlobPutResult> {
  return run(() => {
    if (isMobileOS()) return putBlobChunked(key, data, mimeType);
    if (data.length > DESKTOP_ONESHOT_MAX_BYTES) return putBlobChunkedRaw(key, data, mimeType);
    return invoke<BlobPutResult>("put_blob", data, {
      headers: {
        [BLOB_KEY_HEADER]: key,
        ...(mimeType ? { [BLOB_MIME_HEADER]: mimeType } : {}),
      },
    });
  });
}
