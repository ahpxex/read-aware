import { describe, expect, test } from "bun:test";
import { SYNC_PLANS, isPurchasablePlan, nextSyncPlan, syncPlan } from "./sync-plans";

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
});
