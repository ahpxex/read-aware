/**
 * This device's side of sync in an integration test: the native commands a
 * sync cycle and the connect flow make (`crates/store` storage/sync.rs, the
 * secret store, the device identity), answered over the native shell from a
 * few tables kept here, and the app's real scheduler started on top as the
 * desktop app starts it at boot (`startSyncScheduler`).
 *
 * Not a second store: the tables hold what a cycle's bookkeeping reads back
 * (the profile, the credentials, the cursors, the outbox) so the engine,
 * the scheduler and the surfaces above them run their real code; what the
 * pulled events do to the library is the test's to answer (`library_load`
 * and friends), as for any other flow. `applied` keeps every event the engine
 * handed to the store, so a test can say what arrived.
 */
import { act } from "react";
import type { InvokeArgs } from "@tauri-apps/api/core";
import type { HlcStamp } from "@read-aware/core";
import type { PlainEvent } from "@/platform/sync-envelope";
import { toBase64 } from "@/platform/sync-envelope";
import { localKV } from "@/platform/local-store";
import { deleteSecretAsync, hydrateSecrets, setSecretAsync } from "@/platform/secret-store";
import { restartSyncScheduler, startSyncScheduler, withSyncBackup } from "@/platform/sync/sync-scheduler";
import { getSyncProfile, type SyncProfile } from "@/platform/sync/sync-store";
import { seedLocalKV } from "./local-kv";
import type { NativeShell } from "./native-shell";
import type { Peer } from "./sync-relay";

export type SyncDevice = {
  /** The persisted sync profile (`sync_profile_get`). */
  readonly profile: SyncProfile;
  /** The credentials in the secret store (`sync.session`, `sync.master-key`). */
  readonly secrets: ReadonlyMap<string, string>;
  /** Events the engine handed to the store from the relay, in order. */
  readonly applied: readonly PlainEvent[];
  /** Local events waiting to be pushed. */
  readonly outbox: readonly PlainEvent[];
  /** Events the relay confirmed, by id, with the seq it gave them. */
  readonly pushed: ReadonlyMap<string, number>;
  /** Queues a local event in the outbox, as a committed write does. */
  queue(event: PlainEvent): void;
  /**
   * Signs this device in to `peer`'s account as a device that connected
   * earlier would be: its own session on the relay, the account's master key
   * and a profile bound to the account. Returns the session.
   */
  signedInAs(peer: Peer, session: string): Promise<void>;
  /** Starts the scheduler as the app does at boot, and waits for it to read the profile. */
  boot(): Promise<void>;
  /** Stops the scheduler, waits for any cycle in flight and forgets the account's credentials. */
  stop(): Promise<void>;
};

const SIGNED_OUT: SyncProfile = {
  syncEnabled: false,
  remoteAccountId: null,
  encryptionKeyRef: null,
  lastPushAt: null,
  lastPullAt: null,
};

const compareStamps = (a: HlcStamp, b: HlcStamp) =>
  a.wallMs - b.wallMs || a.counter - b.counter || (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0);

/** A store row as `apply_remote_events` and `sync_outbox_events` carry it. */
const row = (event: PlainEvent) => ({
  id: event.id,
  type: event.type,
  hlc: event.hlc,
  schemaVersion: event.schemaVersion ?? 1,
  aggregateType: event.aggregateType ?? null,
  aggregateId: event.aggregateId ?? null,
  actorId: event.actorId ?? null,
  origin: event.origin ?? null,
  createdAt: event.createdAt ?? null,
  payload: event.payload,
});

/** Settles the microtasks and zero-delay timers a scheduler step queues. */
export async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

/**
 * Answers this device's sync commands on `native`, starting signed out (no
 * profile binding, no credentials). The process's secret snapshot is shared
 * module state: the device clears the sync credentials it starts without.
 */
export async function installSyncDevice(
  native: NativeShell,
  options: { identity?: { name: string | null; platform: string } } = {},
): Promise<SyncDevice> {
  let profile: SyncProfile = { ...SIGNED_OUT };
  let boundAccount: string | null = null;
  const secrets = new Map<string, string>();
  const cursors = new Map<string, { remoteCursor: string | null; hlc: HlcStamp | null }>();
  const applied: PlainEvent[] = [];
  const outbox: PlainEvent[] = [];
  const pushed = new Map<string, number>();
  const kv = new Map<string, string>();

  native
    .answer("sync_profile_get", () => ({ ...profile }))
    .answer("sync_profile_set", ({ profile: next }: { profile: SyncProfile }) => {
      profile = { ...SIGNED_OUT, ...next };
      return null;
    })
    .answer("sync_profile_touch", () => null)
    .answer("sync_adopt_account", ({ accountId }: { accountId: string }) => {
      const reset = boundAccount !== null && boundAccount !== accountId;
      boundAccount = accountId;
      if (reset) cursors.clear();
      return reset;
    })
    .answer("secret_keys", ({ prefix }: { prefix: string }) =>
      [...secrets.keys()].filter((key) => key.startsWith(prefix)),
    )
    .answer("secret_get", ({ key }: { key: string }) => secrets.get(key) ?? null)
    .answer("secret_set", ({ key, value }: { key: string; value: string }) => {
      secrets.set(key, value);
      return null;
    })
    .answer("secret_delete", ({ key }: { key: string }) => {
      secrets.delete(key);
      return null;
    })
    .answer("set_kv", ({ key, value }: { key: string; value: string }) => {
      kv.set(key, value);
      return null;
    })
    .answer("delete_kv", ({ key }: { key: string }) => {
      kv.delete(key);
      return null;
    })
    .answer("device_identity", options.identity ?? { name: "Reader's MacBook Pro", platform: "macos" })
    // The cycle's bookkeeping.
    // The per-book upload backlog the settings pages list: every file is up.
    .answer("sync_book_backlog", [])
    .answer("sync_outbox_counts", () => ({ events: outbox.length, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 }))
    .answer("sync_outbox_events", ({ limit, after }: { limit: number; after: HlcStamp | null }) =>
      [...outbox]
        .sort((a, b) => compareStamps(a.hlc, b.hlc))
        .filter((event) => !after || compareStamps(event.hlc, after) > 0)
        .slice(0, limit)
        .map(row),
    )
    .answer("sync_mark_events_pushed", ({ assigned }: { assigned: Array<[string, number]> }) => {
      for (const [id, seq] of assigned) {
        pushed.set(id, seq);
        const at = outbox.findIndex((event) => event.id === id);
        if (at >= 0) outbox.splice(at, 1);
      }
      return null;
    })
    .answer("sync_mark_events_failed", () => null)
    .answer("sync_unverified_events", () => [])
    .answer("sync_resolve_events", () => null)
    .answer("sync_assume_events_missing", () => 0)
    .answer("sync_unverified_blobs", () => [])
    .answer("sync_resolve_blobs", () => null)
    .answer("sync_assume_blobs_missing", () => 0)
    .answer("sync_outbox_blobs", () => [])
    .answer("sync_quota_rejected_blobs", () => [])
    .answer("sync_released_blobs", () => [])
    .answer("sync_apply_blob_deletions", ({ cursor }: { cursor: number }) => {
      cursors.set("blob-deletions", { remoteCursor: String(cursor), hlc: null });
      return 0;
    })
    .answer("sync_backfill_status", () => null)
    .answer("checkpoint_schema_version", 1)
    .answer("checkpoint_maintain", () => null)
    .answer("sync_cursor_get", ({ feed }: { feed: string }) => {
      const cursor = cursors.get(feed);
      return cursor ? { feedName: feed, ...cursor } : null;
    })
    .answer(
      "sync_cursor_set",
      ({ cursor }: { cursor: { feedName: string; remoteCursor?: string | null; hlc?: HlcStamp | null } }) => {
        cursors.set(cursor.feedName, { remoteCursor: cursor.remoteCursor ?? null, hlc: cursor.hlc ?? null });
        return null;
      },
    )
    // Staged and dormant events retried at each pull's start: none here.
    .answer("finalize_staged_events", null)
    .answer("apply_remote_events", ({ events }: { events: PlainEvent[] }) => {
      applied.push(...events);
      return { appended: events.length, applied: events.length, replayed: false, deferred: false, dormant: 0 };
    })
    // What a finished cycle looks for: covers and fonts other devices
    // extracted, reading sessions and credentials restored from a backup.
    .answer("library_cover_backlog", [])
    // Books another device imported that this shelf already holds: none.
    .answer("library_duplicate_groups", { groups: [], total: 0, nextOffset: null })
    .answer("user_font_blob_backlog", [])
    .answer("user_fonts_removal_backlog", [])
    .answer("restored_credentials_pending", [])
    .answer("reading_sessions_pending", [])
    // What a pull that changed something reloads: the roamed preferences and
    // the reading statistics. The library and the books are the test's.
    .answer("preferences_load_all", [])
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    // A new connection seals the credentials this device already holds into the log.
    .answer("restored_credentials_enqueue_current", null)
    // A file fetched from the relay is stored by the test (the download
    // commands), compared with what the device had heard before.
    .answer("blob_download_basis", () => ({
      account: boundAccount,
      deletions: cursors.get("blob-deletions")?.remoteCursor ?? null,
    }))
    .answer("sync_mark_blobs_pushed", null);

  // The secret snapshot outlives a test: this device starts without
  // credentials, read from its store as the app does at launch.
  await hydrateSecrets();
  await deleteSecretAsync("sync.session", "local");
  await deleteSecretAsync("sync.master-key", "local");
  // Nor does it hold settings: the KV snapshot is module state too, and a
  // roaming setting an earlier suite saved would be published (backfilled)
  // by the first pull, as the app does for a value the log has never seen.
  // A test that needs a setting seeds it after this.
  await seedLocalKV(Object.fromEntries(Object.keys(localKV.entries("")).map((key) => [key, null])));

  const device: SyncDevice = {
    get profile() {
      return profile;
    },
    secrets,
    applied,
    outbox,
    pushed,
    queue(event) {
      outbox.push(event);
    },
    async signedInAs(peer, session) {
      if (!peer.masterKey) throw new Error("the account has no key material yet");
      await setSecretAsync("sync.session", session, "local");
      await setSecretAsync("sync.master-key", toBase64(peer.masterKey), "local");
      boundAccount = peer.accountId;
      profile = {
        ...SIGNED_OUT,
        syncEnabled: true,
        remoteAccountId: peer.accountId,
        encryptionKeyRef: "sync.master-key",
      };
    },
    async boot() {
      await act(async () => {
        startSyncScheduler();
        await getSyncProfile();
      });
      await settle();
    },
    async stop() {
      profile = { ...SIGNED_OUT };
      await act(async () => {
        restartSyncScheduler();
        // Waits for a cycle or blob read in flight: a backup drains them.
        await withSyncBackup(async () => undefined);
        // Signed out as the app leaves it: the secret store's snapshot is
        // module state, and a master key left in it would make the next
        // suite's credential writes publish to an account.
        await deleteSecretAsync("sync.session", "local");
        await deleteSecretAsync("sync.master-key", "local");
      });
      await settle();
    },
  };
  return device;
}

/** Arguments of a native call, typed for a test's reading. */
export const argsOf = <T>(args: InvokeArgs | undefined) => args as T;
