import { afterEach, expect, test } from "bun:test";
import type { PluginMetadataProvider } from "@read-aware/plugin-types";
import { listMetadataProviders } from "../state/contributions";
import { registerPluginMetadataProvider } from "./plugin-metadata-provider";

const registrations: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const registration of registrations.splice(0)) registration.dispose();
});

const book = { id: "b1", title: "Dune", authors: ["Frank Herbert"], identifiers: [] };

/** The grant used by most tests reaches every book; one test narrows it. */
let assertBook = (_bookId: string) => {};

function register(provider: Partial<PluginMetadataProvider>, signal = new AbortController().signal) {
  const registration = registerPluginMetadataProvider(
    "douban",
    { name: "Douban", lookup: async () => ({}), ...provider } as PluginMetadataProvider,
    signal,
    assertBook,
  );
  registrations.push(registration);
  return registration;
}

test("declared fields take the plugin's namespace; lookups are checked against it", async () => {
  register({
    fields: [{ key: "rating", label: { default: "Douban rating" }, type: "rating", max: 10 }],
    automatic: true,
    lookup: async () => ({ "douban.rating": 8.6, publisher: "  Ace  ", description: null as never }),
  });
  const [provider] = listMetadataProviders();
  expect(provider).toMatchObject({
    pluginId: "douban",
    automatic: true,
    fields: [{ key: "douban.rating", type: "rating", max: 10 }],
  });
  // Values are normalized like the host's own; an empty value is simply absent.
  expect(await provider!.lookup(book, new AbortController().signal)).toEqual({
    "douban.rating": 8.6,
    publisher: "Ace",
  });
});

test("a provider cannot write another provider's fields or return a non-object", async () => {
  register({ lookup: async () => ({ "goodreads.rating": 4 }) });
  await expect(listMetadataProviders()[0]!.lookup(book, new AbortController().signal)).rejects.toMatchObject({
    code: "library/invalid-metadata",
  });
  registrations.splice(0).forEach((registration) => registration.dispose());
  register({ lookup: async () => [] as never });
  await expect(listMetadataProviders()[0]!.lookup(book, new AbortController().signal)).rejects.toMatchObject({
    code: "plugin/service-result-invalid",
  });
});

test("malformed declarations are refused at registration", () => {
  expect(() => register({ fields: [{ key: "bad key", label: "x", type: "text" }] })).toThrow();
  expect(() => register({ fields: [{ key: "a", label: "x", type: "colour" as never }] })).toThrow();
  expect(() => register({ fields: [{ key: "a", label: "x", type: "rating", max: 0 }] })).toThrow();
  expect(() => register({ lookup: undefined as never })).toThrow();
});

test("a lookup the host stops waiting for is abandoned", async () => {
  register({ lookup: () => new Promise(() => {}) });
  const stop = new AbortController();
  const pending = listMetadataProviders()[0]!.lookup(book, stop.signal);
  stop.abort(new Error("timed out"));
  await expect(pending).rejects.toThrow("timed out");
});

test("a book-scoped plugin's provider is not told about other books", async () => {
  let lookedUp = false;
  assertBook = (bookId) => {
    if (bookId !== "granted") throw Object.assign(new Error("denied"), { code: "plugin/object-access-denied" });
  };
  try {
    register({
      lookup: async () => {
        lookedUp = true;
        return {};
      },
    });
    const [provider] = listMetadataProviders();
    expect(provider!.covers("granted")).toBe(true);
    expect(provider!.covers("b1")).toBe(false);
    await expect(provider!.lookup(book, new AbortController().signal)).rejects.toThrow("denied");
    expect(lookedUp).toBe(false);
  } finally {
    assertBook = () => {};
  }
});

test("a retired activation's provider answers nothing", async () => {
  const lifetime = new AbortController();
  register({ lookup: async () => ({ publisher: "Ace" }) }, lifetime.signal);
  const [provider] = listMetadataProviders();
  lifetime.abort();
  await expect(provider!.lookup(book, new AbortController().signal)).rejects.toMatchObject({
    code: "plugin/service-unavailable",
  });
});

test("a provider that finds covers hands over bytes, or null for none, within the size cap", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  let answer: unknown = { bytes: png.buffer };
  register({ lookupCover: async () => answer as never });
  const provider = listMetadataProviders()[0]!;
  const signal = new AbortController().signal;
  expect(await provider.lookupCover!(book, signal)).toEqual(png);
  answer = null;
  expect(await provider.lookupCover!(book, signal)).toBeNull();
  for (const bad of [
    {},
    "https://example.org/cover.jpg",
    { bytes: new Uint8Array(0) },
    { bytes: new ArrayBuffer(10 * 1024 * 1024 + 1) },
  ]) {
    answer = bad;
    await expect(provider.lookupCover!(book, signal)).rejects.toMatchObject({ code: "plugin/service-result-invalid" });
  }
});

test("a provider without covers has no cover lookup, and a malformed one is refused", () => {
  register({});
  expect(listMetadataProviders()[0]!.lookupCover).toBeUndefined();
  expect(() => register({ lookupCover: "yes" as never })).toThrow();
});

test("a book-scoped plugin is not asked for another book's cover", async () => {
  let asked = false;
  assertBook = (bookId) => {
    if (bookId !== "granted") throw Object.assign(new Error("denied"), { code: "plugin/object-access-denied" });
  };
  try {
    register({
      lookupCover: async () => {
        asked = true;
        return null;
      },
    });
    await expect(listMetadataProviders()[0]!.lookupCover!(book, new AbortController().signal)).rejects.toMatchObject({
      code: "plugin/object-access-denied",
    });
    expect(asked).toBe(false);
  } finally {
    assertBook = () => {};
  }
});
