import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import {
  disabled,
  downloadingBook,
  failed,
  idle,
  pulling,
  pushing,
  sendingBetweenFiles,
  singleBlobNoTotals,
  snapshot,
  unauthenticated,
  uploadingBook,
  waitingForServer,
} from "../components/sync.fixtures";
import { syncActivity, syncCycleFraction, syncMoving } from "./sync-progress";
import { movingBookText, syncActivityText } from "./sync-progress-text";

/** Echoes the key and its values, so a test reads which string was chosen. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction<"settings">;

describe("what the header chip says", () => {
  test("nothing while no cycle runs, whatever the reason", () => {
    for (const status of [idle, failed, unauthenticated, disabled]) expect(syncActivity(status)).toBeNull();
  });

  test("plain syncing while changes move, with the fraction the settings row uses", () => {
    expect(syncActivity(pulling)).toEqual({ kind: "syncing" });
    expect(syncCycleFraction(pulling)).toBeNull();
    expect(syncActivity(pushing)).toEqual({ kind: "syncing" });
    expect(syncCycleFraction(pushing)).toBeCloseTo(76 / 120);
    expect(syncActivityText(t, { kind: "syncing" })).toBe("dataSync.syncStatus.syncing");
  });

  test("an upload counts the file in flight through the pass's queue", () => {
    expect(syncActivity(uploadingBook)).toEqual({ kind: "uploading", current: 2, total: 3 });
    expect(syncActivityText(t, { kind: "uploading", current: 2, total: 3 })).toBe(
      'dataSync.indicator.uploading {"current":2,"total":3}',
    );
  });

  test("between two uploads the count holds instead of falling back to syncing", () => {
    const between = snapshot({
      ...uploadingBook,
      progress: { ...uploadingBook.progress!, blobsDone: 2, blobKey: null, blobDirection: null },
    });
    expect(syncActivity(between)).toEqual({ kind: "uploading", current: 3, total: 3 });
    const finished = snapshot({ ...between, progress: { ...between.progress!, blobsDone: 3 } });
    expect(syncActivity(finished)).toEqual({ kind: "uploading", current: 3, total: 3 });
  });

  test("between two batches of a long queue the count and the bar keep to the files", () => {
    expect(syncActivity(sendingBetweenFiles)).toEqual({ kind: "uploading", current: 41, total: 212 });
    expect(syncCycleFraction(sendingBetweenFiles)).toBeCloseTo(40 / 212);
    // With the last file up, what is left are the changes.
    const { progress } = sendingBetweenFiles;
    const after = snapshot({ ...sendingBetweenFiles, progress: { ...progress!, blobsDone: 212 } });
    expect(syncActivity(after)).toEqual({ kind: "syncing" });
    expect(syncCycleFraction(after)).toBeCloseTo(12 / 24);
  });

  test("a run that waits for its server moves nothing, unless a book is fetched meanwhile", () => {
    expect(syncMoving(pushing)).toBe(true);
    expect(syncMoving(idle)).toBe(false);
    expect(syncMoving(waitingForServer)).toBe(false);
    expect(syncMoving(snapshot({ ...waitingForServer, progress: downloadingBook.progress }))).toBe(true);
  });

  test("a download is never counted, since it shares its counters with an upload beside it", () => {
    expect(syncActivity(downloadingBook)).toEqual({ kind: "downloading" });
    expect(syncActivity(singleBlobNoTotals)).toEqual({ kind: "downloading" });
    expect(syncActivityText(t, { kind: "downloading" })).toBe("dataSync.indicator.downloading");
  });

  test("a file phase with nothing queued and nothing moving is plain syncing", () => {
    const empty = snapshot({
      state: "syncing",
      progress: { ...uploadingBook.progress!, blobsDone: 0, blobsTotal: 0, blobKey: null, blobDirection: null },
    });
    expect(syncActivity(empty)).toEqual({ kind: "syncing" });
  });

  test("a syncing state before the first progress report is plain syncing", () => {
    expect(syncActivity(snapshot({ state: "syncing", progress: null }))).toEqual({ kind: "syncing" });
  });
});

describe("the moving book's line", () => {
  test("names the book and, for a chunked file, its parts", () => {
    expect(movingBookText(t, uploadingBook.progress, "Pale Fire")).toBe(
      'dataSync.progress.bookUpParts {"title":"Pale Fire","done":3,"total":8}',
    );
    expect(movingBookText(t, downloadingBook.progress, "The Sea, The Sea")).toBe(
      'dataSync.progress.bookDownParts {"title":"The Sea, The Sea","done":5,"total":6}',
    );
    const whole = { ...uploadingBook.progress!, blobPartsDone: 0, blobPartsTotal: 0 };
    expect(movingBookText(t, whole, "Pale Fire")).toBe('dataSync.progress.bookUp {"title":"Pale Fire"}');
  });

  test("says nothing without a title or a file in flight, rather than a raw key", () => {
    expect(movingBookText(t, uploadingBook.progress, null)).toBeNull();
    expect(movingBookText(t, pulling.progress, "Pale Fire")).toBeNull();
    expect(movingBookText(t, null, "Pale Fire")).toBeNull();
  });
});
