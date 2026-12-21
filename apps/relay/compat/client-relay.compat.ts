/**
 * Released sync clients against this relay.
 *
 * The relay is deployed once for every installed app, and users update when
 * they update: every release that ever synced keeps talking to whatever relay
 * is live. This suite runs one release's own web sync client — its
 * `relay-client.ts`, `connect.ts`, `sync-engine.ts` and the fake device of its
 * `sync-test-kit.ts`, loaded from a checkout of the tag — against a relay's
 * real request handler in process (`test/harness.ts` `makeRelay`, the
 * production SQL over bun:sqlite), next to a device running this checkout's
 * client on the same account. It covers what an installed app does with the
 * relay: sign in, set or open the account's passphrase, push and pull event
 * pages, upload and download files whole and in parts, delete a file,
 * publish and restore checkpoints, the account and quota reads, the device
 * list, and signing out.
 *
 * `compat/run.sh` makes the checkouts and runs this file (see
 * docs/development/testing.md). Without its environment the suite runs this
 * checkout's client against this checkout's relay.
 *
 *   RA_COMPAT_CLIENT  root of the client checkout under test (default: this one)
 *   RA_COMPAT_RELAY   root of the relay checkout (default: this one)
 *
 * The suite reads a release's client only through the functions every
 * release since v0.5.0 exports, and finds what a release added by looking for
 * it (`listDevices`, `latestSnapshot`, the v2 event envelope), so the same
 * file runs against every release. Any failure against this checkout's relay
 * is a released app the relay would break: fix the relay, never the old client.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HERE = resolve(import.meta.dir, "../../..");
const CLIENT_ROOT = resolve(process.env.RA_COMPAT_CLIENT || HERE);
const RELAY_ROOT = resolve(process.env.RA_COMPAT_RELAY || HERE);
const BASE_URL = "https://relay.compat.test";
const PASSPHRASE = "旧版本和新中继";

// ─── The shapes the suite uses, common to every release ──────────────────────

type HlcStamp = { wallMs: number; counter: number; deviceId: string };
type PlainEvent = { id: string; type: string; hlc: HlcStamp; payload: Record<string, unknown> };
type KdfParams = { algo: string; t: number; m: number; p: number };
type SignInVerification = { session: string; accountId: string; email: string; keys: unknown };
type DeviceLabel = { name: string | null; platform: string };
type AccountDevice = { id: string; name: string | null; current: boolean };

type RelayClientLike = {
  requestMagicLink(email: string): Promise<unknown>;
  account(): Promise<Record<string, unknown>>;
  watchTicket(): Promise<string>;
  logout(): Promise<void>;
  deleteBlob(key: string): Promise<void>;
  getBlob(key: string): Promise<Uint8Array | null>;
  // Added by later releases.
  blobQuota?(): Promise<{ usedBytes: number; maxBytes: number | null }>;
  latestSnapshot?(schemaVersion: number): Promise<{ blobKey: string; frontierSeq: number } | null>;
  listDevices?(): Promise<AccountDevice[]>;
  labelCurrentDevice?(label: DeviceLabel): Promise<AccountDevice>;
  signOutDevice?(id: string): Promise<void>;
};

type CheckpointInfo = { blobKey: string; origin: string; published: boolean };

type FakeDevice = {
  store: unknown;
  applied: PlainEvent[];
  blobs: Map<string, Uint8Array>;
  blobStates: Map<string, string>;
  failed: Map<string, string>;
  outbox: PlainEvent[];
  commitLocal(event: PlainEvent): void;
  putLocalBlob(key: string, bytes: Uint8Array): void;
  cursorValue(): number;
  controls: { deviceId: string; schemaVersion: number };
  // Added by later releases.
  checkpoints?: CheckpointInfo[];
  adoptOtherAccount?(): void;
  unverified?: Set<string>;
};

type SyncEngineLike = {
  syncOnce(): Promise<unknown>;
  fetchBlob(key: string): Promise<"fetched" | "absent">;
};

type EngineOptions = {
  batchSize?: number;
  blobChunkBytes?: number;
  checkpointPublish?: { minEvents?: number; everyEvents?: number; retryMs?: number };
};

type ClientModules = {
  relayClient: { createRelayClient(options: unknown): RelayClientLike };
  connect: {
    verifySignInToken(relay: unknown, token: string, device?: DeviceLabel): Promise<SignInVerification>;
    establishEncryption(
      relay: unknown,
      verification: SignInVerification,
      secret: unknown,
      options: unknown,
    ): Promise<unknown>;
    NoAccountKeysError?: unknown;
  };
  envelope: { fromBase64(value: string): Uint8Array; openEventEnvelope?: unknown };
  kit: {
    TEST_KDF: KdfParams;
    plain(id: string, wallMs: number, deviceId: string, text: string): PlainEvent;
    fakeDevice(): FakeDevice;
    engineFor(device: FakeDevice, relay: unknown, key: Uint8Array, options?: EngineOptions): SyncEngineLike;
  };
};

/** One checkout's sync client, normalized to what every release can do. */
type Client = {
  name: string;
  modules: ClientModules;
  /** The release names devices in the account's device list (v0.7.1 on). */
  devices: boolean;
  /** The release publishes and restores checkpoints (v0.6.x on). */
  checkpoints: boolean;
  /** The release opens events too large for one record (v2 envelope, v0.7.1 on). */
  largeEvents: boolean;
};

function releaseName(root: string): string {
  const conf = JSON.parse(readFileSync(join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as {
    version: string;
  };
  return root === HERE ? `this checkout (${conf.version})` : `v${conf.version}`;
}

async function loadClient(root: string): Promise<Client> {
  const sync = join(root, "apps/web/src/platform/sync");
  const kitPath = join(sync, "sync-test-kit.ts");
  if (!existsSync(kitPath)) {
    throw new Error(`${root} has no sync-test-kit.ts; compat/run.sh supplies v0.5.1's to v0.5.0`);
  }
  const modules = {
    relayClient: (await import(join(sync, "relay-client.ts"))) as ClientModules["relayClient"],
    connect: (await import(join(sync, "connect.ts"))) as ClientModules["connect"],
    envelope: (await import(join(root, "apps/web/src/platform/sync-envelope.ts"))) as ClientModules["envelope"],
    kit: (await import(kitPath)) as ClientModules["kit"],
  };
  const probe = modules.relayClient.createRelayClient({ baseUrl: BASE_URL, session: () => null });
  return {
    name: releaseName(root),
    modules,
    devices: typeof probe.listDevices === "function",
    checkpoints: typeof probe.latestSnapshot === "function",
    largeEvents: typeof modules.envelope.openEventEnvelope === "function",
  };
}

type Harness = {
  handle(req: Request): Promise<Response>;
  advance(ms: number): void;
};

const relayHarness = (await import(join(RELAY_ROOT, "apps/relay/test/harness.ts"))) as {
  makeRelay(): Harness;
};
const OLD = await loadClient(CLIENT_ROOT);
const NEW = await loadClient(HERE);
const RELAY_NAME = RELAY_ROOT === HERE ? "this relay" : `the relay of ${releaseName(RELAY_ROOT)}`;

// ─── A device: one client's relay client, keys, fake store and engine ────────

type Device = {
  client: Client;
  relay: RelayClientLike;
  verification: SignInVerification;
  key: Uint8Array;
  store: FakeDevice;
  engine: SyncEngineLike;
  signOut(): void;
};

let accounts = 0;
const freshEmail = () => `compat-${++accounts}@readaware.test`;

/**
 * Sign a device in the way the app does: request the magic link (the harness
 * echoes its token), verify it, then set the account's passphrase on the
 * first device or open it on a later one.
 */
async function signIn(
  client: Client,
  harness: Harness,
  email: string,
  deviceId: string,
  engineOptions: EngineOptions = {},
): Promise<Device> {
  let session: string | null = null;
  const fetchFn = (input: RequestInfo | URL, init?: RequestInit) => harness.handle(new Request(input, init));
  const relay = client.modules.relayClient.createRelayClient({ baseUrl: BASE_URL, session: () => session, fetchFn });
  const requested = (await relay.requestMagicLink(email)) as { devToken?: string };
  expect(typeof requested.devToken).toBe("string");
  const label: DeviceLabel = { name: deviceId, platform: "macos" };
  const verification = client.devices
    ? await client.modules.connect.verifySignInToken(relay, requested.devToken!, label)
    : await client.modules.connect.verifySignInToken(relay, requested.devToken!);
  expect(verification.email).toBe(email);
  session = verification.session;
  const kdf = { kdfParams: client.modules.kit.TEST_KDF };
  // v0.7.1 takes the secret as `{ kind, ... }` (a recovery key may stand in
  // for the passphrase) and returns an object; earlier releases take the
  // passphrase and return the key. v0.7.1 is also the release that added
  // `NoAccountKeysError`, which tells the two apart.
  const established =
    client.modules.connect.NoAccountKeysError === undefined
      ? ((await client.modules.connect.establishEncryption(relay, verification, PASSPHRASE, kdf)) as string)
      : (
          (await client.modules.connect.establishEncryption(
            relay,
            verification,
            { kind: "passphrase", passphrase: PASSPHRASE },
            kdf,
          )) as { masterKeyBase64: string }
        ).masterKeyBase64;
  const key = client.modules.envelope.fromBase64(established);
  const store = client.modules.kit.fakeDevice();
  store.controls.deviceId = deviceId;
  const engine = client.modules.kit.engineFor(store, relay, key, { batchSize: 2, ...engineOptions });
  return {
    client,
    relay,
    verification,
    key,
    store,
    engine,
    signOut: () => {
      session = null;
    },
  };
}

let clock = Date.UTC(2026, 11, 1);
function events(device: Device, count: number, label: string): PlainEvent[] {
  return Array.from({ length: count }, (_, i) => {
    clock += 1000;
    const event = device.client.modules.kit.plain(
      `${label}-${i}`,
      clock,
      device.store.controls.deviceId,
      `${label} ${i}`,
    );
    device.store.commitLocal(event);
    return event;
  });
}

const ids = (device: Device) => device.store.applied.map((event) => event.id).sort();

function bytesOf(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => (i * 31 + seed) % 251);
}

/** Every blob the device uploaded is confirmed, none failed or refused. */
function expectBlobsSynced(device: Device, keys: string[]) {
  for (const key of keys) expect([key, device.store.blobStates.get(key)]).toEqual([key, "synced"]);
}

/** The relay's 401, as each release's client reports it. */
async function expectSignedOut(call: Promise<unknown>) {
  const error = (await call.then(
    () => null,
    (caught: unknown) => caught,
  )) as { status?: number } | null;
  expect(error?.status).toBe(401);
}

// Every release's `AccountResponse`: the fields its settings and plan screens
// read. Later releases added fields (`recordBytesUsed`); a field this list
// holds may never go away or change type.
function expectAccountShape(account: Record<string, unknown>, email: string) {
  expect(typeof account.accountId).toBe("string");
  expect(account.email).toBe(email);
  expect(typeof account.keys).toBe("object");
  expect(typeof account.blobBytesUsed).toBe("number");
  expect(["free", "sync", "pro", "max", "staff"]).toContain(account.tier as string);
  expect(account.tierExpiresAtMs === null || typeof account.tierExpiresAtMs === "number").toBe(true);
  expect(typeof account.eventsUsed).toBe("number");
  expect(typeof account.aiCreditsUsed).toBe("number");
  expect(typeof account.hasBilling).toBe("boolean");
  const limits = account.limits as Record<string, unknown>;
  for (const field of ["maxBlobBytes", "maxAccountBlobBytes", "maxAccountEvents", "aiMonthlyCredits"]) {
    expect([field, limits[field] === null || typeof limits[field] === "number"]).toEqual([field, true]);
  }
}

describe(`${OLD.name} client ↔ ${RELAY_NAME}`, () => {
  test("sets the account's passphrase, which a device on this build opens, and opens one this build set", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const first = await signIn(OLD, relay, email, "old-first");
    const second = await signIn(NEW, relay, email, "new-second");
    expect(second.key).toEqual(first.key);

    const other = relayHarness.makeRelay();
    const otherEmail = freshEmail();
    const newFirst = await signIn(NEW, other, otherEmail, "new-first");
    const oldSecond = await signIn(OLD, other, otherEmail, "old-second");
    expect(oldSecond.key).toEqual(newFirst.key);
  });

  test("pushes and pulls event pages with a device on this build and one on its own release", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const old = await signIn(OLD, relay, email, "old-a");
    const peer = await signIn(OLD, relay, email, "old-b");
    const current = await signIn(NEW, relay, email, "new-c");

    const written = events(old, 9, "old");
    await old.engine.syncOnce();
    expect(old.store.outbox).toEqual([]);
    expect(old.store.failed.size).toBe(0);

    await peer.engine.syncOnce();
    await current.engine.syncOnce();
    for (const device of [peer, current]) {
      expect(ids(device)).toEqual(written.map((event) => event.id).sort());
    }

    const answered = events(current, 5, "new");
    await current.engine.syncOnce();
    for (const device of [old, peer]) await device.engine.syncOnce();
    const everything = [...written, ...answered].map((event) => event.id).sort();
    for (const device of [old, peer, current]) {
      expect(ids(device)).toEqual(everything);
    }

    // A second cycle with nothing new brings nothing twice.
    for (const device of [old, peer, current]) await device.engine.syncOnce();
    for (const device of [old, peer, current]) expect(ids(device)).toEqual(everything);
  });

  test("uploads files whole and in parts that this build downloads, and downloads this build's", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    // Parts of 1 KiB, so a 5 KiB file travels as five.
    const old = await signIn(OLD, relay, email, "old-a", { blobChunkBytes: 1024 });
    const peer = await signIn(OLD, relay, email, "old-b", { blobChunkBytes: 1024 });
    const current = await signIn(NEW, relay, email, "new-c", { blobChunkBytes: 1024 });

    const oldFiles = new Map([
      ["cover:old-book", bytesOf(300, 1)],
      ["bookfile:old-book", bytesOf(5 * 1024 + 17, 2)],
    ]);
    for (const [key, bytes] of oldFiles) old.store.putLocalBlob(key, bytes);
    await old.engine.syncOnce();
    expectBlobsSynced(old, [...oldFiles.keys()]);

    const newFiles = new Map([
      ["userfont:new-font", bytesOf(200, 3)],
      ["bookfile:new-book", bytesOf(4 * 1024 + 5, 4)],
    ]);
    for (const [key, bytes] of newFiles) current.store.putLocalBlob(key, bytes);
    await current.engine.syncOnce();
    expectBlobsSynced(current, [...newFiles.keys()]);

    for (const device of [old, peer, current]) {
      for (const [key, bytes] of [...oldFiles, ...newFiles]) {
        if (device.store.blobs.has(key)) continue;
        expect([key, await device.engine.fetchBlob(key)]).toEqual([key, "fetched"]);
        expect(device.store.blobs.get(key)).toEqual(bytes);
      }
    }

    // A release that deletes a file it released: the relay forgets it for
    // every device, and its bytes leave the account's storage.
    const before = (await old.relay.account()).blobBytesUsed as number;
    await old.relay.deleteBlob("bookfile:old-book");
    expect(await old.relay.getBlob("bookfile:old-book")).toBeNull();
    expect((await old.relay.account()).blobBytesUsed as number).toBeLessThan(before);
    current.store.blobs.delete("bookfile:old-book");
    expect(await current.engine.fetchBlob("bookfile:old-book")).toBe("absent");
  });

  test("publishes a checkpoint a device of its release restores; a device on another schema pulls the log", async () => {
    if (!OLD.checkpoints) {
      console.info(`${OLD.name} predates checkpoints; nothing to publish or restore`);
      return;
    }
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const publishEveryCycle = { checkpointPublish: { minEvents: 1, everyEvents: 1, retryMs: 0 } };
    const old = await signIn(OLD, relay, email, "old-a", publishEveryCycle);
    const written = events(old, 6, "old");
    await old.engine.syncOnce();
    // The cycle that pushed is not mailbox-exact; the next one publishes.
    await old.engine.syncOnce();
    expect(old.store.checkpoints!.some((c) => c.origin === "publish" && c.published)).toBe(true);
    const meta = await old.relay.latestSnapshot!(old.store.controls.schemaVersion);
    expect(meta?.frontierSeq).toBe(written.length);

    const joining = await signIn(OLD, relay, email, "old-b");
    await joining.engine.syncOnce();
    expect(joining.store.checkpoints!.some((c) => c.origin === "bootstrap" && c.blobKey === meta!.blobKey)).toBe(true);
    expect(ids(joining)).toEqual(written.map((event) => event.id).sort());

    // Releases differ in schema: a device on this build never adopts the
    // release's checkpoint, and reads the same history from the log.
    const current = await signIn(NEW, relay, email, "new-c");
    current.store.controls.schemaVersion = old.store.controls.schemaVersion + 1;
    await current.engine.syncOnce();
    expect(current.store.checkpoints!.some((c) => c.origin === "bootstrap")).toBe(false);
    expect(ids(current)).toEqual(written.map((event) => event.id).sort());
  });

  test("re-verifies an adopted library against the relay without sending it twice", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const old = await signIn(OLD, relay, email, "old-a");
    if (!old.store.adoptOtherAccount) {
      console.info(`${OLD.name} predates verification; an adopted library is pushed whole`);
      return;
    }
    const written = events(old, 4, "old");
    await old.engine.syncOnce();
    old.store.adoptOtherAccount();
    events(old, 1, "after");
    await old.engine.syncOnce();
    expect(old.store.unverified!.size).toBe(0);
    expect(old.store.outbox).toEqual([]);
    const current = await signIn(NEW, relay, email, "new-b");
    await current.engine.syncOnce();
    expect(current.store.applied).toHaveLength(written.length + 1);
  });

  test("reads the account, its quota and the doorbell ticket, lists devices, and is signed out", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const old = await signIn(OLD, relay, email, "old-a");
    const current = await signIn(NEW, relay, email, "new-b");
    old.store.putLocalBlob("cover:quota", bytesOf(1000, 5));
    await old.engine.syncOnce();

    expectAccountShape(await old.relay.account(), email);
    expect((await old.relay.watchTicket()).length).toBeGreaterThan(0);
    if (old.relay.blobQuota) {
      const quota = await old.relay.blobQuota();
      expect(quota.usedBytes).toBeGreaterThan(0);
      expect(quota.maxBytes === null || typeof quota.maxBytes === "number").toBe(true);
    }

    if (OLD.devices) {
      const listed = await old.relay.listDevices!();
      expect(listed.map((device) => device.name ?? "").sort()).toEqual(["new-b", "old-a"]);
      expect(listed.find((device) => device.current)?.name).toBe("old-a");
      const renamed = await old.relay.labelCurrentDevice!({ name: "old-renamed", platform: "macos" });
      expect(renamed.name).toBe("old-renamed");
      const other = listed.find((device) => !device.current)!;
      await old.relay.signOutDevice!(other.id);
      await expectSignedOut(current.relay.account());
    } else {
      // A release without the device list still shows in this build's list.
      const listed = await current.relay.listDevices!();
      expect(listed).toHaveLength(2);
    }

    await old.relay.logout();
    await expectSignedOut(old.relay.account());
  });

  test("an event too large for one record: a release that predates v2 refuses it and merges nothing", async () => {
    const relay = relayHarness.makeRelay();
    const email = freshEmail();
    const old = await signIn(OLD, relay, email, "old-a");
    const current = await signIn(NEW, relay, email, "new-b");
    const before = events(current, 2, "small");
    clock += 1000;
    const large = current.client.modules.kit.plain("large", clock, "new-b", "x".repeat(96 * 1024));
    current.store.commitLocal(large);
    await current.engine.syncOnce();
    expect(current.store.outbox).toEqual([]);

    if (OLD.largeEvents) {
      await old.engine.syncOnce();
      expect(ids(old)).toEqual([...before.map((event) => event.id), "large"].sort());
      expect(old.store.applied.find((event) => event.id === "large")).toEqual(large);
      return;
    }
    // docs/architecture/sync-engine.md: a client before v2 refuses the
    // reference record loudly and merges no half event; it resumes from the
    // same place once it updates.
    const outcome = await old.engine.syncOnce().then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(outcome)).toContain("unsupported event envelope version 2");
    expect(old.store.applied.some((event) => event.id === "large")).toBe(false);
    expect(old.store.cursorValue()).toBeLessThan(before.length + 1);
  });
});
