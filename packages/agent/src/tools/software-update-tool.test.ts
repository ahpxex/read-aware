import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildSoftwareUpdateTool } from "./software-update-tool";

test("the update state is read locally unless a check is asked for, and a failed check fails", async () => {
  const { deps } = createInMemoryDeps(),
    calls: unknown[] = [],
    signal = new AbortController().signal;
  deps.maintenance.checkForUpdates = async (passed) => {
    calls.push(passed);
    throw Error("offline");
  };
  const tool = buildSoftwareUpdateTool(deps);
  await tool.execute("read", {}, signal);
  expect(calls).toHaveLength(0);
  await expect(tool.execute("check", { check: true }, signal)).rejects.toThrow("offline");
  expect(calls).toEqual([signal]);
});
