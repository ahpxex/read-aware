/**
 * The public plan ladder: what each paid plan costs and what it grants. One
 * catalog read by the relay (quota enforcement in `quotasForTier`, the
 * checkout's price check) and by the app (the account page's "your plan /
 * the next plan" comparison), so a plan change is one edit here plus the
 * Stripe price it names, never a hunt for copies.
 *
 * What the ladder sells is FILE storage — the whole library's book files on
 * every device. Reading data (progress, highlights, notes, memory, chats:
 * mailbox events, plus the event bodies and checkpoints stored as blobs)
 * syncs on every plan, free included, under ceilings no reader reaches: they
 * exist to bound abuse of an open-source client base, not to sell upgrades.
 * - maxAccountEvents: 2.5M on free, the same ceiling the data plans carry —
 *   decades of daily reading, and still a bound on what one account stores.
 * - maxAccountRecordBytes: 1 GiB on free, the file quota's size on paid. Only
 *   events over 64 KiB and checkpoints land here: megabytes in a typical
 *   account. Worst case on R2 (≈ $0.015/GB-month) ≈ $0.015/month per free
 *   account at the ceiling.
 *
 * The free plan's numbers are only its defaults: a relay deployment may
 * override them (MAX_ACCOUNT_BLOB_BYTES / MAX_ACCOUNT_EVENTS /
 * MAX_ACCOUNT_RECORD_BYTES), and the app reads the resolved limits off
 * `AccountResponse.limits`. The landing's pricing copy states the same
 * numbers in prose for eight languages.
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
      maxAccountRecordBytes: 1 * GiB,
      maxAccountEvents: 2_500_000,
      aiMonthlyCredits: 0,
    },
  },
  {
    tier: "sync",
    priceCentsMonthly: 500,
    limits: {
      maxBlobBytes: 100 * MiB,
      maxAccountBlobBytes: 10 * GiB,
      maxAccountRecordBytes: 10 * GiB,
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
      maxAccountRecordBytes: 10 * GiB,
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
      maxAccountRecordBytes: 100 * GiB,
      maxAccountEvents: 25_000_000,
      aiMonthlyCredits: 30_000,
    },
  },
];

/** Staff accounts are never sold: no storage or event cap, unmetered AI. */
export const STAFF_LIMITS: SyncTierLimits = {
  maxBlobBytes: 100 * MiB,
  maxAccountBlobBytes: null,
  maxAccountRecordBytes: null,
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

/**
 * The App Store subscriptions that sell the plans on iPhone and iPad, one
 * subscription group with one monthly product per plan. The App Store sets the
 * price each storefront charges; the app shows that price, never
 * `priceCentsMonthly`. An id can never be reused once created, so a plan whose
 * terms change keeps its id.
 */
export const APP_STORE_PRODUCTS: Readonly<Record<BillingPlanId, string>> = {
  sync: "com.readaware.app.sync.monthly",
  pro: "com.readaware.app.pro.monthly",
  max: "com.readaware.app.max.monthly",
};

export function planOfAppStoreProduct(productId: string): BillingPlanId | null {
  const plan = SYNC_PLANS.filter(isPurchasablePlan).find(
    (candidate) => APP_STORE_PRODUCTS[candidate.tier] === productId,
  );
  return plan?.tier ?? null;
}
