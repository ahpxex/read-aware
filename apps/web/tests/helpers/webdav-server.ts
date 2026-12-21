/**
 * A WebDAV server as a plugin reaches it from the desktop app: through the
 * Tauri HTTP plugin (`@tauri-apps/plugin-http`, the Rust HTTP client a
 * plugin's `network.fetch` goes through), whose IPC commands the native shell
 * answers here. Behind them sits the WebDAV plugin's own in-memory server
 * (`plugins/webdav-sync/tests/fake-webdav.ts`: GET, create-only PUT, DELETE,
 * MKCOL, PROPFIND), with the one thing a test about settings needs on top:
 * Basic authentication against the account the test set up.
 *
 * Everything above the HTTP plugin runs as in the app: the plugin's Worker,
 * its WebDAV client and transport, the host's network service, the sync
 * engine and the transport feed. A test changes what the server says —
 * another password, an outage, an unreachable host — and reads what landed.
 */
import type { SyncKeyMaterial } from "@read-aware/core";
import { createWebdavClient } from "../../../../plugins/webdav-sync/src/client";
import { createWebdavTransportSession } from "../../../../plugins/webdav-sync/src/transport";
import { fakeWebdavServer, type FakeWebdav } from "../../../../plugins/webdav-sync/tests/fake-webdav";
import { deriveMasterKey, makeKeyCheck, sealEvent, type KdfParams, type PlainEvent } from "@/platform/sync-envelope";
import type { NativeShell } from "./native-shell";

/**
 * Another device syncing through the same folder, with the plugin's own
 * transport session (straight to the server, signed in): it sets the folder's
 * passphrase and writes event batches, as that device's sync would.
 */
export type WebdavPeer = {
  /** The folder's master key, once this peer set the passphrase. */
  masterKey: Uint8Array | null;
  /** Sets the folder's passphrase, as the first device to connect does. */
  publishKeys(passphrase: string): Promise<Uint8Array>;
  /** Seals `events` and writes them as this device's next batch. */
  push(events: PlainEvent[]): Promise<void>;
};

export type WebdavServer = {
  /** What the server holds: decoded path → bytes, and its collections. */
  readonly files: FakeWebdav["files"];
  readonly collections: FakeWebdav["collections"];
  /** Every request that reached the server (authenticated or not), in order. */
  readonly requests: FakeWebdav["requests"];
  /** The account's password changes on the server: the old one is refused from now on. */
  changePassword(password: string): void;
  /**
   * The server is out of reach (`"unreachable"`: the request never gets an
   * answer, as a DNS or connection failure), answers every request with an
   * HTTP status, or (`null`) is back.
   */
  outage(outage: "unreachable" | number | null): void;
  /** Another device of `deviceId`, syncing through the folder at `root` (`https://…/dav/ReadAware`). */
  peer(deviceId: string, root: string): WebdavPeer;
};

const PEER_SALT = "d2ViZGF2LXBlZXItc2FsdA==";
/** Cheap Argon2id for the peer's key material: joining derives with it. */
const PEER_KDF: KdfParams = { algo: "argon2id", t: 1, m: 64, p: 1 };

type ClientConfig = { method: string; url: string; headers: Array<[string, string]>; data: number[] | null };

/** UTF-8 Basic credentials, as the plugin's client sends them. */
function basic(username: string, password: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(`${username}:${password}`)) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/**
 * Serves the WebDAV account `username`/`password` at `origin` through the
 * HTTP plugin's commands on `native`. A request to any other origin is
 * refused as the Rust client refuses an unreachable host.
 */
export function installWebdavServer(
  native: NativeShell,
  account: { origin: string; username: string; password: string },
): WebdavServer {
  const dav = fakeWebdavServer();
  let password = account.password;
  let outage: "unreachable" | number | null = null;
  const pending = new Map<number, ClientConfig>();
  const bodies = new Map<number, Uint8Array[]>();
  let nextRid = 1;

  native
    .answer("plugin:http|fetch", ({ clientConfig }: { clientConfig: ClientConfig }) => {
      const rid = nextRid++;
      pending.set(rid, clientConfig);
      return rid;
    })
    .answer("plugin:http|fetch_send", async ({ rid }: { rid: number }) => {
      const config = pending.get(rid);
      pending.delete(rid);
      if (!config) throw "invalid request id";
      const url = new URL(config.url);
      // The Rust client's own words for a host it cannot reach.
      if (url.origin !== account.origin || outage === "unreachable")
        throw `error sending request for url (${config.url})`;
      const headers = new Headers(config.headers);
      let response: Response;
      if (typeof outage === "number") response = new Response(null, { status: outage });
      else if (headers.get("authorization") !== basic(account.username, password)) {
        dav.requests.push({ method: config.method, path: url.pathname });
        response = new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="dav"' } });
      } else
        response = await dav.fetchFn(config.url, {
          method: config.method,
          headers,
          body: config.data ? new Uint8Array(config.data) : undefined,
        });
      const body = new Uint8Array(await response.arrayBuffer());
      const responseRid = nextRid++;
      bodies.set(responseRid, body.length > 0 ? [body] : []);
      return {
        status: response.status,
        statusText: response.statusText,
        url: config.url,
        headers: [...response.headers.entries()],
        rid: responseRid,
      };
    })
    // A chunk ends with a flag byte: 0 more follows, 1 the body is over.
    .answer("plugin:http|fetch_read_body", ({ rid }: { rid: number }) => {
      const chunk = bodies.get(rid)?.shift();
      if (!chunk) {
        bodies.delete(rid);
        return [1];
      }
      return [...chunk, 0];
    })
    .answer("plugin:http|fetch_cancel", null)
    .answer("plugin:http|fetch_cancel_body", ({ rid }: { rid: number }) => {
      bodies.delete(rid);
      return null;
    });

  return {
    files: dav.files,
    collections: dav.collections,
    requests: dav.requests,
    changePassword(next) {
      password = next;
    },
    outage(next) {
      outage = next;
    },
    peer(deviceId, root) {
      const session = createWebdavTransportSession({
        client: createWebdavClient({ baseUrl: root, username: account.username, password, fetchFn: dav.fetchFn }),
        endpointId: `peer:${deviceId}`,
      });
      let batches = 0;
      const peer: WebdavPeer = {
        masterKey: null,
        async publishKeys(passphrase) {
          const key = deriveMasterKey(passphrase, PEER_SALT, PEER_KDF);
          const keys: SyncKeyMaterial = { kdfSalt: PEER_SALT, kdfParams: PEER_KDF, keyCheck: makeKeyCheck(key) };
          await session.putMetaIfAbsent("keys", new TextEncoder().encode(JSON.stringify(keys)));
          peer.masterKey = key;
          return key;
        },
        async push(events) {
          const key = peer.masterKey;
          if (!key) throw new Error("the peer has no master key: publish the keys first");
          await session.putEventBatch(
            deviceId,
            batches++,
            events.map((event) => sealEvent(key, event)),
          );
        },
      };
      return peer;
    },
  };
}
