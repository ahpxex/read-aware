/**
 * The iOS purchase gate over the real IPC layer, with only the native
 * storefront lookup answered (`app_store_storefront`). Each test builds its
 * own gate, so no answer another suite read is remembered here.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { invoke } from "./ipc";
import { createExternalPurchaseGate } from "./purchase-gate";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // This test's window is an iPhone's.
  Object.defineProperty(app.window.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
  });
});
afterEach(() => app.cleanup());

const gate = () => createExternalPurchaseGate(() => invoke<string | null>("app_store_storefront"));

test("a storefront lookup that fails hides purchases for that ask, and the next ask looks again", async () => {
  const allowed = gate();
  app.native.fail("app_store_storefront", "ipc/unknown", "the bridge dropped the call");
  expect(await allowed()).toBe(false);

  app.native.answer("app_store_storefront", "USA");
  expect(await allowed()).toBe(true);
  expect(app.native.callsTo("app_store_storefront")).toHaveLength(2);
});

test("the storefront's answer is read once per launch", async () => {
  const allowed = gate();
  app.native.answer("app_store_storefront", "CHN");
  expect(await allowed()).toBe(false);
  expect(await allowed()).toBe(false);
  expect(app.native.callsTo("app_store_storefront")).toHaveLength(1);
});

test("no App Store account is not the US storefront", async () => {
  app.native.answer("app_store_storefront", null);
  expect(await gate()()).toBe(false);
});
