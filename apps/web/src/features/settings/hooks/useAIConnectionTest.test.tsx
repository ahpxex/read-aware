/** Trying the AI settings: one answer per press, and only for the settings on screen. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, StrictMode } from "react";
import { AppError } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { nativeConnectionTest } from "../lib/test-ai-connection";
import { useAIConnectionTest } from "./useAIConnectionTest";

const config = { provider: "openai", apiKey: "PRIVATE KEY", model: "model" } as const;
let app: AppDom;
let flow: ReturnType<typeof useAIConnectionTest>;
let saves = 0;
const run = spyOn(nativeConnectionTest, "run");
beforeEach(async () => {
  app = await installAppDom();
  saves = 0;
});
afterEach(async () => {
  run.mockReset();
  await app.cleanup();
});

function Form({ canTest = true }: { canTest?: boolean }) {
  flow = useAIConnectionTest(config, canTest, () => saves++);
  return (
    <button type="button" onClick={() => void flow.handleTest()}>
      Test
    </button>
  );
}
const mount = (canTest = true) =>
  app.render(
    <StrictMode>
      <Form canTest={canTest} />
    </StrictMode>,
  );
const press = () => app.user.click(app.screen.getByRole("button", { name: "Test" }));

test("a press saves the form, asks the model once and shows what it answered", async () => {
  await mount();
  run.mockResolvedValue("Hello");
  await press();
  expect(run.mock.calls).toEqual([[config]]);
  expect(saves).toBe(1);
  expect(flow.testResult).toMatchObject({ success: true });
  expect(flow.testResult!.message).toContain("Hello");
  run.mockResolvedValue("");
  await press();
  expect(flow.testResult).toMatchObject({ success: false });
  expect(flow.isTesting).toBe(false);
});

test("nothing is asked while the settings cannot be tried", async () => {
  await mount(false);
  await press();
  expect(run).not.toHaveBeenCalled();
  expect(saves).toBe(0);
});

test("a failure is explained in the reader's words, never in the error's own", async () => {
  await mount();
  run.mockRejectedValue(new AppError("ai/network", "PRIVATE FAILURE"));
  await press();
  expect(flow.testResult).toMatchObject({ success: false });
  expect(flow.testResult!.message).not.toContain("PRIVATE");
});

test("a second press waits for the first, and an answer for changed settings is not shown", async () => {
  await mount();
  const answer = Promise.withResolvers<string>();
  run.mockImplementation(() => answer.promise);
  await press();
  await press();
  expect(run).toHaveBeenCalledTimes(1);
  expect(flow.isTesting).toBe(true);
  await act(async () => flow.resetTest());
  await act(async () => answer.resolve("old configuration reply"));
  expect(flow.testResult).toBeNull();
  expect(flow.isTesting).toBe(false);
});
