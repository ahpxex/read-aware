import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installNativeShell } from "@tests/helpers/native-shell";
import * as interim from "./interim-projections";
import * as secrets from "./secret-store";
import * as genesis from "./event-genesis";
import * as profile from "../domain/user-profile";
import { hydrateLocalStore, localKV } from "./local-store";

test("boot retires the summary mirror and an imported key's readable copy, and attempts native initialization after legacy imports", async () => {
  const order: string[] = [];
  const webview = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const { localStorage } = new JSDOM("", { url: "http://localhost/" }).window;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
  localStorage.setItem("read-aware-ai-config", JSON.stringify({ provider: "openai", apiKey: "sk-left-behind" }));
  // The boot steps after the KV read are the test's own stand-ins, so the read is the only native call.
  const native = installNativeShell().answer("load_kv_all", {
    "read-aware-migrated-v1": "1",
    "read-aware-migrated-memories-v1": "1",
    [profile.LEGACY_PROFILE_KEY]: "Legacy",
  });
  const mocks = [
    spyOn(interim, "hydrateInterimProjections").mockImplementation(async () => {
      order.push("interim");
    }),
    spyOn(secrets, "hydrateSecrets").mockImplementation(async () => {
      order.push("secrets");
    }),
    spyOn(profile, "initializeUserProfile").mockImplementation(async () => {
      expect(localKV.getItem(profile.LEGACY_PROFILE_KEY)).toBeNull();
      order.push("profile");
    }),
    spyOn(genesis, "reconcileGenesisEvents").mockImplementation(async () => {
      order.push("genesis");
    }),
  ];
  try {
    await hydrateLocalStore();
    expect(order).toEqual(["interim", "secrets", "profile", "genesis"]);
    expect(localKV.getItem(profile.LEGACY_PROFILE_KEY)).toBeNull();
    expect(localStorage.getItem("read-aware-ai-config")).toBe('{"provider":"openai"}');
    await hydrateLocalStore();
    expect(order).toHaveLength(4);
    expect(native.calls.map((call) => call.command)).toEqual(["load_kv_all"]);
  } finally {
    for (const mock of mocks) mock.mockRestore();
    native.restore();
    if (webview) Object.defineProperty(globalThis, "localStorage", webview);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
