/**
 * The `sync:transport` session over a WebDAV folder — pure carrier logic.
 * Everything that crosses here is ciphertext the host sealed; this module's
 * whole responsibility is the remote layout (see layout.ts) and the contract
 * semantics the host's feed adapter depends on:
 *
 *  - batches per device are dense and immutable (create-only PUT; a retry
 *    after a lost ack becomes the NEXT index once the listing is re-read,
 *    which duplicates events — harmless, merge is idempotent by event id);
 *  - a listed batch that cannot be read whole (404, or bytes that are not yet
 *    a complete JSON document) is reported as unreadable, never as empty: the
 *    host retries it and alone decides when it has been abandoned;
 *  - `putMetaIfAbsent` is first-writer-wins. Two devices setting up one empty
 *    folder must end with one key between them, and not every server honours a
 *    create-only PUT, so the object is moved into place too, onto a free path
 *    only (specs/sync/transport-keys.qnt);
 *  - every object in the blobs tree is replaced only whole: it is written to
 *    a path no other write uses (staging/, see layout.ts) and then moved onto
 *    its place. A PUT that dies half-way on a server that keeps what arrived
 *    tears only that staged copy — never a part or a main object another
 *    upload of the same key (the same font imported on two devices) already
 *    wrote, which a later commit would then publish torn. Whole copies of a
 *    key are interchangeable: each part is sealed alone, under its key,
 *    index and count. A server without MOVE gets the plain PUT;
 *  - `commitBlob` refuses to write the descriptor while any part is missing,
 *    so a torn upload can never look complete.
 */
import type { PluginSyncBatchListing, PluginSyncTransportSession, SealedEventWire } from "@read-aware/plugin-types";
import type { WebdavClient } from "./client";
import {
  batchFile,
  blobMainPath,
  blobPartPath,
  blobPartsDir,
  deviceDir,
  EVENTS_DIR,
  metaPath,
  parseBatchName,
  parsePartName,
  STAGING_DIR,
  stagedPath,
} from "./layout";

/** Sealed-envelope shape check — a foreign file in the events tree (or a
 *  torn write on a sloppy server) must not poison the pull pipeline. */
function isSealedEvent(value: unknown): value is SealedEventWire {
  if (typeof value !== "object" || value === null) return false;
  const event = value as Record<string, unknown>;
  const hlc = event.hlc as Record<string, unknown> | null | undefined;
  return (
    typeof event.id === "string" &&
    typeof event.nonce === "string" &&
    typeof event.ciphertext === "string" &&
    typeof hlc === "object" &&
    hlc !== null &&
    typeof hlc.wallMs === "number" &&
    typeof hlc.counter === "number" &&
    typeof hlc.deviceId === "string"
  );
}

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

export function createWebdavTransportSession(options: {
  client: WebdavClient;
  endpointId: string;
}): PluginSyncTransportSession {
  const { client, endpointId } = options;
  /** Names this session's staged writes apart from every other session's. */
  const session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  let writes = 0;
  /** Null until the server has answered a MOVE. */
  let moves: boolean | null = null;

  /** Put `bytes` at `path` in one step (see the module comment); with
   *  `ifNoneMatch`, only where nothing stands yet. */
  async function publish(
    path: string[],
    bytes: Uint8Array,
    opts: { ifNoneMatch?: boolean } = {},
  ): Promise<"stored" | "exists"> {
    if (moves !== false) {
      writes += 1;
      const staged = stagedPath(session, writes);
      await client.ensureCollections([STAGING_DIR]);
      await client.put(staged, bytes);
      await client.ensureCollections(path.slice(0, -1));
      const outcome = await client.move(staged, path, opts);
      moves = outcome !== "unsupported";
      if (outcome === "moved") return "stored";
      await client.remove(staged);
      if (outcome === "exists") return "exists";
    }
    await client.ensureCollections(path.slice(0, -1));
    return client.put(path, bytes, opts);
  }

  return {
    endpointId,
    close: () => client.close(),

    probe: () => client.probe(),

    getMeta: (name) => client.get(metaPath(name)),

    async putMetaIfAbsent(name, bytes) {
      const path = metaPath(name);
      if ((await publish(path, bytes, { ifNoneMatch: true })) === "exists") return "exists";
      // A server without MOVE that also ignores If-None-Match overwrites
      // instead of refusing; the read-back tells whether OUR bytes are what
      // stands. (Equal bytes from a lost race are indistinguishable, and
      // interchangeable.)
      const stored = await client.get(path);
      return stored && bytesEqual(stored, bytes) ? "stored" : "exists";
    },

    async listEventBatches(): Promise<PluginSyncBatchListing> {
      const devices = await client.listChildren([EVENTS_DIR]);
      if (!devices) return [];
      const listing: PluginSyncBatchListing = [];
      for (const device of devices) {
        if (!device.collection) continue;
        const files = (await client.listChildren(deviceDir(device.name))) ?? [];
        let count = 0;
        for (const file of files) {
          const index = parseBatchName(file.name);
          // Dense contract: count = highest index + 1. A hole (a batch file
          // someone deleted by hand) reads as unreadable downstream rather
          // than hiding everything after it.
          if (index !== null && index + 1 > count) count = index + 1;
        }
        if (count > 0) listing.push({ deviceId: device.name, count });
      }
      return listing;
    },

    async getEventBatch(deviceId, index): Promise<SealedEventWire[] | null> {
      // Absent although listed: the server's reads lag its listing (caches,
      // eventually consistent backends), or the file was deleted by hand.
      const bytes = await client.get(batchFile(deviceId, index));
      if (!bytes) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        // Not a complete document: an upload still in flight on a server
        // whose PUT is not atomic, or a torn write from a device that died
        // mid-PUT. Only time tells them apart, so the host retries it; a
        // device that died never got its ack, and its events return in its
        // NEXT batch once it is back.
        return null;
      }
      // A whole document: anything in it that is not a sealed envelope is
      // foreign and dropped rather than allowed to poison the pull pipeline.
      return Array.isArray(parsed) ? parsed.filter(isSealedEvent) : [];
    },

    async putEventBatch(deviceId, index, events) {
      await client.ensureCollections(deviceDir(deviceId));
      const body = new TextEncoder().encode(JSON.stringify(events));
      const outcome = await client.put(batchFile(deviceId, index), body, {
        ifNoneMatch: true,
      });
      if (outcome === "exists") {
        // Stale bookkeeping (a lost ack): fail the push; the caller re-reads
        // the listing and lands on the next free index.
        throw new Error(`webdav: batch ${index} already exists for device ${deviceId} — stale push index`);
      }
    },

    async putBlob(key, bytes) {
      await publish(blobMainPath(key), bytes);
    },

    getBlob: (key) => client.get(blobMainPath(key)),

    async putBlobPart(key, index, _parts, bytes) {
      await publish(blobPartPath(key, index), bytes);
    },

    async commitBlob(key, parts) {
      const files = (await client.listChildren(blobPartsDir(key))) ?? [];
      const present = new Set<number>();
      for (const file of files) {
        const index = parsePartName(file.name);
        if (index !== null) present.add(index);
      }
      for (let index = 0; index < parts; index += 1) {
        if (!present.has(index)) {
          throw new Error(`webdav: blob "${key}" is missing part ${index} of ${parts}`);
        }
      }
      // Leftovers from an earlier attempt with a different chunking must not
      // linger next to the committed set (best effort — a survivor is dead
      // weight, not corruption: reads are descriptor-driven).
      for (const index of present) {
        if (index >= parts) await client.remove(blobPartPath(key, index));
      }
      // The 5-byte v2 descriptor the engine reads back via getBlob:
      // [version=2][partCount u32 big-endian] (sync-envelope wire format).
      const descriptor = new Uint8Array(5);
      descriptor[0] = 2;
      new DataView(descriptor.buffer).setUint32(1, parts, false);
      await publish(blobMainPath(key), descriptor);
    },

    async getBlobPart(key, index) {
      const bytes = await client.get(blobPartPath(key, index));
      if (!bytes) {
        throw new Error(`webdav: blob "${key}" has no part ${index} on the server`);
      }
      return bytes;
    },
  };
}
