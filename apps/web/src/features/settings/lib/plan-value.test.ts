import { describe, expect, test } from "bun:test";
import {
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  syncPlan,
  type SyncPlanSource,
  type SyncTier,
  type SyncTierLimits,
} from "@read-aware/core";
import {
  aiCreditsMeter,
  formatPlanPrice,
  managesSubscription,
  planGains,
  planOffer,
  purchaseRoute,
  quotaBlockOf,
  recordsMeter,
  usageMeter,
} from "./plan-value";

const MB = 1024 * 1024;
const GB = 1024 * MB;

const account = (
  tier: SyncTier,
  patch: { hasBilling?: boolean; planSource?: SyncPlanSource | null; limits?: Partial<SyncTierLimits> } = {},
) => ({
  tier,
  hasBilling: patch.hasBilling ?? tier !== "free",
  planSource: patch.planSource ?? null,
  limits: { ...(tier === "staff" ? syncPlan("max").limits : syncPlan(tier).limits), ...patch.limits },
});

describe("usage meters", () => {
  test("a limit is full at the limit itself, almost full from 85%, and fine below", () => {
    expect(usageMeter(50 * MB, 50 * MB).level).toBe("full");
    expect(usageMeter(60 * MB, 50 * MB)).toEqual({ used: 60 * MB, limit: 50 * MB, fraction: 1, level: "full" });
    expect(usageMeter(43 * MB, 50 * MB).level).toBe("near");
    expect(usageMeter(42 * MB, 50 * MB).level).toBe("ok");
    expect(usageMeter(25 * MB, 50 * MB).fraction).toBe(0.5);
  });

  test("no limit shows usage alone, and a zero limit is full at once", () => {
    expect(usageMeter(5 * GB, null)).toEqual({ used: 5 * GB, limit: null, fraction: null, level: "ok" });
    expect(usageMeter(0, 0).level).toBe("full");
    expect(usageMeter(-3, 10).used).toBe(0);
  });

  test("built-in AI has a meter only when the plan includes it", () => {
    expect(aiCreditsMeter(syncPlan("free").limits, 0)).toBeNull();
    expect(aiCreditsMeter(syncPlan("sync").limits, 0)).toBeNull();
    expect(aiCreditsMeter(syncPlan("pro").limits, 1_250)).toMatchObject({ limit: 5_000, fraction: 0.25 });
    expect(aiCreditsMeter({ ...syncPlan("max").limits, aiMonthlyCredits: null }, 80)?.limit).toBeNull();
  });
});

describe("what the next plan adds", () => {
  test("from Free: room for the library and larger books, compared with the account's own limits", () => {
    expect(planGains(syncPlan("free").limits, syncPlan("sync"))).toEqual([
      { kind: "storage", from: 50 * MB, to: 10 * GB },
      { kind: "bookSize", from: 50 * MB, to: 100 * MB },
    ]);
    // A deployment that resolves Free to 1 GB is compared with that, not the catalog.
    expect(planGains({ ...syncPlan("free").limits, maxAccountBlobBytes: GB }, syncPlan("sync"))[0]).toEqual({
      kind: "storage",
      from: GB,
      to: 10 * GB,
    });
  });

  test("from Sync, Pro adds built-in AI and leaves the unchanged limits out", () => {
    expect(planGains(syncPlan("sync").limits, syncPlan("pro"))).toEqual([{ kind: "aiCredits", from: 0, to: 5_000 }]);
  });

  test("from Pro, Max adds room and more AI", () => {
    expect(planGains(syncPlan("pro").limits, syncPlan("max")).map((gain) => gain.kind)).toEqual([
      "storage",
      "aiCredits",
    ]);
  });
});

describe("how a plan can be bought here", () => {
  test("free buys through checkout, a subscription changes in the portal", () => {
    expect(purchaseRoute(account("free"), "web")).toBe("checkout");
    // A lapsed customer is free again and buys anew.
    expect(purchaseRoute(account("free", { hasBilling: true }), "web")).toBe("checkout");
    expect(purchaseRoute(account("sync"), "web")).toBe("portal");
  });

  test("staff and granted plans get facts without a button", () => {
    expect(purchaseRoute(account("staff", { hasBilling: false }), "web")).toBeNull();
    expect(purchaseRoute(account("pro", { hasBilling: false }), "web")).toBeNull();
  });

  test("on iPhone and iPad plans come from the App Store, and one bought elsewhere stays where it is", () => {
    expect(purchaseRoute(account("free"), "app-store")).toBe("app-store");
    expect(purchaseRoute(account("sync", { planSource: "app-store" }), "app-store")).toBe("app-store");
    expect(purchaseRoute(account("pro", { planSource: "stripe" }), "app-store")).toBeNull();
    // The App Store's subscription has no portal on a computer.
    expect(purchaseRoute(account("pro", { hasBilling: false, planSource: "app-store" }), "web")).toBeNull();
  });

  test("whoever sold the subscription manages it, and the App Store's is reachable everywhere", () => {
    expect(managesSubscription(account("pro", { planSource: "stripe" }), "web")).toBe(true);
    expect(managesSubscription(account("pro", { planSource: "stripe" }), "app-store")).toBe(false);
    const fromAppStore = account("pro", { hasBilling: false, planSource: "app-store" });
    expect(managesSubscription(fromAppStore, "app-store")).toBe(true);
    expect(managesSubscription(fromAppStore, "web")).toBe(true);
    expect(managesSubscription(account("free", { hasBilling: true }), "web")).toBe(false);
  });
});

describe("which plan a moment offers", () => {
  test("the comparison is the next plan up, and the top of the ladder offers nothing", () => {
    expect(planOffer({ kind: "next-plan" }, account("free"), "web")?.plan.tier).toBe("sync");
    expect(planOffer({ kind: "next-plan" }, account("pro"), "web")?.plan.tier).toBe("max");
    expect(planOffer({ kind: "next-plan" }, account("max"), "web")).toBeNull();
  });

  test("staff is never offered a plan", () => {
    for (const reason of [{ kind: "next-plan" }, { kind: "storage-full" }, { kind: "built-in-ai" }] as const)
      expect(planOffer(reason, account("staff", { hasBilling: false }), "web")).toBeNull();
  });

  test("a full library is offered the cheapest plan with more room", () => {
    expect(planOffer({ kind: "storage-full" }, account("free"), "web")?.plan.tier).toBe("sync");
    // Pro has the same room as Sync, so a full Sync account is offered Max.
    expect(planOffer({ kind: "storage-full" }, account("sync"), "web")?.plan.tier).toBe("max");
    expect(planOffer({ kind: "storage-full" }, account("max"), "web")).toBeNull();
  });

  test("a book too large is offered the cheapest plan that takes it, or nothing when none does", () => {
    expect(planOffer({ kind: "book-too-large", bookBytes: 80 * MB }, account("free"), "web")?.plan.tier).toBe("sync");
    expect(planOffer({ kind: "book-too-large", bookBytes: null }, account("free"), "web")?.plan.tier).toBe("sync");
    expect(planOffer({ kind: "book-too-large", bookBytes: 340 * MB }, account("free"), "web")).toBeNull();
  });

  test("no own key and no built-in AI offers the cheapest plan that includes it", () => {
    const fromFree = planOffer({ kind: "built-in-ai" }, account("free"), "web");
    expect(fromFree?.plan.tier).toBe("pro");
    expect(fromFree?.gains.map((gain) => gain.kind)).toContain("aiCredits");
    const fromSync = planOffer({ kind: "built-in-ai" }, account("sync"), "web");
    expect(fromSync).toMatchObject({ plan: { tier: "pro" }, route: "portal" });
    expect(planOffer({ kind: "built-in-ai" }, account("pro"), "web")?.plan.tier).toBe("max");
  });

  test("a plan that cannot be changed here keeps the facts and drops the route", () => {
    expect(planOffer({ kind: "next-plan" }, account("sync", { planSource: "stripe" }), "app-store")).toMatchObject({
      plan: { tier: "pro" },
      route: null,
    });
  });

  test("a plan that adds nothing over a generous deployment is no offer", () => {
    const generous = account("free", {
      limits: { maxAccountBlobBytes: 20 * GB, maxBlobBytes: 200 * MB },
    });
    expect(planOffer({ kind: "next-plan" }, generous, "web")).toBeNull();
  });
});

describe("synced reading data, a fair-use ceiling rather than a feature", () => {
  test("an upload refusal names the ledger it hit", () => {
    expect(quotaBlockOf(ERR_SYNC_QUOTA)).toBe("files");
    expect(quotaBlockOf(ERR_SYNC_RECORD_QUOTA)).toBe("records");
    expect(quotaBlockOf(ERR_SYNC_FILE_TOO_LARGE)).toBeNull();
    expect(quotaBlockOf(null)).toBeNull();
  });

  test("its meter appears only close to the ceiling, or when the relay refused it", () => {
    const free = syncPlan("free").limits;
    expect(recordsMeter(free, 3 * MB, false)).toBeNull();
    expect(recordsMeter(free, 900 * MB, false)).toMatchObject({ limit: GB, level: "near" });
    expect(recordsMeter(free, 3 * MB, true)?.level).toBe("full");
    // A relay from before the separate ledger reports no ceiling at all.
    expect(recordsMeter({ ...free, maxAccountRecordBytes: null }, 900 * MB, true)).toBeNull();
  });

  test("full, it is answered by more room for reading data alone, never by book storage", () => {
    const offer = planOffer({ kind: "records-full" }, account("free"), "web");
    expect(offer?.plan.tier).toBe("sync");
    expect(offer?.gains).toEqual([{ kind: "records", from: GB, to: 10 * GB }]);
    // The next-plan comparison never lists it.
    expect(planOffer({ kind: "next-plan" }, account("free"), "web")?.gains.map((gain) => gain.kind)).not.toContain(
      "records",
    );
    expect(planOffer({ kind: "records-full" }, account("max"), "web")).toBeNull();
  });
});

test("prices read in the reader's locale, without cents when whole", () => {
  expect(formatPlanPrice(500, "en")).toBe("$5");
  expect(formatPlanPrice(2_000, "en")).toBe("$20");
  expect(formatPlanPrice(499, "en")).toBe("$4.99");
  expect(formatPlanPrice(500, "de")).toMatch(/^5\s\$$/);
});
