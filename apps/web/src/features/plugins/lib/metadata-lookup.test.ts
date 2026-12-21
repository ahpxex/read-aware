import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PluginMetadataProvider } from "@read-aware/plugin-types";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { onAppEvent } from "@/platform/app-events";
import { registerPluginMetadataProvider } from "../runtime/plugin-metadata-provider";
import { lookUpBookMetadata } from "./metadata-lookup";

let native: NativeShell;
const registrations: Array<{ dispose(): void }> = [];

const row = libraryBookRow("b1", { title: "Dune", author: "Frank Herbert" });

beforeEach(() => {
  native = installNativeShell()
    .answer("local_device_get", { deviceId: "lookup-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("library_get_book", row)
    .answer("library_load", [row])
    .answer("library_get_book_metadata", { bookId: "b1", fields: [], tags: [], rating: null, extractedVersion: null })
    .answer("commit_events", ({ events }: { events: unknown[] }) => ({
      appended: events.length,
      applied: events.length,
    }))
    .answer("library_provide_cover", { events: [] });
});

afterEach(() => {
  for (const registration of registrations.splice(0)) registration.dispose();
  native.restore();
});

function provider(lookupCover: PluginMetadataProvider["lookupCover"]) {
  registrations.push(
    registerPluginMetadataProvider(
      "covers-test",
      { name: "Covers test", lookup: async () => ({ publisher: "Chilton" }), lookupCover },
      new AbortController().signal,
      () => {},
    ),
  );
}

const coverCalls = () => native.calls.filter((call) => call.command === "library_provide_cover");

test("a lookup records the provider's fields, then hands its cover to the host as that provider's", async () => {
  const image = new Uint8Array([0xff, 0xd8, 0xff, 1, 2]);
  provider(async (book) => {
    expect(book.title).toBe("Dune");
    return { bytes: image };
  });
  expect(await lookUpBookMetadata("covers-test", "b1")).toBe(2);
  const calls = native.calls;
  const commits = calls.filter((call) => call.command === "commit_events");
  expect(commits).toHaveLength(1);
  const [cover] = coverCalls();
  expect(cover!.headers).toEqual({ "x-book-id": "b1", "x-provider-id": "covers-test" });
  expect(Array.from(cover!.args as Uint8Array)).toEqual(Array.from(image));
  // Fields first, then the cover.
  expect(calls.indexOf(commits[0]!)).toBeLessThan(calls.indexOf(cover!));
});

test("finding no cover clears the provider's earlier one", async () => {
  provider(async () => null);
  expect(await lookUpBookMetadata("covers-test", "b1")).toBe(1);
  expect((coverCalls()[0]!.args as Uint8Array).byteLength).toBe(0);
});

test("an image the host will not keep counts as no cover, and the lookup still succeeds", async () => {
  native.answer("library_provide_cover", (bytes: Uint8Array) => {
    if (bytes.byteLength > 0) throw { code: "library/invalid-cover", message: "placeholder" };
    return { events: [] };
  });
  provider(async () => ({ bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38]) }));
  expect(await lookUpBookMetadata("covers-test", "b1")).toBe(1);
  expect(coverCalls().map((call) => (call.args as Uint8Array).byteLength)).toEqual([4, 0]);
});

test("any other failure of the cover is the lookup's failure", async () => {
  provider(async () => {
    throw Object.assign(new Error("offline"), { code: "plugin/network-failed" });
  });
  await expect(lookUpBookMetadata("covers-test", "b1")).rejects.toThrow();
  expect(coverCalls()).toHaveLength(0);
});

test("the shelf hears that the book changed, so a provider's cover shows at once", async () => {
  const changed: string[] = [];
  const stop = onAppEvent("book-changed", (event) => changed.push(event.bookId));
  try {
    provider(async () => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2]) }));
    await lookUpBookMetadata("covers-test", "b1");
    expect(changed).toEqual(["b1"]);
  } finally {
    stop();
  }
});
