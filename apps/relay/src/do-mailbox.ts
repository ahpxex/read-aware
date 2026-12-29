/**
 * The per-account mailbox Durable Object, and the client-side port wrapper
 * around its stub. One DO instance per account (`idFromName(accountId)`):
 * single-threaded execution serializes seq assignment for free, and the DO's
 * own SQLite storage keeps each account's events in their own shard.
 *
 * Bindings are typed structurally (see index.ts) — the actual SQL lives in
 * MailboxCore, which the tests run against bun:sqlite.
 */
import type { SealedEventWire } from "@read-aware/core";
import { MailboxCore, type BlobDeletionsPage, type SqlExec } from "./mailbox-core";
import type { Mailbox } from "./ports";

/** The slice of a hibernatable server-side WebSocket this class touches. */
type DoorbellSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
};

type DurableState = {
  storage: { sql: SqlExec; transactionSync<T>(fn: () => T): T };
  blockConcurrencyWhile(fn: () => Promise<void>): void;
  /** Hibernatable-WebSocket API (Cloudflare): sockets survive DO eviction. */
  acceptWebSocket(ws: unknown): void;
  getWebSockets(): DoorbellSocket[];
};

/**
 * Doorbell sockets one account may hold. A device holds one, so this is far
 * above any real household of devices and tabs; what it bounds is the
 * pathological case — leaked sockets, a looping client, a scripted account —
 * where every append would otherwise fan out to an unbounded set.
 */
export const MAX_DOORBELL_SOCKETS = 32;

/** Close code for a socket evicted to admit a newer one (app-private range). */
export const DOORBELL_SUPERSEDED = 4000;

/** Close code for a socket whose device was signed out (its session ended). */
export const DOORBELL_SIGNED_OUT = 4001;

/** The request header carrying the watching session's id from the router to
 *  the object. Internal: the object is reachable only through the Worker. */
export const WATCH_SESSION_HEADER = "x-readaware-session";

/** What a socket remembers about itself across hibernation. */
type DoorbellAttachment = { openedAt?: unknown; sessionId?: unknown } | null;

/** When a socket was admitted; sockets accepted before attachments existed
 *  read as the oldest possible. */
function openedAt(ws: DoorbellSocket): number {
  const attachment = ws.deserializeAttachment() as DoorbellAttachment;
  return typeof attachment?.openedAt === "number" ? attachment.openedAt : 0;
}

/** The sockets session `sessionId` holds. */
export function sessionSockets<S extends DoorbellSocket>(current: S[], sessionId: string): S[] {
  return current.filter((ws) => (ws.deserializeAttachment() as DoorbellAttachment)?.sessionId === sessionId);
}

/**
 * Which held sockets must go so one more fits under `cap` — the OLDEST.
 * Oldest-first, not reject-newest: a socket whose device vanished without a
 * close (sleep, network drop) lingers until the runtime notices, and refusing
 * the device that is actually here in favor of such ghosts would break sync
 * for the one live client. An evicted live client simply reconnects — through
 * the account-rate-limited ticket route, so even a loop is bounded.
 */
export function doorbellEvictions<S extends DoorbellSocket>(current: S[], cap = MAX_DOORBELL_SOCKETS): S[] {
  const excess = current.length + 1 - cap;
  if (excess <= 0) return [];
  return [...current].sort((a, b) => openedAt(a) - openedAt(b)).slice(0, excess);
}

/** Workers global; declared structurally so tests never need workers-types. */
declare const WebSocketPair: new () => { 0: unknown; 1: unknown };

export class AccountMailbox {
  private core: MailboxCore;

  constructor(private state: DurableState) {
    this.core = new MailboxCore(state.storage.sql, (fn) => state.storage.transactionSync(fn));
    state.blockConcurrencyWhile(async () => this.core.ensureSchema());
  }

  /**
   * The doorbell: every device holds one (hibernated) socket per account;
   * an append rings all of them with the new high-water seq, and each client
   * runs its ordinary pull. The socket carries no data — sync logic never
   * forks between "pushed" and "pulled" paths.
   */
  private ringDoorbells(): void {
    const message = JSON.stringify({ type: "changed", seq: this.core.maxSeq() });
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // A socket mid-close loses this ring; its owner reconnects and pulls.
      }
    }
  }

  /** Admit a doorbell socket for `sessionId`, evicting the oldest past the cap. */
  private admit(ws: DoorbellSocket, sessionId: string | null): void {
    for (const stale of doorbellEvictions(this.state.getWebSockets())) {
      try {
        stale.close(DOORBELL_SUPERSEDED, "superseded by a newer connection");
      } catch {
        // Already closing — it is leaving the set either way.
      }
    }
    this.state.acceptWebSocket(ws);
    ws.serializeAttachment({ openedAt: Date.now(), sessionId });
  }

  /** Close every socket of a signed-out session, or with null every socket
   *  there is (the account is gone). Their devices reconnect, are refused a
   *  ticket (401), and show themselves signed out. */
  private drop(sessionId: string | null): void {
    const held = this.state.getWebSockets();
    for (const ws of sessionId === null ? held : sessionSockets(held, sessionId)) {
      try {
        ws.close(DOORBELL_SIGNED_OUT, "signed out");
      } catch {
        // Already closing — it is leaving the set either way.
      }
    }
  }

  /** Hibernation-API callback — inbound frames are ignored (doorbell is one-way). */
  webSocketMessage(): void {}
  webSocketClose(): void {}
  webSocketError(): void {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/watch" && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      this.admit(pair[1] as DoorbellSocket, req.headers.get(WATCH_SESSION_HEADER));
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    if (req.method === "POST" && url.pathname === "/append") {
      const { events, maxEvents } = (await req.json()) as {
        events: SealedEventWire[];
        maxEvents?: number;
      };
      const outcome = this.core.append(events, new Date().toISOString(), maxEvents);
      if (outcome === "full") return new Response("mailbox full", { status: 413 });
      if (outcome === "closed") return new Response("mailbox closed", { status: 410 });
      // A pure redelivery changed nothing other devices could pull — ringing
      // would only wake every device into an empty sync cycle.
      if (outcome.appended > 0) this.ringDoorbells();
      return Response.json({ seqs: outcome.seqs });
    }
    if (req.method === "GET" && url.pathname === "/count") {
      return Response.json({ count: this.core.count() });
    }
    if (req.method === "GET" && url.pathname === "/list") {
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      return Response.json(this.core.listAfter(after, limit));
    }
    if (req.method === "POST" && url.pathname === "/lookup") {
      const { ids } = (await req.json()) as { ids: string[] };
      return Response.json({ seqs: this.core.lookup(ids) });
    }
    if (req.method === "GET" && url.pathname === "/max-seq") {
      return Response.json({ seq: this.core.maxSeq() });
    }
    if (req.method === "POST" && url.pathname === "/blob-deletions/note") {
      const { key } = (await req.json()) as { key: string };
      return Response.json({ note: this.core.noteBlobDeletion(key, Date.now()) });
    }
    if (req.method === "POST" && url.pathname === "/blob-deletions/settle") {
      const { note, key, deleted } = (await req.json()) as { note: number; key: string; deleted: boolean };
      this.core.settleBlobDeletion(note, key, deleted, Date.now());
      return new Response(null, { status: 204 });
    }
    if (req.method === "POST" && url.pathname === "/blob-lease/take") {
      const { key, holder, ms } = (await req.json()) as { key: string; holder: string; ms: number };
      const now = Date.now();
      return Response.json({ taken: this.core.leaseBlob(key, holder, now, now + ms) });
    }
    if (req.method === "POST" && url.pathname === "/blob-lease/release") {
      const { key, holder } = (await req.json()) as { key: string; holder: string };
      this.core.releaseBlobLease(key, holder);
      return new Response(null, { status: 204 });
    }
    if (req.method === "GET" && url.pathname === "/blob-deletions") {
      const after = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      return Response.json(this.core.blobDeletionsAfter(after, limit, Date.now()));
    }
    if (req.method === "POST" && url.pathname === "/watch/drop") {
      const { sessionId } = (await req.json()) as { sessionId: string | null };
      this.drop(sessionId);
      return new Response(null, { status: 204 });
    }
    if (req.method === "POST" && url.pathname === "/wipe") {
      this.core.wipe();
      return new Response(null, { status: 204 });
    }
    return new Response("no such mailbox route", { status: 404 });
  }
}

type MailboxStub = { fetch(input: string, init?: RequestInit): Promise<Response> };

/** Adapt a DO stub to the Mailbox port the router speaks. */
export function stubMailbox(stub: MailboxStub): Mailbox {
  const postJson = (path: string, body: unknown) =>
    stub.fetch(`https://mailbox${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  return {
    async append(events, maxEvents) {
      const res = await stub.fetch("https://mailbox/append", {
        method: "POST",
        body: JSON.stringify({ events, maxEvents }),
        headers: { "content-type": "application/json" },
      });
      if (res.status === 413) return "full";
      if (res.status === 410) return "closed";
      const body = (await res.json()) as { seqs: Record<string, number> };
      return body.seqs;
    },
    async count() {
      const res = await stub.fetch("https://mailbox/count");
      return ((await res.json()) as { count: number }).count;
    },
    async listAfter(after, limit) {
      const res = await stub.fetch(`https://mailbox/list?after=${after}&limit=${limit}`);
      return (await res.json()) as { events: SealedEventWire[]; next: number; seqs: number[] };
    },
    async lookup(ids) {
      const res = await stub.fetch("https://mailbox/lookup", {
        method: "POST",
        body: JSON.stringify({ ids }),
        headers: { "content-type": "application/json" },
      });
      return ((await res.json()) as { seqs: Record<string, number> }).seqs;
    },
    async maxSeq() {
      const res = await stub.fetch("https://mailbox/max-seq");
      return ((await res.json()) as { seq: number }).seq;
    },
    async noteBlobDeletion(key) {
      const res = await postJson("/blob-deletions/note", { key });
      if (!res.ok) throw new Error(`mailbox could not note a blob deletion (${res.status})`);
      return ((await res.json()) as { note: number | null }).note;
    },
    async settleBlobDeletion(note, key, deleted) {
      const res = await postJson("/blob-deletions/settle", { note, key, deleted });
      if (!res.ok) throw new Error(`mailbox could not settle a blob deletion (${res.status})`);
    },
    async leaseBlob(key, holder, ms) {
      const res = await postJson("/blob-lease/take", { key, holder, ms });
      if (!res.ok) throw new Error(`mailbox could not lease a blob key (${res.status})`);
      return ((await res.json()) as { taken: boolean }).taken;
    },
    async releaseBlobLease(key, holder) {
      const res = await postJson("/blob-lease/release", { key, holder });
      if (!res.ok) throw new Error(`mailbox could not release a blob key's lease (${res.status})`);
    },
    async blobDeletionsAfter(after, limit) {
      const res = await stub.fetch(`https://mailbox/blob-deletions?after=${after}&limit=${limit}`);
      return (await res.json()) as BlobDeletionsPage;
    },
    async wipe() {
      const res = await stub.fetch("https://mailbox/wipe", { method: "POST" });
      // Deleting an account forgets it right after this: a wipe that did not
      // happen must stop the deletion, or the events outlive their account.
      if (!res.ok) throw new Error(`mailbox could not be wiped (${res.status})`);
    },
    watch(req, sessionId) {
      // Forward the Upgrade verbatim — the DO owns the socket, and the
      // 101 + webSocket pair pass back through the worker untouched — adding
      // only which session it belongs to.
      const forwarded = new Request("https://mailbox/watch", req);
      forwarded.headers.delete(WATCH_SESSION_HEADER);
      if (sessionId !== null) forwarded.headers.set(WATCH_SESSION_HEADER, sessionId);
      return stub.fetch("https://mailbox/watch", forwarded);
    },
    async dropWatchers(sessionId) {
      const res = await stub.fetch("https://mailbox/watch/drop", {
        method: "POST",
        body: JSON.stringify({ sessionId }),
        headers: { "content-type": "application/json" },
      });
      if (!res.ok) throw new Error(`mailbox could not close a signed-out session's sockets (${res.status})`);
    },
  };
}
