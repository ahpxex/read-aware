import { afterEach, expect, spyOn, test } from "bun:test";
import type { PluginDisposable, PluginPermission } from "@read-aware/plugin-types";
import { buildPluginContext } from "../features/plugins/runtime/plugin-context";
import { registerHeaderActionContribution } from "../features/plugins/state/contributions";
import { readerPanels } from "./reader-panels";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function actor(permission?: PluginPermission) {
  const owned: PluginDisposable[] = [];
  const runtime = buildPluginContext(
    {
      id: "panel-permission",
      name: "Panels",
      version: "1.0.0",
      schemaVersion: 1,
      requires: { services: { ui: "^1.1.0" } },
      permissions: permission ? [permission] : [],
    },
    "0.5.4",
    owned,
  );
  runtime.lifecycle.promote();
  cleanups.push(() => runtime.lifecycle.stop());
  return runtime;
}
test("free UI services do not grant panel metadata or writes; reading grants determine the nested surface", () => {
  expect(actor().context.services.ui.reader).toBeUndefined();
  expect(actor("reading:read").context.services.ui.reader?.snapshot).toBeFunction();
  expect(actor("reading:read").context.services.ui.reader?.setPanel).toBeUndefined();
  expect(actor("reading:write").context.services.ui.reader?.setPanel).toBeFunction();
  expect(actor("reading:read").context.services.ui.reader?.setWidth).toBeUndefined();
  expect(actor("reading:write").context.services.ui.reader?.setWidth).toBeFunction();
  expect(actor("reading:read").context.services.ui.reader?.setOwnPanel).toBeUndefined();
  expect(actor("reading:write").context.services.ui.reader?.setOwnPanel).toBeFunction();
});
test("a plugin opens the panels it offers itself, and no other plugin's", async () => {
  const runtime = actor("reading:write");
  const spy = spyOn(readerPanels, "setPluginPanel").mockRejectedValue(new Error("expected probe"));
  cleanups.push(() => spy.mockRestore());
  const view = () => ({ kind: "markdown" as const, markdown: "" });
  const other = registerHeaderActionContribution({
    key: "other:words",
    pluginId: "other",
    pluginName: "Other",
    id: "words",
    title: "Words",
    surface: "reader",
    presentation: "panel",
    view,
  });
  cleanups.push(() => other.dispose());
  const { headerActions } = runtime.context.contributions;
  headerActions.register({ id: "popup", title: "Popup", surface: "reader", view });
  const command = runtime.context.services.ui.reader!.setOwnPanel!;
  for (const id of ["words", "popup", "other:words", "__proto__"])
    await expect(command(id, true)).rejects.toMatchObject({ code: "plugin/invalid-argument" });
  expect(spy).not.toHaveBeenCalled();

  const own = headerActions.register({
    id: "words",
    title: "Words",
    surface: "reader",
    presentation: "panel",
    view,
  });
  await expect(command("words", true, { sessionId: "session" })).rejects.toThrow("expected probe");
  expect(spy).toHaveBeenCalledWith(
    "panel-permission:words",
    true,
    runtime.lifecycle.signal,
    { sessionId: "session" },
    "plugin:panel-permission",
  );
  own.dispose();
  await expect(command("words", true)).rejects.toMatchObject({ code: "plugin/invalid-argument" });
});
test("only the reader has a panel's place", () => {
  const { headerActions } = actor("reading:write").context.contributions;
  const view = () => ({ kind: "markdown" as const, markdown: "" });
  for (const surface of ["shelf", "agent"] as const)
    expect(() => headerActions.register({ id: "words", title: "Words", surface, presentation: "panel", view })).toThrow(
      expect.objectContaining({ code: "plugin/invalid-input" }),
    );
});
test("width command uses the activation signal and cannot be reused after retirement", async () => {
  const runtime = actor("reading:write");
  const spy = spyOn(readerPanels, "setWidth").mockRejectedValue(new Error("expected probe"));
  cleanups.push(() => spy.mockRestore());
  const command = runtime.context.services.ui.reader!.setWidth!;
  await expect(command("chat", 400, { sessionId: "session" })).rejects.toThrow("expected probe");
  expect(spy).toHaveBeenCalledWith(
    "chat",
    400,
    runtime.lifecycle.signal,
    { sessionId: "session" },
    "plugin:panel-permission",
  );
  runtime.lifecycle.stop();
  expect(() => command("chat", 400)).toThrow();
});
test("panel commands carry the plugin lifetime signal and stale captured methods reject after retirement", async () => {
  const runtime = actor("reading:write");
  const spy = spyOn(readerPanels, "setPanel").mockRejectedValue(new Error("expected probe"));
  cleanups.push(() => spy.mockRestore());
  const command = runtime.context.services.ui.reader!.setPanel!;
  await expect(command("toc", true, { sessionId: "session" })).rejects.toThrow("expected probe");
  expect(spy).toHaveBeenCalledWith(
    "toc",
    true,
    runtime.lifecycle.signal,
    { sessionId: "session" },
    "plugin:panel-permission",
  );
  runtime.lifecycle.stop();
  expect(runtime.lifecycle.signal.aborted).toBe(true);
  expect(() => command("toc", true)).toThrow();
  await expect(runtime.context.services.ui.reader!.snapshot()).rejects.toThrow();
});
