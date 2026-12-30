import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { FaultProxy } from "../e2e/fault-proxy";
import { bookFacts, DEFAULT_LIBRARY, hasNeedle, makeBook, NEEDLE, writeLibrary } from "./books";
import { applyNetworkAction, parseNetworkAction } from "./network";

describe("made-up libraries", () => {
  const root = mkdtempSync(join(tmpdir(), "readaware-sandbox-books-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("a book carries its own title, author and text, the same every time", () => {
    const book = makeBook(42, DEFAULT_LIBRARY);
    expect(Bun.hash(makeBook(42, DEFAULT_LIBRARY))).toBe(Bun.hash(book));
    const files = unzipSync(book);
    expect(Object.keys(files)[0]).toBe("mimetype");
    const opf = strFromU8(files["OEBPS/book.opf"]!);
    const { title, author } = bookFacts(42, DEFAULT_LIBRARY.seed);
    expect(opf).toContain(`<dc:title>${title}</dc:title>`);
    expect(opf).toContain(`<dc:creator>${author}</dc:creator>`);
    const text = Object.entries(files)
      .filter(([name]) => name.includes("chapter-"))
      .map(([, bytes]) => strFromU8(bytes))
      .join("");
    expect(text.length).toBeGreaterThan(DEFAULT_LIBRARY.kilobytes * 1_000);
    expect(hasNeedle(42)).toBe(true);
    expect(text.split(NEEDLE)).toHaveLength(2);
  });

  test("books of one library differ, and the pictures' weight is kept", () => {
    const light = makeBook(1, DEFAULT_LIBRARY);
    expect(Bun.hash(light)).not.toBe(Bun.hash(makeBook(2, DEFAULT_LIBRARY)));
    expect(makeBook(1, { ...DEFAULT_LIBRARY, megabytes: 1 }).byteLength).toBeGreaterThan(1024 * 1024);
  });

  test("a library is written once and found again", () => {
    const written: string[] = [];
    const files = writeLibrary(root, { ...DEFAULT_LIBRARY, count: 3 }, (line) => written.push(line));
    expect(files).toHaveLength(3);
    expect(writeLibrary(root, { ...DEFAULT_LIBRARY, count: 3 }, (line) => written.push(line))).toEqual(files);
    expect(written).toHaveLength(1);
    expect(readdirSync(root)).toHaveLength(1);
    // One with a book missing is not one: it is written again.
    rmSync(files[1]!);
    expect(writeLibrary(root, { ...DEFAULT_LIBRARY, count: 3 }, (line) => written.push(line))).toEqual(files);
    expect(files.every((file) => existsSync(file))).toBe(true);
    expect(written).toHaveLength(2);
  });
});

describe("the network a device is given", () => {
  test("reads the command line's words", () => {
    expect(parseNetworkAction(["offline"])).toEqual({ kind: "offline", offline: true });
    expect(parseNetworkAction(["status", "503"])).toEqual({ kind: "fault", fault: { kind: "status", status: 503 } });
    expect(parseNetworkAction(["delay", "250"])).toEqual({ kind: "fault", fault: { kind: "delay", ms: 250 } });
    expect(parseNetworkAction(["chaos", "0.2"])).toEqual({ kind: "chaos", rate: 0.2 });
    expect(() => parseNetworkAction(["status", "200"])).toThrow("an HTTP status");
    expect(() => parseNetworkAction(["chaos"])).toThrow("a rate");
    expect(() => parseNetworkAction(["unplug"])).toThrow("Expected: net");
  });

  test("faults meet the requests they were asked for, and clear brings the network back", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("answered") });
    const proxy = FaultProxy.start(`http://127.0.0.1:${server.port}`);
    try {
      const lane = proxy.lane("phone");
      const status = async (path: string) => (await fetch(`${lane.origin}${path}`)).status;
      applyNetworkAction(lane, parseNetworkAction(["status", "503"]), { path: "^/v1/events", times: 2 });
      expect([await status("/v1/blobs"), await status("/v1/events"), await status("/v1/events?after=1")]).toEqual([
        200, 503, 503,
      ]);
      expect(await status("/v1/events")).toBe(200);
      applyNetworkAction(lane, parseNetworkAction(["status", "500"]), { always: true });
      expect([await status("/a"), await status("/b"), await status("/c")]).toEqual([500, 500, 500]);
      applyNetworkAction(lane, parseNetworkAction(["offline"]), {});
      expect(await status("/a").catch(() => "cut")).toBe("cut");
      applyNetworkAction(lane, parseNetworkAction(["clear"]), {});
      expect(await status("/a")).toBe(200);
      expect(applyNetworkAction(lane, parseNetworkAction(["log"]), {})).toContain(
        "GET /v1/events?after=1 503 (status)",
      );
    } finally {
      proxy.stop();
      await server.stop(true);
    }
  });
});
