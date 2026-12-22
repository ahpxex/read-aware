import { afterEach, beforeEach, expect, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import {
  changeBookClassification,
  classifyBookIfUnclassified,
  inspectBookClassification,
  setBookSpoilerProtection,
} from "./book-classification";
import { onDomainEventBroadcast } from "../platform/domain-events";

const snapshot = {
  bookId: "book",
  narrativity: "narrative",
  spoilerSensitive: null,
  revision: `bcl1:${"a".repeat(64)}`,
};

let native: NativeShell;
beforeEach(() => {
  native = installNativeShell().answer("local_device_get", {
    deviceId: "device-test",
    lastHlcWallMs: null,
    lastHlcCounter: null,
  });
});
afterEach(() => native.restore());

test("an inspection cancelled while the store reads gives its caller nothing", async () => {
  const owner = new AbortController();
  native.answer("book_classification_inspect", () => {
    owner.abort();
    return snapshot;
  });
  await expect(inspectBookClassification("book", owner.signal)).rejects.toMatchObject({ code: "memory/cancelled" });
  native.answer("book_classification_inspect", snapshot);
  expect(await inspectBookClassification("book", new AbortController().signal)).toEqual(snapshot as never);
});

test("a caller already cancelled neither reads nor writes", async () => {
  const signal = AbortSignal.abort();
  const cancelled = { code: "memory/cancelled" };
  await expect(inspectBookClassification("book", signal)).rejects.toMatchObject(cancelled);
  await expect(setBookSpoilerProtection("book", true, "user", signal)).rejects.toMatchObject(cancelled);
  await expect(classifyBookIfUnclassified("book", "narrative", signal)).rejects.toMatchObject(cancelled);
  expect(native.calls.filter((call) => call.command.startsWith("book_classification"))).toEqual([]);
});

test("cancelling after the store committed does not turn the durable verdict into a failure", async () => {
  const owner = new AbortController();
  native.answer("book_classification_commit", () => {
    owner.abort();
    return { snapshot, changed: true };
  });
  await expect(
    changeBookClassification(
      { bookId: "book", narrativity: "narrative", expectedRevision: `bcl1:${"b".repeat(64)}` },
      "user",
      owner.signal,
    ),
  ).resolves.toMatchObject({ changed: true });
  expect(native.callsTo("book_classification_commit")).toMatchObject([{ expectedRevision: `bcl1:${"b".repeat(64)}` }]);
});

test("only a verdict that changed something is announced", async () => {
  const heard: string[] = [];
  const off = onDomainEventBroadcast((event) => void heard.push(event.type));
  native.answer("book_classification_commit", { snapshot, changed: false });
  await classifyBookIfUnclassified("book", "narrative");
  expect(heard).toEqual([]);
  native.answer("book_classification_commit", { snapshot, changed: true });
  expect(await classifyBookIfUnclassified("book", "expository")).toBe("narrative");
  expect(heard).toEqual(["book.narrativityClassified"]);
  off();
});

test("a commit that answers without a verdict is a storage failure, not a guess", async () => {
  native.answer("book_classification_commit", { snapshot: { ...snapshot, narrativity: null }, changed: false });
  await expect(classifyBookIfUnclassified("book", "narrative")).rejects.toMatchObject({ code: "db/error" });
  await expect(classifyBookIfUnclassified("book", "poetic" as never)).rejects.toMatchObject({
    code: "memory/invalid-input",
  });
});
