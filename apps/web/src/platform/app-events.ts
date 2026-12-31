/**
 * The app-wide event bus for cross-feature notifications. Reading-session
 * state belongs to the reading domain. Lives in platform/ so feature libs
 * (library-db, reader session) can emit without depending on consumers.
 * Handlers are isolated: one throwing never breaks the emitter or its peers.
 *
 * Domain facts do NOT go through here — they are domain events
 * (platform/domain-events.ts), which plugins observe via the in-app
 * broadcast under their canonical names.
 */
import { createLogger } from "./logger";
import { eventCause, stampEventCause, type DomainActor } from "./domain-actor";

const log = createLogger("app-events");

export type AppEventMap = {
  /** Projection transactions with no local business-event broadcast. No row data. */
  "projections-invalidated": { source: "remote" | "restore" | "host" };
  /**
   * Another ReadAware process on this device (the `ra` CLI) committed to the
   * library; the clock, KV mirror and projections were refreshed. Local
   * outbox rows it left are pushed like this process's own writes.
   */
  "store-changed-externally": Record<string, never>;
  /**
   * The store committed events of its own making (a plugin's synced
   * documents), which no domain broadcast names: the outbox has rows to push.
   */
  "store-events-committed": Record<string, never>;
  /**
   * The reader just did demand-driven work (a relocation, a page render).
   * Background pipelines that share the reader's resources — the PDF worker,
   * the blob IPC channel, the main thread — yield while these are fresh so
   * the page the user is looking at always wins (see book-text-store's
   * reader-idle gate).
   */
  "reader-demand-activity": { sessionId: string; reason: "render" | "relocate" };
  /** A book row was deleted (any path — shelf UI included). */
  "book-removed": { bookId: string };
  /**
   * More of the library changed than its writer can name: a sync pull, a merge,
   * a restore. Everything is read again, so a change to known books announces
   * those instead (`domain/library-announcements.ts`).
   */
  "library-changed": Record<string, never>;
  /** Collections were made, renamed or opened; no book changed. */
  "collections-changed": Record<string, never>;
  /**
   * One book's projection row changed: a command edited it, its cover bytes
   * arrived from the relay, the engine cover job finished, metadata was filled
   * in. The shelf re-reads that row alone; no full reload.
   */
  "book-changed": { bookId: string };
  /** Derived text availability changed, including shared extraction lease transitions. */
  "book-text-changed": { bookId: string };
  /**
   * An imported font's bytes arrived from the relay (or a local import
   * landed). Open readers retry that font's @font-face; the settings list
   * re-reads `bytes_local`.
   */
  "user-fonts-changed": { fontId: string };
  /** A plugin's namespaced KV was written on the HOST side (settings change). */
  "plugin-storage-changed": { pluginId: string };
  /** The reader handed a folder to a plugin, showed where it is now, or took it back. */
  "plugin-folders-changed": { pluginId: string };
  /** A sync pull moved roaming preference namespaces (see platform/roaming-preferences). */
  "roaming-preferences-changed": { keys: string[] };
  /**
   * A sync pull merged events into the store — AI transcripts may have gained
   * or lost rows underneath any mounted conversation, which must reload rather
   * than keep saving its stale in-memory view.
   */
  "conversations-changed": Record<string, never>;
  /**
   * A durable local write (app_kv or the secret store) failed AFTER the
   * in-memory snapshot was rolled back. The UI layer toasts a generic
   * "couldn't save" so the user doesn't believe a lost change stuck; the raw
   * cause is already in the log at the failure site.
   */
  "local-write-failed": { kind: "kv" | "secret"; code?: string; owner?: "store" | "caller" };
  /**
   * The first sync after connecting this device succeeded, and the account
   * now has `count` (≥ 2) devices. Announced once per connect; the UI says
   * so quietly (see platform/sync/device-presence).
   */
  "sync-devices-counted": { count: number };
};

export type AppEventName = keyof AppEventMap;

const listeners = new Map<AppEventName, Set<(payload: never) => void>>();

export function onAppEvent<K extends AppEventName>(event: K, handler: (payload: AppEventMap[K]) => void): () => void {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  set.add(handler as (payload: never) => void);
  return () => {
    set?.delete(handler as (payload: never) => void);
  };
}

export function emitAppEvent<K extends AppEventName>(event: K, payload: AppEventMap[K], actor?: DomainActor): void {
  if (actor !== undefined || !eventCause(payload)) stampEventCause(payload, actor);
  const set = listeners.get(event);
  if (!set) return;
  for (const handler of [...set]) {
    try {
      (handler as (payload: AppEventMap[K]) => void)(payload);
    } catch (error) {
      log.error(`handler for "${event}" failed`, error);
    }
  }
}
