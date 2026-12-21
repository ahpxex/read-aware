import { describe, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import { appLinkScheme, hydrateAppIdentity, isDevProductName } from "./app-identity";

describe("isDevProductName", () => {
  test("accepts the dev config's productName family", () => {
    expect(isDevProductName("ReadAware Dev")).toBe(true);
    // Historical parallel-dev identifier (com.readaware.app.dev2) used the
    // same productName family — a marker test must not strand those builds.
    expect(isDevProductName("ReadAware Dev2")).toBe(true);
  });

  test("rejects the production name and anything else", () => {
    expect(isDevProductName("ReadAware")).toBe(false);
    expect(isDevProductName("")).toBe(false);
    expect(isDevProductName("readaware dev")).toBe(false);
  });
});

describe("appLinkScheme", () => {
  test("follows the bundle's identity, not whether the frontend comes from the dev server", async () => {
    // `tauri android dev` serves the frontend from Vite but builds the shell
    // from the main config, which registers readaware://; answering
    // readaware-dev there rejected the app's own notification links (fd064bce).
    const savedDev = process.env.DEV;
    let productName = "ReadAware";
    const native = installNativeShell().answer("plugin:app|name", () => productName);
    process.env.DEV = "true";
    try {
      expect(import.meta.env.DEV).toBeTruthy();
      await hydrateAppIdentity();
      expect(appLinkScheme()).toBe("readaware");

      productName = "ReadAware Dev";
      await hydrateAppIdentity();
      expect(appLinkScheme()).toBe("readaware-dev");
    } finally {
      productName = "ReadAware";
      await hydrateAppIdentity();
      if (savedDev === undefined) delete process.env.DEV;
      else process.env.DEV = savedDev;
      native.restore();
    }
  });
});
