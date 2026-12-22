/**
 * The retrieved-image cache over its native half: the device's disk cache
 * (`web_image_cache_get` / `_put`) and the shell's HTTP client answered as the
 * desktop app answers them. Bytes on disk are used only when they are one of
 * the formats and sizes the cache writes; anything else is fetched again.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eventually } from "@tests/helpers/eventually";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { cachedWebImage, prefetchWebImages } from "./web-image-cache";

const MAX_IMAGE = 4 * 1024 * 1024;
let native: NativeShell;
let served: Uint8Array;
beforeEach(() => {
  native = installNativeShell();
  served = new Uint8Array([7, 7]);
  let rid = 0;
  const bodies = new Map<number, Uint8Array[]>();
  native
    .answer("web_image_cache_put", null)
    .answer("plugin:http|fetch", () => ++rid)
    .answer("plugin:http|fetch_send", ({ rid: request }: { rid: number }) => {
      // Each chunk ends in a byte that says whether it was the last.
      bodies.set(request, [new Uint8Array([...served, 0]), new Uint8Array([1])]);
      return {
        status: 200,
        statusText: "OK",
        url: "https://images.example.org/",
        headers: [["content-type", "image/webp"]],
        rid: request,
      };
    })
    .answer("plugin:http|fetch_read_body", ({ rid: body }: { rid: number }) => bodies.get(body)!.shift()!.buffer)
    .answer("plugin:http|fetch_cancel_body", null)
    .answer("plugin:http|fetch_cancel", null);
});
afterEach(() => native.restore());

let serial = 0;
/** A source no other test asked for: images once read stay in memory. */
const source = () => `https://images.example.org/${crypto.randomUUID()}-${++serial}.png`;
const onDisk = (bytes: Uint8Array) => native.answer("web_image_cache_get", () => bytes.buffer);
const fetched = () =>
  (native.callsTo("plugin:http|fetch") as Array<{ clientConfig: { url: string } }>).map(
    (call) => call.clientConfig.url,
  );
const read = (url: string) => cachedWebImage(url, new AbortController().signal);

test("an image on disk is shown in its own format without asking the network", async () => {
  for (const [format, type] of ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].entries()) {
    onDisk(new Uint8Array([format, 40, 41]));
    const blob = await read(source());
    expect(blob.type).toBe(type);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([40, 41]);
  }
  expect(fetched()).toEqual([]);
});

test("the smallest and the largest image the cache keeps are read from disk", async () => {
  onDisk(new Uint8Array([1, 9]));
  expect((await read(source())).size).toBe(1);
  onDisk(new Uint8Array(MAX_IMAGE + 1).fill(1));
  expect((await read(source())).size).toBe(MAX_IMAGE);
  expect(fetched()).toEqual([]);
});

test("a miss, a format without bytes, an oversized entry and an unknown format are fetched from the source", async () => {
  for (const bytes of [
    new Uint8Array([]),
    new Uint8Array([1]),
    new Uint8Array(MAX_IMAGE + 2).fill(1),
    new Uint8Array([5, 40, 41]),
  ]) {
    onDisk(bytes);
    const url = source();
    const blob = await read(url);
    expect(blob.type).toBe("image/webp");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([7, 7]);
    expect(fetched().at(-1)).toBe(url);
  }
});

test("a fetched image is written to disk under the key it is looked up by, and then kept in memory", async () => {
  onDisk(new Uint8Array([]));
  const url = source();
  await read(url);
  const [lookup] = native.callsTo("web_image_cache_get") as Array<{ key: string }>;
  expect(lookup!.key).toMatch(/^[0-9a-f]{64}$/);
  await eventually(() => expect(native.callsTo("web_image_cache_put")).toHaveLength(1));
  const write = native.calls.find((call) => call.command === "web_image_cache_put")!;
  expect([...new Uint8Array(write.args as ArrayBuffer)]).toEqual([7, 7]);
  expect(write.headers).toMatchObject({ "x-image-key": lookup!.key, "x-image-mime": "image/webp" });

  await read(url);
  expect(native.callsTo("web_image_cache_get")).toHaveLength(1);
  expect(fetched()).toEqual([url]);
});

test("a disk cache that cannot be read or written costs a fetch, not the image", async () => {
  native.fail("web_image_cache_get", "db/locked", "busy").fail("web_image_cache_put", "db/locked", "busy");
  expect((await read(source())).size).toBe(2);
  await eventually(() =>
    expect(native.logs.some((line) => line.message.includes("disk cache write failed"))).toBe(true),
  );
  expect(native.logs.some((line) => line.message.includes("disk cache read failed"))).toBe(true);
});

test("images are loaded ahead for the first three different previews, by thumbnail when there is one", async () => {
  onDisk(new Uint8Array([1, 9]));
  const image = (url: string, thumbnailUrl?: string) => ({
    url,
    thumbnailUrl,
    sourceUrl: "https://example.org/",
    title: "Page",
  });
  const [first, thumb, second, third, fourth] = [source(), source(), source(), source(), source()] as const;
  prefetchWebImages([image(first, thumb), image(second), image(second), image(third), image(fourth)]);
  await eventually(() => expect(native.callsTo("web_image_cache_get")).toHaveLength(3));
  // What was loaded ahead is in memory: asking for it again reads nothing.
  for (const url of [thumb, second, third]) await read(url);
  expect(native.callsTo("web_image_cache_get")).toHaveLength(3);
  await read(fourth);
  await read(first);
  expect(native.callsTo("web_image_cache_get")).toHaveLength(5);
});
