import { describe, expect, test } from "bun:test";
import { SYNC_PLANS, STAFF_LIMITS, isPurchasablePlan, nextSyncPlan, syncPlan } from "./sync-plans";
import { syncBlobLedger } from "./sync";

describe("sync plan ladder", () => {
  test("climbs from free through every paid plan, cheapest first", () => {
    expect(SYNC_PLANS.map((plan) => plan.tier)).toEqual(["free", "sync", "pro", "max"]);
    const prices = SYNC_PLANS.map((plan) => plan.priceCentsMonthly);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  test("the next plan is one step up; the top and staff have none", () => {
    expect(nextSyncPlan("free")?.tier).toBe("sync");
    expect(nextSyncPlan("sync")?.tier).toBe("pro");
    expect(nextSyncPlan("pro")?.tier).toBe("max");
    expect(nextSyncPlan("max")).toBeNull();
    expect(nextSyncPlan("staff")).toBeNull();
  });

  test("only paid plans are purchasable", () => {
    expect(isPurchasablePlan(syncPlan("free"))).toBe(false);
    expect(SYNC_PLANS.filter(isPurchasablePlan).map((plan) => plan.tier)).toEqual(["sync", "pro", "max"]);
  });

  test("the ladder sells file storage; reading data syncs on the free plan under fair-use ceilings", () => {
    const free = syncPlan("free").limits;
    // Free keeps the data plans' event ceiling: no free account runs out of
    // room for progress, highlights or notes before a paying one would.
    expect(free.maxAccountEvents).toBe(syncPlan("sync").limits.maxAccountEvents);
    // Reading data stored as blobs has a ledger of its own, far above the
    // free files cap, and no plan up the ladder grants less of it.
    expect(free.maxAccountRecordBytes).toBeGreaterThanOrEqual(20 * (free.maxAccountBlobBytes ?? 0));
    for (const plan of SYNC_PLANS) {
      expect(plan.limits.maxAccountRecordBytes).toBeGreaterThanOrEqual(free.maxAccountRecordBytes ?? 0);
    }
    expect(STAFF_LIMITS.maxAccountRecordBytes).toBeNull();
  });
});

describe("which ledger a blob counts against", () => {
  test("event bodies and checkpoints are reading data; everything else is a file", () => {
    expect(syncBlobLedger(`eventbody:${"ab".repeat(32)}`)).toBe("records");
    expect(syncBlobLedger("snapshot:v72:device-a:41")).toBe("records");
    // A chunked blob's part shares its key's ledger.
    expect(syncBlobLedger(`eventbody:${"ab".repeat(32)}#${"e".repeat(32)}#0`)).toBe("records");
    for (const key of ["bookfile:b1", "bookfile:b1#0", "cover:b1", "userfont:abc", "pluginasset:p:h", "newkind:x"]) {
      expect(syncBlobLedger(key)).toBe("files");
    }
  });
});

// The relay enforces these and the landing page's pricing copy states them in
// words, in eight languages: a number changed here has to be changed there.
test("each plan sells the numbers the pricing copy states", () => {
  const MiB = 1024 ** 2,
    GiB = 1024 ** 3;
  const offered = SYNC_PLANS.map(({ tier, priceCentsMonthly, limits }) => [
    tier,
    priceCentsMonthly / 100,
    limits.maxBlobBytes! / MiB,
    limits.maxAccountBlobBytes! / GiB,
    limits.maxAccountRecordBytes! / GiB,
    limits.maxAccountEvents,
    limits.aiMonthlyCredits,
  ]);
  expect(offered).toEqual([
    ["free", 0, 50, 50 / 1024, 1, 2_500_000, 0],
    ["sync", 5, 100, 10, 10, 2_500_000, 0],
    ["pro", 20, 100, 10, 10, 2_500_000, 5_000],
    ["max", 50, 100, 100, 100, 25_000_000, 30_000],
  ]);
  expect(STAFF_LIMITS.maxBlobBytes).toBe(100 * MiB);
  expect(() => syncPlan("staff" as never)).toThrow("staff");
});
