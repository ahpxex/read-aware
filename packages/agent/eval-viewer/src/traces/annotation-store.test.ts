import { describe, expect, test } from "bun:test";
import type { TraceAnnotation, TraceAnnotationInput } from "../../../src/evals/trace-annotations";
import { AnnotationStore } from "./annotation-store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeServer() {
  const calls: Array<{ input: TraceAnnotationInput; done: ReturnType<typeof deferred<TraceAnnotation | null>> }> = [];
  const save = (input: TraceAnnotationInput) => {
    const done = deferred<TraceAnnotation | null>();
    calls.push({ input, done });
    return done.promise;
  };
  const stored = (input: TraceAnnotationInput): TraceAnnotation => ({
    traceId: input.traceId,
    note: input.note ?? "",
    ...(input.verdict ? { verdict: input.verdict } : {}),
    updatedAt: "t",
  });
  return { calls, save, stored };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("annotation store", () => {
  test("a verdict saves at once; an edit made while saving goes out after, never overtaking", async () => {
    const server = fakeServer();
    const store = new AnnotationStore({}, server.save, 10_000);
    store.edit("t1", { verdict: "fail" });
    expect(server.calls).toHaveLength(1);
    store.edit("t1", { verdict: "pass" });
    expect(server.calls).toHaveLength(1);
    expect(store.getSnapshot().status.get("t1")).toBe("pending");
    server.calls[0]!.done.resolve(server.stored(server.calls[0]!.input));
    await tick();
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]!.input.verdict).toBe("pass");
    // The first response must not overwrite the newer local edit.
    expect(store.get("t1")?.verdict).toBe("pass");
    server.calls[1]!.done.resolve(server.stored(server.calls[1]!.input));
    await tick();
    expect(store.getSnapshot().status.get("t1")).toBe("saved");
    expect(store.hasUnsaved).toBe(false);
  });

  test("note typing waits for a pause, and flush sends it right away", () => {
    const server = fakeServer();
    const store = new AnnotationStore({}, server.save, 10_000);
    store.edit("t1", { note: "没" });
    store.edit("t1", { note: "没读原文" });
    expect(server.calls).toHaveLength(0);
    expect(store.get("t1")?.note).toBe("没读原文");
    store.flush();
    expect(server.calls.map((c) => c.input.note)).toEqual(["没读原文"]);
  });

  test("a failed save keeps the edit, reports it, and goes out again on retry", async () => {
    const server = fakeServer();
    const store = new AnnotationStore({}, server.save, 10_000);
    const originalError = console.error;
    console.error = () => {};
    try {
      store.edit("t1", { verdict: "fail", note: "答非所问" });
      server.calls[0]!.done.reject(new Error("offline"));
      await tick();
    } finally {
      console.error = originalError;
    }
    expect(store.getSnapshot().status.get("t1")).toBe("error");
    expect(store.getSnapshot().errors.get("t1")).toBe("offline");
    expect(store.get("t1")?.note).toBe("答非所问");
    expect(store.hasUnsaved).toBe(true);
    store.retry("t1");
    expect(server.calls).toHaveLength(2);
    server.calls[1]!.done.resolve(server.stored(server.calls[1]!.input));
    await tick();
    expect(store.getSnapshot().errors.has("t1")).toBe(false);
  });

  test("clearing everything removes the annotation once the server confirms", async () => {
    const server = fakeServer();
    const store = new AnnotationStore(
      { t1: { traceId: "t1", verdict: "pass", note: "", updatedAt: "t" } },
      server.save,
      10_000,
    );
    store.edit("t1", { verdict: undefined });
    server.calls[0]!.done.resolve(null);
    await tick();
    expect(store.get("t1")).toBeUndefined();
  });
});
