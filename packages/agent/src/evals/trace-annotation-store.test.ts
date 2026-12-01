import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TRACE_ANNOTATIONS_FILE,
  listTraceDatasets,
  readTraceAnnotations,
  readTraceDataset,
  saveTraceAnnotation,
} from "./trace-annotation-store";
import { TraceAnnotationError, annotationState, exclusionFor, isSettled } from "./trace-annotations";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "trace-annotations-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeDataset(id: string, exportedAt: string, orders: number[]) {
  mkdirSync(join(root, id));
  writeFileSync(
    join(root, id, "manifest.json"),
    JSON.stringify({
      schemaVersion: 2,
      exportedAt,
      blocks: { current: orders.length },
      real: { traces: orders.length },
    }),
  );
  writeFileSync(
    join(root, id, "traces.jsonl"),
    `${orders.map((order) => JSON.stringify({ order, id: `real:${order}`, source: "real" })).join("\n")}\n`,
  );
}

describe("trace datasets", () => {
  test("lists exports newest first and reads one in reading order", async () => {
    writeDataset("traces-a", "2026-11-30T09:00:00.000Z", [2, 1]);
    writeDataset("traces-b", "2026-12-01T09:00:00.000Z", [1]);
    mkdirSync(join(root, "not-a-dataset"));
    expect((await listTraceDatasets(root)).map((d) => d.id)).toEqual(["traces-b", "traces-a"]);
    const dataset = await readTraceDataset(root, "traces-a");
    expect(dataset?.traces.map((t) => t.order)).toEqual([1, 2]);
    expect(await readTraceDataset(root, "../outside")).toBeUndefined();
  });
});

describe("trace annotations", () => {
  test("a missing file reads as empty, and an empty annotation removes the entry", async () => {
    expect((await readTraceAnnotations(root)).annotations).toEqual({});
    const saved = await saveTraceAnnotation(root, { traceId: "real:1", verdict: "fail", note: "没读原文" });
    expect(saved).toMatchObject({ traceId: "real:1", verdict: "fail", note: "没读原文" });
    expect(await saveTraceAnnotation(root, { traceId: "real:1", note: "  " })).toBeNull();
    expect((await readTraceAnnotations(root)).annotations).toEqual({});
  });

  test("overlapping saves all land", async () => {
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => saveTraceAnnotation(root, { traceId: `real:${i}`, verdict: "pass" })),
    );
    expect(Object.keys((await readTraceAnnotations(root)).annotations)).toHaveLength(25);
  });

  test("the last of overlapping saves to one trace wins", async () => {
    await Promise.all([
      saveTraceAnnotation(root, { traceId: "real:1", verdict: "fail", note: "a" }),
      saveTraceAnnotation(root, { traceId: "real:1", verdict: "fail", note: "ab" }),
      saveTraceAnnotation(root, { traceId: "real:1", verdict: "fail", note: "abc" }),
    ]);
    expect((await readTraceAnnotations(root)).annotations["real:1"]?.note).toBe("abc");
  });

  test("annotations of traces no dataset holds are kept", async () => {
    await saveTraceAnnotation(root, { traceId: "replay:old-bundle:1", verdict: "pass" });
    writeDataset("traces-a", "2026-12-01T09:00:00.000Z", [1]);
    await saveTraceAnnotation(root, { traceId: "real:1", verdict: "pass" });
    expect(Object.keys((await readTraceAnnotations(root)).annotations).sort()).toEqual([
      "real:1",
      "replay:old-bundle:1",
    ]);
  });

  test("invalid input is rejected and a broken file is not overwritten", async () => {
    await expect(saveTraceAnnotation(root, { traceId: "real:1", verdict: "maybe" })).rejects.toThrow(
      TraceAnnotationError,
    );
    writeFileSync(join(root, TRACE_ANNOTATIONS_FILE), "{ hand edit");
    await expect(saveTraceAnnotation(root, { traceId: "real:1", verdict: "pass" })).rejects.toThrow();
    expect(readFileSync(join(root, TRACE_ANNOTATIONS_FILE), "utf8")).toBe("{ hand edit");
  });
});

describe("annotation state", () => {
  test("a failure needs its note; exclusion settles a trace whatever else is set", () => {
    expect(annotationState(undefined)).toBe("open");
    expect(annotationState({ note: "草稿" })).toBe("open");
    expect(annotationState({ verdict: "fail", note: "" })).toBe("needs-note");
    expect(annotationState({ verdict: "fail", note: "答非所问" })).toBe("done");
    expect(annotationState({ verdict: "pass", note: "" })).toBe("done");
    expect(annotationState({ verdict: "defer", note: "" })).toBe("deferred");
    expect(annotationState({ verdict: "fail", note: "", exclusion: "invalid-replay" })).toBe("excluded");
    expect(["open", "needs-note", "deferred", "done", "excluded"].filter((s) => isSettled(s as never))).toEqual([
      "done",
      "excluded",
    ]);
  });

  test("each source has its own reason a trace cannot be judged", () => {
    expect([exclusionFor("replay"), exclusionFor("eval"), exclusionFor("real")]).toEqual([
      "invalid-replay",
      "invalid-scenario",
      "not-a-question",
    ]);
  });
});
