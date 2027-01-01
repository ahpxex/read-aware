import { expect, test } from "bun:test";
import { buildPluginContext } from "./plugin-context";

test("a plugin can take the reader to a settings page, and do none of the maintenance itself", async () => {
  const { context, lifecycle } = buildPluginContext(
    { id: "maintenance", name: "Maintenance", version: "1", schemaVersion: 1, requires: {}, permissions: [] },
    "0.5.4",
    [],
  );
  try {
    lifecycle.promote();
    const { maintenance } = context.services;
    expect(Object.keys(maintenance)).toEqual(["openSettings"]);
    await expect(maintenance.openSettings("install" as never)).rejects.toMatchObject({ code: "ui/invalid-target" });
    lifecycle.stop();
    await expect((async () => maintenance.openSettings("about" as never))()).rejects.toThrow();
  } finally {
    lifecycle.stop();
  }
});
