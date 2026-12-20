/**
 * The account's device list: every session is one signed-in device, named by
 * the label it gave itself. Any device lists the others and may sign one out
 * — never a device of another account — and a signed-out device loses its
 * session, its tickets and its doorbell at once.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { AccountDevice } from "@read-aware/core";
import { del, get, login, makeRelay, post, put } from "./harness";

type Handle = (req: Request) => Promise<Response>;

const MAC = { name: "Reader's MacBook Pro", platform: "macos" } as const;
const PHONE = { name: "iPhone", platform: "ios" } as const;

async function devices(handle: Handle, session: string): Promise<AccountDevice[]> {
  const res = await handle(get("/v1/devices", session));
  expect(res.status).toBe(200);
  return ((await res.json()) as { devices: AccountDevice[] }).devices;
}

async function deviceToken(handle: Handle, email: string): Promise<string> {
  const requested = await handle(post("/v1/auth/request", { email }));
  return ((await requested.json()) as { devToken: string }).devToken;
}

describe("the device list", () => {
  test("lists each signed-in device by the label it gave at sign-in, marking the one asking", async () => {
    const relay = makeRelay();
    const mac = await login(relay.handle, "reader@example.com", MAC);
    relay.advance(60_000);
    const phone = await login(relay.handle, "reader@example.com", PHONE);

    const seenByMac = await devices(relay.handle, mac.session);
    expect(seenByMac).toHaveLength(2);
    // Most recently seen first: the phone signed in last.
    expect(seenByMac.map(({ name, platform, current }) => ({ name, platform, current }))).toEqual([
      { name: "iPhone", platform: "ios", current: false },
      { name: "Reader's MacBook Pro", platform: "macos", current: true },
    ]);
    for (const device of seenByMac) {
      expect(device.id).toMatch(/^[0-9a-f]{32}$/);
      expect(device.lastSeenAt).toBe(device.createdAt);
    }
    // The id is public; the session credential never appears in the list.
    expect(JSON.stringify(seenByMac)).not.toContain(mac.session);
    expect(JSON.stringify(seenByMac)).not.toContain(phone.session);

    const seenByPhone = await devices(relay.handle, phone.session);
    expect(seenByPhone.find((device) => device.current)?.name).toBe("iPhone");
  });

  test("a sign-in without a label lists the device unnamed", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com");
    expect(await devices(relay.handle, session)).toMatchObject([{ name: null, platform: null, current: true }]);
  });

  test("a malformed label is refused before the sign-in token is spent", async () => {
    const relay = makeRelay();
    const token = await deviceToken(relay.handle, "reader@example.com");
    for (const device of [
      { name: "Mac", platform: "beos" },
      { name: 42, platform: "macos" },
      { platform: "macos" },
      { name: "x".repeat(257), platform: "macos" },
      "macos",
      null,
    ]) {
      expect((await relay.handle(post("/v1/auth/verify", { token, device }))).status).toBe(400);
    }
    // The token still works: nothing was consumed by the refusals.
    expect((await relay.handle(post("/v1/auth/verify", { token, device: MAC }))).status).toBe(200);
  });

  test("names are stored without hidden characters, collapsed and bounded", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com", {
      name: "  Reader\u200b's\n\tPhone\u202e  ",
      platform: "android",
    });
    expect((await devices(relay.handle, session))[0]?.name).toBe("Reader's Phone");

    const long = await login(relay.handle, "long@example.com", { name: "书".repeat(100), platform: "linux" });
    expect((await devices(relay.handle, long.session))[0]?.name).toBe("书".repeat(64));

    // Nothing visible left: unnamed, still on its platform.
    const blank = await login(relay.handle, "blank@example.com", { name: "\u200b \u2060", platform: "windows" });
    expect((await devices(relay.handle, blank.session))[0]).toMatchObject({ name: null, platform: "windows" });
  });

  test("a device that signed in unnamed labels itself later", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com");
    const labelled = await relay.handle(put("/v1/devices/current", { name: "Study PC", platform: "windows" }, session));
    expect(labelled.status).toBe(200);
    expect(((await labelled.json()) as { device: AccountDevice }).device).toMatchObject({
      name: "Study PC",
      platform: "windows",
      current: true,
    });
    expect(await devices(relay.handle, session)).toMatchObject([{ name: "Study PC", platform: "windows" }]);

    expect((await relay.handle(put("/v1/devices/current", { name: "Study PC" }, session))).status).toBe(400);
    expect((await relay.handle(put("/v1/devices/current", { name: "PC", platform: "dos" }, session))).status).toBe(400);
    expect((await relay.handle(put("/v1/devices/current", MAC, "not-a-session"))).status).toBe(401);
    expect(await devices(relay.handle, session)).toMatchObject([{ name: "Study PC", platform: "windows" }]);
  });

  test("the list and labelling need a session", async () => {
    const relay = makeRelay();
    expect((await relay.handle(get("/v1/devices"))).status).toBe(401);
    expect((await relay.handle(get("/v1/devices", "not-a-session"))).status).toBe(401);
  });

  test("last activity is written at most once a quarter hour per device", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com", MAC);
    const [device] = await devices(relay.handle, session);
    const signedIn = device!.createdAt;

    // Inside the window: requests leave the stored time alone.
    relay.advance(14 * 60_000);
    await relay.handle(get("/v1/account", session));
    expect(relay.sessionRow(device!.id)?.last_seen_at).toBe(signedIn);

    // Past it: the next request records itself, and the window restarts.
    relay.advance(2 * 60_000);
    await relay.handle(get("/v1/account", session));
    const touched = relay.sessionRow(device!.id)?.last_seen_at;
    expect(Date.parse(touched!) - Date.parse(signedIn)).toBe(16 * 60_000);
    relay.advance(60_000);
    await relay.handle(get("/v1/account", session));
    expect(relay.sessionRow(device!.id)?.last_seen_at).toBe(touched!);
    expect((await devices(relay.handle, session))[0]?.lastSeenAt).toBe(touched!);
  });
});

describe("signing a device out", () => {
  test("ends that device's session, and only that one", async () => {
    const relay = makeRelay();
    const mac = await login(relay.handle, "reader@example.com", MAC);
    const phone = await login(relay.handle, "reader@example.com", PHONE);
    const phoneId = (await devices(relay.handle, mac.session)).find((device) => !device.current)!.id;

    expect((await relay.handle(del(`/v1/devices/${phoneId}`, mac.session))).status).toBe(204);
    expect((await relay.handle(get("/v1/account", phone.session))).status).toBe(401);
    expect((await relay.handle(post("/v1/events/watch-ticket", {}, phone.session))).status).toBe(401);
    expect((await relay.handle(get("/v1/account", mac.session))).status).toBe(200);
    expect(await devices(relay.handle, mac.session)).toMatchObject([{ name: MAC.name, current: true }]);
    // Again: the device is gone.
    expect((await relay.handle(del(`/v1/devices/${phoneId}`, mac.session))).status).toBe(404);
  });

  test("closes the device's doorbell and spends the tickets it already holds", async () => {
    const relay = makeRelay();
    const mac = await login(relay.handle, "reader@example.com", MAC);
    const phone = await login(relay.handle, "reader@example.com", PHONE);
    const phoneId = (await devices(relay.handle, mac.session)).find((device) => !device.current)!.id;
    const macId = (await devices(relay.handle, mac.session)).find((device) => device.current)!.id;

    const ticketFor = async (session: string) =>
      ((await (await relay.handle(post("/v1/events/watch-ticket", {}, session))).json()) as { ticket: string }).ticket;
    // The open socket belongs to the phone's session...
    expect(
      (await relay.handle(get(`/v1/events/watch?ticket=${encodeURIComponent(await ticketFor(phone.session))}`))).status,
    ).toBe(200);
    expect(relay.watchSessions).toEqual([phoneId]);
    // ...and it holds a ticket for its next reconnect, and a billing ticket.
    const unused = await ticketFor(phone.session);
    expect((await relay.handle(post("/v1/billing/ticket", {}, phone.session))).status).toBe(200);
    expect(relay.ticketRows(phoneId)).toBe(2);

    expect((await relay.handle(del(`/v1/devices/${phoneId}`, mac.session))).status).toBe(204);
    expect(relay.watchDrops).toEqual([phoneId]);
    expect((await relay.handle(get(`/v1/events/watch?ticket=${encodeURIComponent(unused)}`))).status).toBe(401);
    expect(relay.watchOpens).toHaveLength(1);
    expect(relay.ticketRows(phoneId)).toBe(0);

    // The device that stayed keeps its doorbell.
    expect(
      (await relay.handle(get(`/v1/events/watch?ticket=${encodeURIComponent(await ticketFor(mac.session))}`))).status,
    ).toBe(200);
    expect(relay.watchSessions).toEqual([phoneId, macId]);
  });

  test("signing out the asking device is a logout", async () => {
    const relay = makeRelay();
    const mac = await login(relay.handle, "reader@example.com", MAC);
    const phone = await login(relay.handle, "reader@example.com", PHONE);
    const macId = (await devices(relay.handle, mac.session)).find((device) => device.current)!.id;
    expect((await relay.handle(del(`/v1/devices/${macId}`, mac.session))).status).toBe(204);
    expect((await relay.handle(get("/v1/account", mac.session))).status).toBe(401);
    expect(relay.watchDrops).toEqual([macId]);
    expect(await devices(relay.handle, phone.session)).toMatchObject([{ name: PHONE.name, current: true }]);
  });

  test("logout removes the device from the list and closes its doorbell", async () => {
    const relay = makeRelay();
    const mac = await login(relay.handle, "reader@example.com", MAC);
    const phone = await login(relay.handle, "reader@example.com", PHONE);
    const phoneId = (await devices(relay.handle, phone.session)).find((device) => device.current)!.id;
    expect((await relay.handle(post("/v1/auth/logout", {}, phone.session))).status).toBe(204);
    expect(relay.watchDrops).toEqual([phoneId]);
    expect(await devices(relay.handle, mac.session)).toMatchObject([{ name: MAC.name }]);
  });

  test("a device of another account can be neither listed nor signed out", async () => {
    const relay = makeRelay();
    const mine = await login(relay.handle, "reader@example.com", MAC);
    const theirs = await login(relay.handle, "other@example.com", PHONE);
    const theirId = (await devices(relay.handle, theirs.session))[0]!.id;

    expect((await devices(relay.handle, mine.session)).map((device) => device.id)).not.toContain(theirId);
    expect((await relay.handle(del(`/v1/devices/${theirId}`, mine.session))).status).toBe(404);
    expect((await relay.handle(get("/v1/account", theirs.session))).status).toBe(200);
    expect(relay.watchDrops).toEqual([]);
  });

  test("an unknown or malformed id signs nobody out", async () => {
    const relay = makeRelay();
    const { session } = await login(relay.handle, "reader@example.com", MAC);
    for (const id of ["0".repeat(32), "not-an-id", "%27%20OR%201%3D1", ""]) {
      expect((await relay.handle(del(`/v1/devices/${id}`, session))).status).toBe(404);
    }
    expect((await relay.handle(del("/v1/devices/abc", "not-a-session"))).status).toBe(401);
    expect((await relay.handle(get("/v1/account", session))).status).toBe(200);
  });
});

describe("migration 0011", () => {
  const dir = join(import.meta.dir, "../migrations");
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  test("gives every existing session a distinct id and a last-seen time", async () => {
    const db = new Database(":memory:");
    const upgrade = files.indexOf("0011_session_devices.sql");
    expect(upgrade).toBeGreaterThan(0);
    for (const name of files.slice(0, upgrade)) db.exec(await Bun.file(join(dir, name)).text());
    db.exec(
      `INSERT INTO accounts (id, email, blob_bytes_used, created_at) VALUES ('a', 'a@example.com', 0, '2026-01-01T00:00:00.000Z');
       INSERT INTO sessions (token_hash, account_id, created_at) VALUES ('h1', 'a', '2026-01-02T00:00:00.000Z');
       INSERT INTO sessions (token_hash, account_id, created_at) VALUES ('h2', 'a', '2026-01-03T00:00:00.000Z');
       INSERT INTO watch_tickets (token_hash, account_id, expires_at_ms) VALUES ('t1', 'a', 1);`,
    );
    for (const name of files.slice(upgrade)) db.exec(await Bun.file(join(dir, name)).text());

    const rows = db
      .query(`SELECT id, created_at, last_seen_at, device_name, device_platform FROM sessions ORDER BY created_at`)
      .all() as { id: string; created_at: string; last_seen_at: string; device_name: null; device_platform: null }[];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.id).toMatch(/^[0-9a-f]{32}$/);
      expect(row.last_seen_at).toBe(row.created_at);
      expect(row.device_name).toBeNull();
      expect(row.device_platform).toBeNull();
    }
    expect(rows[0]!.id).not.toBe(rows[1]!.id);
    expect(db.query(`SELECT session_id FROM watch_tickets`).get()).toEqual({ session_id: null });
  });
});
