/** A queue of large books sent through the reader's own WebDAV server, one part after another. */
import { afterAll, beforeAll, expect as assert, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { writeLibrary } from "../../sandbox/books";
import { FakeWebdav } from "../fake-webdav";
import { launchReadAware } from "../readaware";
import { SYNCED } from "../sync";
import { BOOKS } from "../ui";
import { connectWebdav, importUnsent, installWebdav, PASSWORD, USERNAME } from "../webdav";
import { settled } from "./actions";
import { PERF_CACHE } from "./books";
import { within } from "./limits";

/** Enough for the sending to go on well past what a plugin may pass on in one burst. */
const LARGE_BOOKS = 10;
const MEGABYTES = 60;

let app: LaunchedApp;
const dav = FakeWebdav.start(USERNAME, PASSWORD);

beforeAll(async () => {
  app = await launchReadAware({ library: [BOOKS.berger.file] });
  await installWebdav(app);
  await connectWebdav(app, dav, "fresh");
});
afterAll(async () => {
  await app?.close();
  await dav.stop();
});

test("ten large books in one Sync now, with the app at hand meanwhile", async () => {
  const files = writeLibrary(PERF_CACHE, {
    count: LARGE_BOOKS,
    chapters: 2,
    kilobytes: 20,
    megabytes: MEGABYTES,
    seed: 11,
  });
  const settings = await importUnsent(app, files);
  await settled(app);

  const sent = await app.measure(() => settings.getByRole("button", { name: "Sync now" }).click(), {
    until: settings.getByText(SYNCED),
    settle: 500,
    timeout: 120_000,
  });
  within("sync ten books of 60 MB", sent, { time: 60_000, pause: 100, late: 0.1 });
  const bytes = [...dav.files("/ReadAware/blobs").values()].reduce((sum, file) => sum + file.byteLength, 0);
  assert(bytes).toBeGreaterThan(LARGE_BOOKS * MEGABYTES * 1024 * 1024);
  await expect(app).toHaveLoggedNoErrors();
});
