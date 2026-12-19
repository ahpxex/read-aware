import { describe, expect, test } from "bun:test";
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
    const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    let productName = "ReadAware";
    const shell = {
      __TAURI_INTERNALS__: { invoke: async (command: string) => command === "plugin:app|name" && productName },
    };
    process.env.DEV = "true";
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: shell });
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
      if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
