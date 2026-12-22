/**
 * The Worker entry (`src/index.ts`) over stand-ins for its Cloudflare
 * bindings only: the relay a deployment's environment describes, and its R2
 * shelf, whose objects of every account share one bucket.
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import worker, { AccountMailbox } from "../src/index";
import { d1Over, del, get, login, migrate, post, putBytes, sealed, sqlOver, transactOver } from "./harness";

type Env = Parameters<typeof worker.fetch>[1];

/** An R2 bucket that lists `pageSize` objects at a time, as R2 pages a long listing. */
function bucket(pageSize = 2) {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  const binding: Env["BLOBS"] = {
    async put(key, value, options) {
      objects.set(key, { bytes: value, customMetadata: options?.customMetadata });
    },
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        arrayBuffer: async () => object.bytes.slice().buffer as ArrayBuffer,
        size: object.bytes.length,
        customMetadata: object.customMetadata,
      };
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { size: object.bytes.length, customMetadata: object.customMetadata } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix, cursor }) {
      const keys = [...objects.keys()]
        .filter((key) => key.startsWith(prefix) && (cursor === undefined || key > cursor))
        .sort();
      const page = keys.slice(0, pageSize);
      return {
        objects: page.map((key) => ({ key, size: objects.get(key)!.bytes.length, uploaded: new Date(0) })),
        truncated: keys.length > page.length,
        cursor: page[page.length - 1],
      };
    },
  };
  return { binding, keys: () => [...objects.keys()].sort() };
}

function deploy(vars: Partial<Env> = {}) {
  const db = new Database(":memory:");
  migrate(db);
  const mailboxes = new Map<string, AccountMailbox>();
  const shelf = bucket();
  const background: Promise<unknown>[] = [];
  const env: Env = {
    DB: d1Over(db),
    BLOBS: shelf.binding,
    MAILBOX: {
      idFromName: (name) => name,
      get(id) {
        const name = String(id);
        let object = mailboxes.get(name);
        if (!object) {
          const storage = new Database(":memory:");
          object = new AccountMailbox({
            storage: { sql: sqlOver(storage), transactionSync: transactOver(storage) },
            blockConcurrencyWhile: (fn) => void fn(),
            acceptWebSocket: () => {},
            getWebSockets: () => [],
          });
          mailboxes.set(name, object);
        }
        const target = object;
        return { fetch: (input, init) => target.fetch(new Request(input, init)) };
      },
    },
    ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
    MAGIC_LINK_ECHO: "1",
    ...vars,
  };
  const ctx = { waitUntil: (promise: Promise<unknown>) => void background.push(promise) };
  return { handle: (request: Request) => worker.fetch(request, env, ctx), shelf };
}

describe("a deployment's environment", () => {
  test("offers a provider only with both of its credentials", async () => {
    const start = async (provider: string, vars: Partial<Env>) => {
      const res = await deploy(vars).handle(get(`/v1/auth/oauth/${provider}/start`));
      return res.status === 302 ? new URL(res.headers.get("location")!).searchParams.get("client_id") : res.status;
    };
    expect(await start("google", { GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s" })).toBe("g");
    expect(await start("github", { GITHUB_CLIENT_ID: "h", GITHUB_CLIENT_SECRET: "s" })).toBe("h");
    // A provider without its secret could only ever fail after the reader consented.
    expect(await start("google", { GOOGLE_CLIENT_ID: "g" })).toBe(404);
    expect(await start("github", { GITHUB_CLIENT_ID: "h" })).toBe(404);
    expect(await start("github", { GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s" })).toBe(404);
  });

  test("never hands out a sign-in token in the response unless it is a local relay", async () => {
    const requested = async (vars: Partial<Env>) => {
      const res = await deploy(vars).handle(post("/v1/auth/request", { email: "reader@example.com" }));
      return ((await res.json()) as { devToken?: string }).devToken;
    };
    expect(await requested({ MAGIC_LINK_ECHO: "1" })).toBeString();
    expect(await requested({ MAGIC_LINK_ECHO: undefined })).toBeUndefined();
    expect(await requested({ MAGIC_LINK_ECHO: "true" })).toBeUndefined();
  });

  test("leaves the operator routes and the bundled AI off until their secrets are set", async () => {
    const { handle } = deploy();
    const { session } = await login(handle, "reader@example.com");
    expect((await handle(post("/v1/admin/tier", { email: "reader@example.com", tier: "pro" }, "guess"))).status).toBe(
      501,
    );
    expect((await handle(post("/v1/ai/chat/completions", { model: "m", messages: [] }, session))).status).toBe(501);
  });
});

describe("the R2 shelf", () => {
  test("keeps each account's blobs, and deleting an account takes all of its own and nothing else", async () => {
    const { handle, shelf } = deploy();
    const a = await login(handle, "a@example.com");
    const b = await login(handle, "b@example.com");
    // More objects than one page of the bucket's listing.
    for (const id of ["1", "2", "3", "4", "5"])
      expect(
        (await handle(putBytes(`/v1/blobs/cover%3Ab${id}`, new Uint8Array([Number(id)]), a.session))).status,
      ).toBeLessThan(300);
    await handle(putBytes("/v1/blobs/cover%3Ab1", new Uint8Array([9]), b.session));
    await handle(post("/v1/events", { events: [sealed("e1")] }, a.session));

    const read = await handle(get("/v1/blobs/cover%3Ab5", a.session));
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(new Uint8Array([5]));

    expect((await handle(del("/v1/blobs/cover%3Ab5", a.session))).status).toBeLessThan(300);
    expect((await handle(get("/v1/blobs/cover%3Ab5", a.session))).status).toBe(404);

    expect((await handle(del("/v1/account", a.session))).status).toBe(204);
    expect(shelf.keys()).toEqual([`${b.accountId}/cover:b1`]);
    const kept = await handle(get("/v1/blobs/cover%3Ab1", b.session));
    expect(new Uint8Array(await kept.arrayBuffer())).toEqual(new Uint8Array([9]));
  });
});
