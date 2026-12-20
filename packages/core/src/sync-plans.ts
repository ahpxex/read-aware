/**
 * The public plan ladder: what each paid plan costs and what it grants. One
 * catalog read by the relay (quota enforcement in `quotasForTier`, the
 * checkout's price check) and by the app (the account page's "your plan /
 * the next plan" comparison), so a plan change is one edit here plus the
 * Stripe price it names, never a hunt for copies.
 *
 * The free plan's numbers are only its defaults: a relay deployment may
 * override them (MAX_ACCOUNT_BLOB_BYTES / MAX_ACCOUNT_EVENTS), and the app
 * reads the resolved limits off `AccountResponse.limits`. The landing's
 * pricing copy states the same numbers in prose for eight languages.
 */
import type { BillingPlanId, SyncTier, SyncTierLimits } from "./sync";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export type SyncPlan = {
  tier: Exclude<SyncTier, "staff">;
  /** Monthly price in US cents; 0 for the free plan. */
  priceCentsMonthly: number;
  limits: SyncTierLimits;
};

/** Cheapest first: the order the ladder is climbed. */
export const SYNC_PLANS: readonly SyncPlan[] = [
  {
    tier: "free",
    priceCentsMonthly: 0,
    limits: {
      maxBlobBytes: 50 * MiB,
      maxAccountBlobBytes: 50 * MiB,
      maxAccountEvents: 50_000,
      aiMonthlyCredits: 0,
    },
  },
  {
    tier: "sync",
    priceCentsMonthly: 500,
    limits: {
      maxBlobBytes: 100 * MiB,
      maxAccountBlobBytes: 10 * GiB,
      maxAccountEvents: 2_500_000,
      aiMonthlyCredits: 0,
    },
  },
  {
    tier: "pro",
    priceCentsMonthly: 2_000,
    limits: {
      maxBlobBytes: 100 * MiB,
      maxAccountBlobBytes: 10 * GiB,
      maxAccountEvents: 2_500_000,
      aiMonthlyCredits: 5_000,
    },
  },
  {
    tier: "max",
    priceCentsMonthly: 5_000,
    limits: {
      maxBlobBytes: 100 * MiB,
      maxAccountBlobBytes: 100 * GiB,
      maxAccountEvents: 25_000_000,
      aiMonthlyCredits: 30_000,
    },
  },
];

/** Staff accounts are never sold: no storage or event cap, unmetered AI. */
export const STAFF_LIMITS: SyncTierLimits = {
  maxBlobBytes: 100 * MiB,
  maxAccountBlobBytes: null,
  maxAccountEvents: null,
  aiMonthlyCredits: null,
};

export function syncPlan(tier: SyncPlan["tier"]): SyncPlan {
  const plan = SYNC_PLANS.find((candidate) => candidate.tier === tier);
  if (!plan) throw new Error(`sync: no plan named ${tier}`);
  return plan;
}

/** The plan one step up the ladder; null at the top and for staff. */
export function nextSyncPlan(tier: SyncTier): SyncPlan | null {
  const index = SYNC_PLANS.findIndex((candidate) => candidate.tier === tier);
  return index === -1 ? null : (SYNC_PLANS[index + 1] ?? null);
}

/** Whether a plan can be bought through checkout (every paid plan can). */
export const isPurchasablePlan = (plan: SyncPlan): plan is SyncPlan & { tier: BillingPlanId } =>
  plan.priceCentsMonthly > 0;
