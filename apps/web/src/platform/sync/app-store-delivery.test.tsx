/**
 * App Store purchases on their way to the account: the native StoreKit side
 * is answered, the relay stands in for its claim route, and what counts is
 * which transactions are claimed, finished and tried again.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ERR_APP_STORE_CLAIMED, ERR_APP_STORE_UNCONFIRMED, syncPlan } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { standInIPhone } from "@tests/helpers/ios-device";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { snapshot } from "@/features/sync/components/sync.fixtures";
import { deliverAppStoreTransactions, startAppStoreDelivery } from "./app-store-delivery";
import { RelayError } from "./relay-client";

let app: AppDom;
let sync: SyncStatusDriver;
let leaveIPhone: () => void;
let stop: () => void;
/** What the relay does with each claim; the signed transactions it was given. */
let claim: (signed: string) => Promise<void>;
let claims: string[];

const transaction = (id: string) => ({ id, signed: `jws-${id}` });
const finished = () =>
  app.native.callsTo("app_store_finish").map((args) => (args as { transactionIds: string[] }).transactionIds);

beforeEach(async () => {
  app = await installAppDom();
  leaveIPhone = standInIPhone();
  claims = [];
  claim = async () => undefined;
  stop = () => undefined;
  app.native.answer("app_store_transactions", [transaction("1")]).answer("app_store_finish", null);
  sync = driveSyncStatus(snapshot(), {
    claimAppStoreSubscription: async (signed: string) => {
      claims.push(signed);
      await claim(signed);
    },
    account: async () => ({
      email: "reader@example.com",
      tier: "pro",
      limits: syncPlan("pro").limits,
      blobBytesUsed: 0,
      eventsUsed: 0,
      aiCreditsUsed: 0,
      planSource: "app-store",
    }),
  } as unknown as Parameters<typeof driveSyncStatus>[1]);
});
afterEach(async () => {
  stop();
  sync.restore();
  leaveIPhone();
  await app.cleanup();
});

test("a transaction is finished only once the relay has it, and is claimed once a connection", async () => {
  stop = startAppStoreDelivery();
  await eventually(() => expect(finished()).toEqual([["1"]]));
  expect(claims).toEqual(["jws-1"]);

  // The App Store reports the renewal; the one already answered for stays quiet.
  app.native.answer("app_store_transactions", [transaction("1"), transaction("2")]);
  await app.emit("app-store-transactions-changed");
  await eventually(() => expect(finished()).toEqual([["1"], ["2"]]));
  expect(claims).toEqual(["jws-1", "jws-2"]);
});

test("a relay that is down leaves the transaction unfinished, and the next sync delivers it", async () => {
  claim = async () => {
    throw new TypeError("Failed to fetch");
  };
  stop = startAppStoreDelivery();
  await eventually(() => expect(claims).toHaveLength(1));
  expect(finished()).toEqual([]);

  claim = async () => undefined;
  await eventually(async () => {
    await sync.completeCycle();
    expect(finished()).toEqual([["1"]]);
  });
});

test("a subscription another account holds stays there: quiet by itself, said to the reader who asked", async () => {
  claim = async () => {
    throw new RelayError(409, "claimed", "relay/subscription-claimed");
  };
  expect(await deliverAppStoreTransactions()).toBe(0);
  expect(finished()).toEqual([["1"]]);
  await expect(deliverAppStoreTransactions({ asked: true })).rejects.toMatchObject({ code: ERR_APP_STORE_CLAIMED });
});

test("a transaction the relay refuses is kept by the App Store and not sent again and again", async () => {
  claim = async () => {
    throw new RelayError(400, "not a plan");
  };
  expect(await deliverAppStoreTransactions()).toBe(0);
  expect(await deliverAppStoreTransactions()).toBe(0);
  expect(claims).toEqual(["jws-1"]);
  expect(finished()).toEqual([]);
  await expect(deliverAppStoreTransactions({ asked: true })).rejects.toMatchObject({ code: ERR_APP_STORE_UNCONFIRMED });
});

test("a refused purchase fails even when an older subscription is accepted", async () => {
  claim = async (signed) => {
    if (signed === "jws-9") throw new RelayError(400, "not a plan");
  };
  await expect(deliverAppStoreTransactions({ bought: transaction("9"), asked: true })).rejects.toMatchObject({
    code: ERR_APP_STORE_UNCONFIRMED,
  });
  expect(finished()).toEqual([["1"]]);
});

test("signed out, or on another platform, nothing is read from the App Store", async () => {
  await sync.publish({ accountConnected: false });
  expect(await deliverAppStoreTransactions({ asked: true })).toBe(0);
  await sync.publish({ accountConnected: true });
  leaveIPhone();
  expect(await deliverAppStoreTransactions({ asked: true })).toBe(0);
  expect(app.native.callsTo("app_store_transactions")).toEqual([]);
});
