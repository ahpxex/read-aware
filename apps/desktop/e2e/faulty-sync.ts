/**
 * Devices syncing through a ReadAware account over a network the test
 * breaks: a `LocalRelay` on an address of its own, and the fault proxy
 * (fault-proxy.ts) in front of it with one lane per device. Each device is
 * launched with its lane as its relay, so faults, an offline device and
 * crashes (crash.ts) hit one device at a time. Because the relay is not on
 * `E2E_RELAY_ORIGIN`, these suites run beside `sync-account.e2e.ts` and each
 * other.
 *
 * Also here: what a device's library holds, read through the app's own
 * commands, to tell that devices converged (`expectConverged`).
 */
import { expect as assert } from "bun:test";
import { type App, expect, type LaunchedApp } from "@ahpx/understudy";
import { crashAndRelaunch } from "./crash";
import { FaultProxy, type ProxyLane } from "./fault-proxy";
import { freeOrigin, LocalRelay } from "./local-relay";
import { launchReadAware, type ReadAwareLaunchOptions } from "./readaware";
import { type ConnectRelayOptions, connectRelayAccount, SYNCED, syncNow, syncStatus } from "./sync";
import { closeSettings, openSettings } from "./ui";

export const dataAndSync = (app: App) => openSettings(app, "Data & Sync");
export const accountPage = (app: App) => openSettings(app, "Account");

/** One device: its app (a crash or a restart replaces it) and its lane of the proxy. */
export class Device {
  constructor(
    readonly name: string,
    public app: LaunchedApp,
    readonly lane: ProxyLane,
  ) {}

  /** Signs in to the account and connects, as `connectRelayAccount` does. */
  async connect(account: "new" | "existing", options?: ConnectRelayOptions): Promise<void> {
    await connectRelayAccount(this.app, account, { account: accountPage, sync: dataAndSync }, options);
  }

  /** Kills the app outright and starts it again on its profile. */
  async crashAndRelaunch(): Promise<void> {
    this.app = await crashAndRelaunch(this.app);
  }

  /** Quits the app as a reader does and opens it again. */
  async restart(): Promise<void> {
    this.app = await this.app.restart();
  }

  /** Presses Sync now until nothing waits to send. */
  async syncNow(): Promise<void> {
    await syncNow(this.app, dataAndSync);
  }

  /** Waits until Data & Sync says the last sync finished with nothing left to send. */
  async expectSynced(timeout = 60_000): Promise<void> {
    const settings = await dataAndSync(this.app);
    await expect(syncStatus(this.app, settings)).toHaveText(SYNCED, { timeout });
    await closeSettings(this.app);
  }
}

/** A relay on its own address with the fault proxy in front of it. */
export class FaultyRelay {
  readonly devices: Device[] = [];

  private constructor(
    readonly relay: LocalRelay,
    readonly proxy: FaultProxy,
  ) {}

  static async start(): Promise<FaultyRelay> {
    const relay = await LocalRelay.start({ origin: await freeOrigin() });
    return new FaultyRelay(relay, FaultProxy.start(relay.origin));
  }

  /** Launches a device whose relay is a lane of its own. */
  async device(name: string, options: Omit<ReadAwareLaunchOptions, "relay"> = {}): Promise<Device> {
    const lane = this.proxy.lane(name);
    const device = new Device(name, await launchReadAware({ ...options, relay: lane.origin }), lane);
    this.devices.push(device);
    return device;
  }

  /** Launches several devices at once. */
  async devicesOf(...specs: Array<[string, Omit<ReadAwareLaunchOptions, "relay">?]>): Promise<Device[]> {
    return Promise.all(specs.map(([name, options]) => this.device(name, options)));
  }

  async stop(): Promise<void> {
    // One app failing to close must not keep the others, the proxy and the
    // relay running; its error still fails the suite below.
    const closed = await Promise.allSettled(this.devices.map((device) => device.app.close()));
    this.proxy.stop();
    await this.relay.stop();
    const failed = closed.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/**
 * What a library holds, as its own commands read it: books with what the
 * reader set on them, and every highlight, note, bookmark and collection.
 * Ids are part of it, so a duplicated record shows as a difference.
 */
export interface LibraryState {
  books: Array<{
    id: string;
    title: string;
    author: string | null;
    starred: boolean;
    rating: number | null;
    tags: string[];
    collection: string | null;
  }>;
  annotations: Array<{
    id: string;
    bookId: string;
    type: string;
    text: string | null;
    content: string | null;
    color: string | null;
  }>;
  bookmarks: Array<{ id: string; bookId: string; name: string }>;
  collections: Array<{ id: string; name: string }>;
}

interface LibraryBookRow {
  id: string;
  title: string;
  author?: string | null;
  starred?: boolean;
  rating?: number | null;
  tags?: string[];
  collectionId?: string | null;
}

export async function libraryState(app: App): Promise<LibraryState> {
  const [books, collections, annotations, bookmarks] = await Promise.all([
    app.invoke<LibraryBookRow[]>("library_load"),
    app.invoke<Array<{ id: string; name: string }>>("library_list_collections"),
    app.invoke<
      Array<{
        id: string;
        bookId: string;
        type: string;
        text?: string | null;
        content?: string | null;
        color?: string | null;
      }>
    >("annotations_list", {}),
    app.invoke<Array<{ id: string; bookId: string; name: string }>>("bookmarks_list", {}),
  ]);
  const names = new Map(collections.map(({ id, name }) => [id, name]));
  const byId = <T extends { id: string }>(rows: T[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
  return {
    books: byId(
      books.map((book) => ({
        id: book.id,
        title: book.title,
        author: book.author ?? null,
        starred: book.starred === true,
        rating: book.rating ?? null,
        tags: [...(book.tags ?? [])].sort(),
        collection: book.collectionId ? (names.get(book.collectionId) ?? book.collectionId) : null,
      })),
    ),
    annotations: byId(
      annotations.map((row) => ({
        id: row.id,
        bookId: row.bookId,
        type: row.type,
        text: row.text ?? null,
        content: row.content ?? null,
        color: row.color ?? null,
      })),
    ),
    bookmarks: byId(bookmarks.map(({ id, bookId, name }) => ({ id, bookId, name }))),
    collections: byId(collections.map(({ id, name }) => ({ id, name }))),
  };
}

/** What waits to leave the device: changes, files, and records the relay has not confirmed. */
export async function outbox(
  app: App,
): Promise<{ events: number; blobs: number; unverifiedEvents: number; unverifiedBlobs: number }> {
  return app.invoke("sync_outbox_counts");
}

/**
 * Waits until every device has nothing left to send and all hold the same
 * library, then checks that each one's projections equal a replay of its own
 * log. Devices sync by themselves (the doorbell); `nudge` is pressed on every
 * device between looks when the scenario syncs only on request (WebDAV).
 */
export async function expectConverged(
  devices: Device[],
  options: { timeout?: number; nudge?: (device: Device) => Promise<void> } = {},
): Promise<LibraryState> {
  const timeout = options.timeout ?? 120_000;
  const deadline = Date.now() + timeout;
  let states: LibraryState[] = [];
  for (;;) {
    if (options.nudge) for (const device of devices) await options.nudge(device);
    const waiting = await Promise.all(devices.map((device) => outbox(device.app)));
    // A device that started from the account's checkpoint fetches the log
    // before it in the background; its replay is checked once that is done.
    const backfilling = await Promise.all(devices.map((device) => device.app.invoke("sync_backfill_status")));
    states = await Promise.all(devices.map((device) => libraryState(device.app)));
    const settled =
      waiting.every((counts) => counts.events === 0 && counts.blobs === 0) &&
      backfilling.every((status) => status === null);
    const same = states.every((state) => JSON.stringify(state) === JSON.stringify(states[0]));
    if (settled && same) break;
    if (Date.now() > deadline) {
      const report = devices.map(
        (device, index) => `${device.name}: ${JSON.stringify(waiting[index])}\n${JSON.stringify(states[index])}`,
      );
      throw new Error(`The devices did not converge within ${timeout} ms:\n${report.join("\n")}`);
    }
    await Bun.sleep(1_000);
  }
  for (const device of devices) {
    const report = await device.app.invoke<{ consistent: boolean; drift: unknown }>("verify_projections");
    assert(
      report.consistent,
      `${device.name}: projections differ from a replay of its log: ${JSON.stringify(report.drift)}`,
    ).toBe(true);
  }
  return states[0]!;
}

/** A change as the app's domain commits it: an event type and its payload. */
export interface DomainDraft {
  type: string;
  payload: Record<string, unknown>;
}

/**
 * Commits changes on a device through the app's own domain seam, one by one,
 * as its commands do: the native side validates each as a local write, stamps
 * it and queues it for sync. A refused change throws.
 */
export async function commit(app: App, ...drafts: DomainDraft[]): Promise<void> {
  await app.evaluate(
    async ({ module, drafts }) => {
      type Events = { commitDomainEvents(draft: { type: string; payload: Record<string, unknown> }): Promise<unknown> };
      const { commitDomainEvents } = (await import(module)) as Events;
      for (const draft of drafts) await commitDomainEvents(draft);
    },
    { module: "/src/platform/domain-events.ts", drafts },
    { timeout: 60_000 },
  );
}

/** The ids of the books on `app`'s shelf with this title. */
export async function bookIds(app: App, title: string | RegExp): Promise<string[]> {
  const books = await app.invoke<Array<{ id: string; title: string }>>("library_load");
  const named = (candidate: string) => (typeof title === "string" ? candidate === title : title.test(candidate));
  return books.filter((book) => named(book.title)).map((book) => book.id);
}
