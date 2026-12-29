import { expect, test } from "bun:test";
import { ConnectionLease, SyncConnectionEndedError } from "./connection-lease";

test("a store opened under a lease stops with it, and so does what it handed out", async () => {
  const landed: number[] = [];
  const write = Promise.withResolvers<void>();
  const lease = new ConnectionLease();
  const store = lease.guard({
    async openDownload() {
      return {
        nextPart: 1,
        async appendPart(index: number) {
          await write.promise;
          landed.push(index);
        },
      };
    },
    async keys() {
      return ["cover:b1"];
    },
  });
  expect(await store.keys()).toEqual(["cover:b1"]);
  const download = await store.openDownload();
  expect(download.nextPart).toBe(1);
  const underWay = download.appendPart(1);

  let over = false;
  const ending = lease.end().then(() => {
    over = true;
  });
  await expect(download.appendPart(2)).rejects.toBeInstanceOf(SyncConnectionEndedError);
  await expect(store.keys()).rejects.toBeInstanceOf(SyncConnectionEndedError);
  expect(() => lease.read(() => "key")).toThrow(SyncConnectionEndedError);
  // The write made while the connection stood finishes first.
  expect(over).toBe(false);
  write.resolve();
  await underWay;
  await ending;
  expect(landed).toEqual([1]);
});

test("a call that fails under a lease does not keep it from ending", async () => {
  const lease = new ConnectionLease();
  const failing = lease.run(() => Promise.reject(new Error("db/locked")));
  await expect(failing).rejects.toThrow("db/locked");
  await lease.end();
  expect(lease.ended).toBe(true);
});

test("the bytes a call returns are handed on without being listed", async () => {
  const bytes = new Uint8Array(4);
  // The one thing that tells whether the members were looked at.
  Object.defineProperty(bytes, "looked", { enumerable: true, get: () => () => {} });
  const store = new ConnectionLease().guard({ readPart: async () => bytes });
  expect(await store.readPart()).toBe(bytes);
});
