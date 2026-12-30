import { expect, test } from "bun:test";
import { abortableCall, policyCall } from "./policy-call";
import { memoryPolicyState } from "../testing/memory-policy";

test("preflight revocation wins against an already fulfilled operation", async () => {
  const state = memoryPolicyState();
  state.set(false);
  const call = policyCall(state.policy, () => Error("denied"));
  await expect(call.wait(Promise.resolve("forbidden"))).rejects.toThrow("denied");
  call.dispose();
  expect(state.count()).toBe(0);
});

test("revocation after wait starts wins over fulfillment in the same tick", async () => {
  const state = memoryPolicyState();
  const call = policyCall(state.policy, () => Error("denied"));
  const result = call.wait(Promise.resolve("forbidden"));
  state.set(false);
  state.set(true);
  await expect(result).rejects.toThrow("denied");
  call.dispose();
});

test("an already aborted caller cannot receive an already fulfilled result", async () => {
  const controller = new AbortController();
  controller.abort(Error("cancelled"));
  const state = memoryPolicyState();
  const call = policyCall(state.policy, () => Error("denied"), controller.signal);
  await expect(call.wait(Promise.resolve("forbidden"))).rejects.toThrow("cancelled");
  call.dispose();
});

test("a stop wins against work that ignores it and against a result already settled", async () => {
  const controller = new AbortController();
  const call = abortableCall(controller.signal);
  expect(await call.wait(Promise.resolve("in time"))).toBe("in time");
  const hung = call.wait(new Promise(() => {}));
  const settled = call.wait(Promise.resolve("late"));
  controller.abort(Error("stopped"));
  const outcomes = await Promise.allSettled([hung, settled]);
  expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
  expect(() => call.assertActive()).toThrow("stopped");
  call.dispose();
});
