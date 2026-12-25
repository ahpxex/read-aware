/**
 * Buying a plan on iPhone and iPad as the app runs it: the dialog, its hook
 * and the delivery to the relay, over an answered StoreKit side.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { syncPlan, type AccountResponse } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { standInIPhone } from "@tests/helpers/ios-device";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { snapshot } from "@/features/sync/components/sync.fixtures";
import { RelayError } from "@/platform/sync/relay-client";
import { getSyncProfile } from "@/platform/sync/sync-store";
import { appStorePlansAtom } from "@/state/ui";
import { AppStorePlansDialog } from "./AppStorePlansDialog";

const ACCOUNT = "3f0c9a52-1f7e-4f5e-9d0a-0d2f6a1b7c11";

let app: AppDom;
let sync: SyncStatusDriver;
let leaveIPhone: () => void;
let account: Pick<AccountResponse, "tier" | "planSource">;
let claim: () => Promise<void>;

beforeEach(async () => {
  app = await installAppDom();
  leaveIPhone = standInIPhone();
  account = { tier: "free", planSource: null };
  claim = async () => {
    account = { tier: "pro", planSource: "app-store" };
  };
  app.native
    .answer("sync_profile_get", {
      syncEnabled: true,
      remoteAccountId: ACCOUNT,
      encryptionKeyRef: null,
      lastPushAt: null,
      lastPullAt: null,
    })
    .answer("app_store_products", [
      { id: "com.readaware.app.sync.monthly", displayPrice: "€5.99" },
      { id: "com.readaware.app.pro.monthly", displayPrice: "€11.99" },
    ])
    .answer("app_store_transactions", [])
    .answer("app_store_finish", null)
    .answer("app_store_purchase", { state: "purchased", transaction: { id: "7", signed: "jws-7" } });
  sync = driveSyncStatus(snapshot(), {
    claimAppStoreSubscription: () => claim(),
    account: async () => ({
      ...account,
      email: "reader@example.com",
      limits: syncPlan("free").limits,
      blobBytesUsed: 0,
      eventsUsed: 0,
      aiCreditsUsed: 0,
    }),
  } as unknown as Parameters<typeof driveSyncStatus>[1]);
  await getSyncProfile();
  getDefaultStore().set(appStorePlansAtom, { plan: "pro" });
  await app.render(<AppStorePlansDialog />);
  await app.screen.findByRole("dialog", { name: "ReadAware plans" });
});
afterEach(async () => {
  getDefaultStore().set(appStorePlansAtom, null);
  sync.restore();
  leaveIPhone();
  await app.cleanup();
});

const button = (name: string) => app.screen.findByRole("button", { name });
const enabled = async (name: string) => {
  const found = await button(name);
  await eventually(() => expect(found.hasAttribute("disabled")).toBe(false));
  return found;
};

test("plans carry the storefront's own prices, their length, the terms and the policy", async () => {
  expect(await app.screen.findByText("€11.99 a month")).toBeDefined();
  // Not sold on this storefront, so not offered.
  expect(app.screen.queryByRole("button", { name: "Subscribe to Max" })).toBeNull();
  expect(app.screen.getByText(/renews every month until you cancel/)).toBeDefined();
  expect(app.screen.getByRole("link", { name: "Terms of Use" })).toBeDefined();
  expect(app.screen.getByRole("link", { name: "Privacy Policy" })).toBeDefined();
});

test("a purchase is made for the signed-in account, delivered, and closes the plans", async () => {
  await app.user.click(await enabled("Subscribe to Pro"));

  expect((await app.screen.findByRole("status")).textContent).toContain("Your plan is active.");
  expect(app.native.callsTo("app_store_purchase")).toEqual([
    { productId: "com.readaware.app.pro.monthly", accountId: ACCOUNT },
  ]);
  expect(app.native.callsTo("app_store_finish")).toEqual([{ transactionIds: ["7"] }]);
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
});

test("bought while the relay is away: the reader is told the plan follows, and nothing is finished", async () => {
  claim = async () => {
    throw new TypeError("Failed to fetch");
  };
  await app.user.click(await enabled("Subscribe to Pro"));

  expect((await app.screen.findByRole("status")).textContent).toContain("You're subscribed.");
  expect(app.native.callsTo("app_store_finish")).toEqual([]);
});

test("a purchase the relay refuses is not called active", async () => {
  claim = async () => {
    throw new RelayError(400, "not signed by the App Store");
  };
  await app.user.click(await enabled("Subscribe to Pro"));

  expect(await app.screen.findByText(/couldn't confirm it/)).toBeDefined();
  expect(app.screen.queryByText("Your plan is active.")).toBeNull();
  expect(app.native.callsTo("app_store_finish")).toEqual([]);
  expect(app.screen.getByRole("dialog", { name: "ReadAware plans" })).toBeDefined();
});

test("closing Apple's sheet changes nothing, and a purchase someone must approve says so", async () => {
  app.native.answer("app_store_purchase", null);
  await app.user.click(await enabled("Subscribe to Pro"));
  await enabled("Subscribe to Pro");
  expect(app.screen.queryByRole("status")).toBeNull();

  app.native.answer("app_store_purchase", { state: "pending" });
  await app.user.click(await enabled("Subscribe to Pro"));
  expect((await app.screen.findByRole("status")).textContent).toContain("Waiting for approval");
});

test("restoring finds nothing, or a subscription that belongs to another ReadAware account", async () => {
  app.native.answer("app_store_restore", true);
  await app.user.click(await enabled("Restore purchases"));
  expect(await app.screen.findByText("No ReadAware subscription was found for your Apple Account.")).toBeDefined();

  claim = async () => {
    throw new RelayError(409, "claimed", "relay/subscription-claimed");
  };
  app.native.answer("app_store_transactions", [{ id: "3", signed: "jws-3" }]);
  await app.user.click(await enabled("Restore purchases"));
  expect(await app.screen.findByText(/another ReadAware account/)).toBeDefined();
});
