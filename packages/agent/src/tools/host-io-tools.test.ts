import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildHostIOTools } from "./host-io-tools";

test("Agent IO shares bounded host effects, preserves cancelled export and returns no payload echoes", async () => {
  const { deps } = createInMemoryDeps(),
    calls: unknown[] = [],
    signal = new AbortController().signal;
  deps.hostIO.writeClipboard = async (...args) => {
    calls.push(args);
  };
  deps.hostIO.exportFile = async (...args) => {
    calls.push(args);
    return false;
  };
  const tools = buildHostIOTools(deps),
    call = (name: string, params: unknown) => tools.find((tool) => tool.name === name)!.execute("test", params, signal);
  expect(JSON.stringify(await call("copy_to_clipboard", { text: "PRIVATE CONTENT" }))).not.toContain("PRIVATE CONTENT");
  expect(JSON.stringify(await call("export_text_file", { filename: "notes.txt", content: "private" }))).toContain(
    '\\"saved\\":false',
  );
  expect(calls).toEqual([
    ["PRIVATE CONTENT", signal],
    [{ filename: "notes.txt", content: "private" }, signal],
  ]);
  await expect(call("list_installed_plugins", { limit: 101 })).rejects.toMatchObject({ code: "ui/invalid-target" });
  expect(calls).toHaveLength(2);
  deps.hostIO.writeClipboard = async () => {
    throw Error("write failed");
  };
  await expect(call("copy_to_clipboard", { text: "no success" })).rejects.toThrow("write failed");
});
